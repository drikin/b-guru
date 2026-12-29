/* Ghost の avatar_image の番号が SHA-256（64 桁）になっても、アイコンの番号を取り違えない（2026-12-28 の不具合）。 */
import { describe, expect, it, vi } from "vitest";
import crypto from "crypto";

const email = "someone@test.local";
const md5 = crypto.createHash("md5").update(email).digest("hex");
const sha = crypto.createHash("sha256").update(email).digest("hex");
let avatarImage = "";
vi.mock("../db", () => ({ pool: { query: async () => ({ rows: [] }) } }));
vi.mock("../session", () => ({ getSessionEmail: async () => email }));
vi.mock("../login", () => ({ slideSession: async () => {} }));
vi.mock("../profile", () => ({ getProfile: async () => null }));
vi.mock("../user", () => ({ ensureUserId: async () => "u1" }));
vi.mock("../ghost", () => ({ findMemberByEmail: async () => ({ id: "1", email, name: "S", status: "paid", avatar_image: avatarImage }) }));

import { toProxiedAvatar } from "../members";
import { GET } from "../../app/api/auth/me/route";

describe("自分のアイコン", () => {
  it("md5 の番号だけを使う。SHA-256 は頭を切り取らず null（メールから作り直す）", () => {
    expect(toProxiedAvatar(`https://www.gravatar.com/avatar/${md5}?s=250&d=blank`)).toBe(`/api/avatar/${md5}`);
    expect(toProxiedAvatar(`https://www.gravatar.com/avatar/${sha}?s=250&r=g&d=blank`)).toBeNull();
    expect(toProxiedAvatar("https://example.com/a.png")).toBe("https://example.com/a.png");
  });
  it.each([["md5", md5], ["sha256", sha]])("/api/auth/me は、Ghost が %s でも、ほかの人に見えているのと同じ番号", async (_n, h) => {
    avatarImage = `https://www.gravatar.com/avatar/${h}?s=250&d=blank`;
    const d = await (await GET()).json();
    expect(d.avatar).toBe(`/api/avatar/${md5}`);
    expect(d.name).toBe("S");
  });
});
