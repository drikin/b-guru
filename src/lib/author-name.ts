import { findMemberByEmail } from "@/lib/ghost";
import { getProfile } from "@/lib/profile";

/** The name stored with something a member writes. Always decided here, never taken from the request:
 *  a name sent by the client could be anyone's (2026-12-25, drinews comments).
 *
 *  B-guru's own profile (user_profiles) comes first, so a name change is reflected on the very next post
 *  (and on the optimistic swap) instead of showing the stale Ghost name until a reload. Falls back to the
 *  Ghost member name. Mirrors /api/auth/me so the stored author_name matches the session name. */
export async function resolveAuthorName(email: string): Promise<string | null> {
  let name: string | null = null;
  try {
    const profile = await getProfile(email);
    if (profile) name = profile.name;
  } catch {}
  try {
    if (!name) name = (await findMemberByEmail(email))?.name || null;
  } catch {}
  return name;
}
