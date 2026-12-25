import { afterEach, expect, it, vi } from "vitest";
import { findMemberByEmail, isPaidMember, listMembers } from "../ghost";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("fresh を付けると、覚えている答えを使わず Ghost に聞き直す（再入会の直後に「無料」のまま扱わない）", async () => {
  vi.stubEnv("GHOST_ADMIN_API_URL", "https://ghost.test");
  vi.stubEnv("GHOST_ADMIN_API_KEY", "id:00");
  let status = "free";
  const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify({ members: [{ id: "1", email: "me@x.test", status }] })));
  vi.stubGlobal("fetch", fetch);
  await listMembers();
  status = "paid";
  expect(isPaidMember((await findMemberByEmail("me@x.test"))!)).toBe(false); // 60 秒は覚えている
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(isPaidMember((await findMemberByEmail("me@x.test", { fresh: true }))!)).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
});
