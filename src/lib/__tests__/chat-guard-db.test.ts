/**
 * チャットの守りを、API の入口から本物の DB まで通して確かめる（scripts/guard-check.mjs の「チャット」）。
 * 発言を直せるのは書いた人だけ、消せるのは管理者だけ。
 *
 * DM_TEST_DATABASE_URL があるときだけ動く（使い捨ての DB を指すこと。scripts/test-db.sh で全部まとめて流せる）。
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const URL_ = process.env.DM_TEST_DATABASE_URL;
if (URL_) process.env.DATABASE_URL = URL_;
const d = URL_ ? describe : describe.skip;

const web = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/lib/session", () => ({ getSessionEmail: async () => web.email }));
vi.mock("../push-notify", () => ({ pushChatMessage: async () => 0, syncRead: async () => 0 }));

const ADMIN = "drikin@gmail.com"; // lib/admin.ts の ADMIN_EMAILS
const AUTHOR = `chat-guard-a-${Date.now()}@test.local`;
const OTHER = `chat-guard-b-${Date.now()}@test.local`;

let db: typeof import("../db");
let chat: typeof import("../chat");
let api: typeof import("@/app/api/chat/[id]/route");

const P = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const body = async (id: number) => (await db.pool.query(`SELECT body FROM chat_messages WHERE id = $1`, [id])).rows[0]?.body;
const edit = async (email: string | null, id: number, text: string) => {
  web.email = email;
  return (await api.PATCH(new NextRequest(`http://test/api/chat/${id}`, { method: "PATCH", body: JSON.stringify({ body: text }) }), P(id))).status;
};
const del = async (email: string | null, id: number) => {
  web.email = email;
  return (await api.DELETE(new NextRequest(`http://test/api/chat/${id}`, { method: "DELETE" }), P(id))).status;
};

d("チャットの守り（API と DB）", () => {
  beforeAll(async () => {
    db = await import("../db");
    chat = await import("../chat");
    api = await import("@/app/api/chat/[id]/route");
    await db.initSchema();
  });

  it("発言を直せるのは書いた人だけ（管理者でも、ほかの人の発言は直せない）", async () => {
    const { id } = await chat.sendChatMessage(AUTHOR, "元の発言");
    for (const [who, status] of [[OTHER, 403], [ADMIN, 403], [null, 401]] as const) {
      expect(await edit(who, id, "書き換え")).toBe(status);
      expect(await body(id)).toBe("元の発言");
    }
    expect(await edit(AUTHOR, id, "直した発言")).toBe(200);
    expect(await body(id)).toBe("直した発言");
  });

  it("書いた人でも、24 時間を過ぎた発言は直せない", async () => {
    const { id } = await chat.sendChatMessage(AUTHOR, "昨日の発言");
    await db.pool.query(`UPDATE chat_messages SET created_at = now() - interval '25 hours' WHERE id = $1`, [id]);
    expect(await edit(AUTHOR, id, "書き換え")).toBe(403);
    expect(await body(id)).toBe("昨日の発言");
  });

  it("発言を消せるのは管理者だけ（書いた人でも消せない）", async () => {
    const { id } = await chat.sendChatMessage(AUTHOR, "残る発言");
    for (const [who, status] of [[OTHER, 403], [AUTHOR, 403], [null, 401]] as const) {
      expect(await del(who, id)).toBe(status);
      expect(await body(id)).toBe("残る発言");
    }
    expect(await del(ADMIN, id)).toBe(200);
    expect(await body(id)).toBeUndefined();
  });
});
