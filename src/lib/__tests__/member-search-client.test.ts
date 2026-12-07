/** Web の会員検索（lib/member-search-client.ts・2026-12-07）: 照合の形、@名前 の取り出し、
 *  検索の覚え（同じ q は聞き直さない）、@名前 はまとめて ?names= で 1 回だけ聞く、聞いたら覚える。 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  memberKey,
  mentionTokens,
  searchMembers,
  noteMentions,
  rememberMyself,
  memberSelfId,
  _knownMembersForTest,
  _resetMemberSearchForTest,
} from "../member-search-client";

const fetchMock = vi.fn();
beforeEach(() => {
  _resetMemberSearchForTest();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("window", {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const ok = (members: unknown[], me = "uid_me") => ({ ok: true, json: async () => ({ members, me }) });

describe("memberKey / mentionTokens", () => {
  it("サーバと同じ形（NFKC・小文字・空白を除く）", () => {
    expect(memberKey("柳家　三之助")).toBe("柳家三之助");
    expect(memberKey(" Ｔａｒｏ ")).toBe("taro");
  });
  it("@[空白入り] と @名前 を取り出す", () => {
    expect(mentionTokens("やあ @[柳家 三之助] と @mazzo、@ドリキン さん")).toEqual(["柳家 三之助", "mazzo、", "ドリキン"]);
    expect(mentionTokens("メールなし")).toEqual([]);
  });
});

describe("searchMembers", () => {
  it("q をそのまま聞き、同じ q（空白・大文字違いも）は聞き直さない・me を覚える", async () => {
    fetchMock.mockResolvedValue(ok([{ userId: "u1", name: "mazzo", avatar: null }]));
    expect((await searchMembers("ma")).map((m) => m.name)).toEqual(["mazzo"]);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/members?q=ma&limit=20");
    await searchMembers(" MA ");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(memberSelfId()).toBe("uid_me");
    // 見つかった人はメンションの見た目にも使う
    expect(_knownMembersForTest().map((m) => m.name)).toEqual(["mazzo"]);
  });
  it("空の q は聞かない", async () => {
    expect(await searchMembers("  ")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("noteMentions", () => {
  it("まだ分からない @名前 をまとめて 1 回だけ ?names= で聞き、会員だった人を覚える", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(ok([{ userId: "u2", name: "柳家 三之助", avatar: null }]));
    noteMentions("@[柳家 三之助] こんにちは @誰でもない");
    noteMentions("@[柳家 三之助] もう一度");
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url.startsWith("/api/members?names=")).toBe(true);
    expect(decodeURIComponent(url.split("names=")[1]).split("\n").sort()).toEqual(["柳家 三之助", "誰でもない"].sort());
    expect(_knownMembersForTest().map((m) => m.name)).toEqual(["柳家 三之助"]);
    // 聞いた名前（会員でなかったものも）はもう聞かない
    noteMentions("@誰でもない @柳家三之助");
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("届かなかったらまた聞ける", async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    noteMentions("@mazzo");
    await vi.advanceTimersByTimeAsync(100);
    fetchMock.mockResolvedValue(ok([{ userId: "u1", name: "mazzo", avatar: null }]));
    noteMentions("@mazzo");
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(_knownMembersForTest().map((m) => m.name)).toEqual(["mazzo"]);
  });
});

describe("rememberMyself", () => {
  it("?ids= で自分を引いて覚える", async () => {
    fetchMock.mockResolvedValue(ok([{ userId: "uid_me", name: "ドリキン", avatar: null }]));
    expect((await rememberMyself("uid_me"))?.name).toBe("ドリキン");
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/members?ids=uid_me");
    expect(_knownMembersForTest().map((m) => m.userId)).toEqual(["uid_me"]);
  });
});
