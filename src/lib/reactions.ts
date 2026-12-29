import { pool } from "./db";
import { emitLive } from "./live";
import { REACTOR_LIMIT, sortReactions } from "./timeline-display";
import { notBlockedSql } from "./blocks";

/**
 * Reactions on posts and chat messages.
 *
 * One table serves both targets (`target_type` = 'post' | 'chat') because the
 * behaviour is identical — a user attaches an emoji to a thing, and the same
 * emoji from several users collapses into one chip with a count. Two tables
 * would have meant two copies of every query and two places to fix a bug.
 *
 * `emoji` holds either a literal emoji ("❤️") or a custom-emoji reference in
 * the form ":name:" — the client resolves the latter against /api/emojis.
 * Storing the reference (not the image URL) means renaming or re-uploading a
 * custom emoji updates every existing reaction, which is what users expect.
 */

/** "dm" / "gdm": ✉️👥 DM の発言（lib/dm.ts・lib/gdm.ts が当事者・メンバーかを確かめてから呼ぶ。/api/reactions では受けない）。 */
export type ReactionTarget = "post" | "chat" | "dm" | "gdm";

/** One emoji's aggregate on a target. */
export type ReactionSummary = {
  emoji: string;
  count: number;
  /** Whether the requesting user is one of the `count`. */
  mine: boolean;
  /** Who reacted, for the tooltip. Capped — see `REACTOR_LIMIT`. */
  reactors: string[];
};

/** Custom emoji registered by a user. */
export type CustomEmoji = {
  id: number;
  name: string;
  imageUrl: string;
  createdBy: string;
  createdAt: string;
};

/* How many reactor names to return per emoji (REACTOR_LIMIT = 12, lib/timeline-display.ts).
 * The tooltip only needs a few; returning every name for a popular reaction would bloat
 * every feed payload. The rest is shown as 「他N人」 (N = count - reactors.length). */

/** Custom emoji names are referenced as ":name:" in `emoji`. Restricting the
 *  charset keeps the reference unambiguous (no colons, no whitespace) and stops
 *  a name from being crafted to look like a literal emoji. */
const CUSTOM_NAME_RE = /^[a-z0-9_]{1,32}$/;

export function isCustomEmojiRef(emoji: string): boolean {
  return emoji.startsWith(":") && emoji.endsWith(":") && emoji.length > 2;
}

export function customEmojiName(emoji: string): string | null {
  if (!isCustomEmojiRef(emoji)) return null;
  const name = emoji.slice(1, -1);
  return CUSTOM_NAME_RE.test(name) ? name : null;
}

/**
 * Validate a reaction value before it reaches the database.
 *
 * Accepts a custom reference (":name:") or a short literal emoji. The length
 * cap is the important part: without it a client could store an entire message
 * as a "reaction" and the chip would blow up the layout.
 */
export function isValidReactionValue(emoji: string): boolean {
  if (typeof emoji !== "string") return false;
  if (isCustomEmojiRef(emoji)) return customEmojiName(emoji) !== null;
  // A value that *looks* like a custom reference but is malformed (":", ":x",
  // "::") must be rejected outright rather than falling through to the literal
  // branch — otherwise a bare ":" is stored as a reaction and renders as a
  // stray colon chip. Caught by the unit test for ":".
  if (emoji.includes(":")) return false;
  // A literal emoji: 1-8 code units covers every real emoji including ZWJ
  // sequences and skin-tone modifiers, while rejecting prose.
  return emoji.length > 0 && emoji.length <= 8 && !/[\s]/.test(emoji);
}

/**
 * Toggle a reaction. Returns the new state for that emoji plus the full
 * summary for the target, so the caller can re-render without a second fetch.
 */
export async function toggleReaction(
  targetType: ReactionTarget,
  targetId: number,
  userEmail: string,
  emoji: string
): Promise<{ added: boolean; reactions: ReactionSummary[] }> {
  if (!isValidReactionValue(emoji)) {
    throw new Error("invalid_emoji");
  }

  // A custom reference must point at a registered emoji, otherwise the chip
  // would render as a broken image forever.
  const customName = customEmojiName(emoji);
  if (customName) {
    const found = await pool.query(
      `SELECT 1 FROM custom_emojis WHERE name = $1`,
      [customName]
    );
    if (found.rows.length === 0) throw new Error("unknown_emoji");
  }

  const already = await pool.query(
    `SELECT 1 FROM reactions
      WHERE target_type = $1 AND target_id = $2 AND user_email = $3 AND emoji = $4`,
    [targetType, targetId, userEmail, emoji]
  );

  if (already.rows.length > 0) {
    await pool.query(
      `DELETE FROM reactions
        WHERE target_type = $1 AND target_id = $2 AND user_email = $3 AND emoji = $4`,
      [targetType, targetId, userEmail, emoji]
    );
  } else {
    await pool.query(
      `INSERT INTO reactions (target_type, target_id, user_email, emoji)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (target_type, target_id, user_email, emoji) DO NOTHING`,
      [targetType, targetId, userEmail, emoji]
    );
  }

  // Chat: tell connected clients (the native apps' streams) right away — they used
  // to see others' reactions only after a reload (tochi 2026-10-17).
  if (targetType === "chat") void broadcastChatReactions(targetId);

  return {
    added: already.rows.length === 0,
    reactions: await getReactions(targetType, [targetId], userEmail).then(
      (m) => m.get(targetId) ?? []
    ),
  };
}

/* A reactor's name, with the same fallback as everywhere else (lib/display-name.ts):
 * user_profiles.display_name, then the name on their latest timeline post, then the
 * email — an email-shaped value is cut at the '@'. Without the post name, members who
 * never set a display name showed as their email's local part (drikin 2026-10-30).
 * Expects `r` = reactions and `up` = user_profiles joined on r.user_email. */
const REACTOR_NAME_SQL = `(SELECT CASE WHEN n LIKE '%@%' THEN split_part(n, '@', 1) ELSE n END
     FROM (SELECT COALESCE(
                    NULLIF(btrim(up.display_name), ''),
                    (SELECT NULLIF(btrim(p.author_name), '') FROM posts p
                      WHERE p.author_email = r.user_email
                      ORDER BY p.created_at DESC LIMIT 1),
                    r.user_email) AS n) x)`;

/**
 * Reactions for many targets at once, keyed by target id.
 *
 * Batched deliberately: the feed renders 50 posts, and one query per post would
 * be 50 round-trips on every load. `userEmail` marks which chips are the
 * viewer's own.
 */
export async function getReactions(
  targetType: ReactionTarget,
  targetIds: number[],
  userEmail: string | null
): Promise<Map<number, ReactionSummary[]>> {
  const out = new Map<number, ReactionSummary[]>();
  if (targetIds.length === 0) return out;

  const res = await pool.query(
    `SELECT target_id, emoji,
            COUNT(*)::int AS count,
            BOOL_OR(user_email = $3) AS mine,
            (ARRAY_AGG(
               -- Resolve to a display name, not an email: the tooltip shows
               -- these to other members (drikin 2026-09-25).
               ${REACTOR_NAME_SQL}
               ORDER BY r.created_at
             ) FILTER (WHERE ${notBlockedSql("$3", "r.user_email")}))[1:${REACTOR_LIMIT}] AS reactors
       FROM reactions r
       LEFT JOIN user_profiles up ON up.email = r.user_email
      WHERE r.target_type = $1 AND r.target_id = ANY($2::int[])
      GROUP BY r.target_id, r.emoji
      -- Most-used first, then stable by emoji so the order does not jitter
      -- between renders when counts tie.
      ORDER BY r.target_id, count DESC, r.emoji`,
    [targetType, targetIds, userEmail ?? ""]
  );

  for (const row of res.rows) {
    const id = Number(row.target_id);
    if (!out.has(id)) out.set(id, []);
    out.get(id)!.push({
      emoji: row.emoji,
      count: Number(row.count),
      mine: Boolean(row.mine),
      reactors: row.reactors ?? [],
    });
  }
  // The SQL already orders by count desc, emoji — but the emoji tie-break there follows
  // the database collation. Re-sort with the one rule the web and the apps share
  // (lib/timeline-display.ts: UTF-16 code-unit order) so every client agrees.
  for (const [id, list] of out) out.set(id, sortReactions(list));
  return out;
}

/** Register a custom emoji. Names are normalised to lowercase so ":Drikin:"
 *  and ":drikin:" are the same emoji rather than two confusingly similar ones. */
export async function createCustomEmoji(
  name: string,
  imageUrl: string,
  createdBy: string
): Promise<CustomEmoji> {
  const normalised = name.trim().toLowerCase();
  if (!CUSTOM_NAME_RE.test(normalised)) {
    throw new Error("invalid_name");
  }
  try {
    const res = await pool.query(
      `INSERT INTO custom_emojis (name, image_url, created_by)
       VALUES ($1, $2, $3)
       RETURNING id, name, image_url, created_by, created_at`,
      [normalised, imageUrl, createdBy]
    );
    const r = res.rows[0];
    return {
      id: r.id,
      name: r.name,
      imageUrl: r.image_url,
      createdBy: r.created_by,
      createdAt: r.created_at,
    };
  } catch (e: any) {
    if (e.code === "23505") throw new Error("name_taken");
    throw e;
  }
}

export async function listCustomEmojis(): Promise<CustomEmoji[]> {
  const res = await pool.query(
    `SELECT id, name, image_url, created_by, created_at
       FROM custom_emojis ORDER BY created_at DESC`
  );
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    imageUrl: r.image_url,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }));
}

/** Delete a custom emoji — any member may (owner 2026-10-27; who did it is logged by
 *  lib/custom-emoji.ts). Existing reactions referencing it are removed too — leaving
 *  them would render permanent broken chips. Returns what was deleted. */
export async function deleteCustomEmoji(id: number): Promise<{ name: string; imageUrl: string }> {
  const found = await pool.query(`DELETE FROM custom_emojis WHERE id = $1 RETURNING name, image_url`, [id]);
  if (found.rows.length === 0) throw new Error("not_found");
  const name = found.rows[0].name;
  await pool.query(`DELETE FROM reactions WHERE emoji = $1`, [`:${name}:`]);
  return { name, imageUrl: found.rows[0].image_url };
}

/** Emit a chat message's current reactions on the live bus. Fire-and-forget. */
export async function broadcastChatReactions(messageId: number): Promise<void> {
  try {
    const res = await pool.query(
      `SELECT r.emoji,
              COUNT(*)::int AS count,
              ARRAY_AGG(u.user_id ORDER BY r.created_at) FILTER (WHERE u.user_id IS NOT NULL) AS user_ids,
              (ARRAY_AGG(
                 ${REACTOR_NAME_SQL}
                 ORDER BY r.created_at
               ))[1:${REACTOR_LIMIT}] AS reactors,
              (ARRAY_AGG(u.user_id ORDER BY r.created_at))[1:${REACTOR_LIMIT}] AS reactor_ids
         FROM reactions r
         LEFT JOIN user_profiles up ON up.email = r.user_email
         LEFT JOIN users u ON u.email = r.user_email
        WHERE r.target_type = 'chat' AND r.target_id = $1
        GROUP BY r.emoji
        ORDER BY count DESC, r.emoji`,
      [messageId]
    );
    emitLive({
      type: "chat_reaction",
      messageId,
      reactions: res.rows.map((row: { emoji: string; count: number; user_ids: string[] | null; reactors: string[] | null; reactor_ids: (string | null)[] | null }) => ({
        emoji: row.emoji,
        count: Number(row.count),
        reactors: row.reactors ?? [],
        userIds: row.user_ids ?? [],
        reactorIds: row.reactor_ids ?? [],
      })),
    });
  } catch (e) {
    console.error("broadcastChatReactions:", (e as Error)?.message);
  }
}
