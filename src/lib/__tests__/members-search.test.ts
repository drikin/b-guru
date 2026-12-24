/**
 * 会員の検索（2026-12-07 オーナー決定「全員の一覧を最初から出さない（補完は可）」）。
 *  - lib: 照合（日本語・空白・全角半角・大文字小文字）、並び（先頭一致が先）、件数の上限、ids・names
 *  - GET /api/members（Web のログイン）: q / ids / names、どれも無ければ 400
 *  - GET /api/agent/members: q なしはアプリの鍵（app_issued）だけ全員、外部の鍵は 400「q が必要です」
 *  - どの呼び方でも limit を超えない
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const sessionEmail = vi.fn();
vi.mock("@/lib/session", () => ({ getSessionEmail: () => sessionEmail() }));

// 会員 80 人（Ghost）。名前は日本語・英字・空白入り・全角。
const NAMES = [
  "柳家 三之助",
  "ドリキン",
  "ポンコツ散財王ドリキン",
  "mazzo",
  "NORIO TAKAHASHI",
  "takuto",
  "Ｔａｒｏ",
  "ｶﾀｶﾅ",
  "りとる",
  ...Array.from({ length: 71 }, (_, i) => `会員${String(i).padStart(2, "0")}`),
];
const ghost = NAMES.map((name, i) => ({ email: `m${i}@example.com`, name, status: "paid", avatar_image: null }));
vi.mock("@/lib/ghost", () => ({
  listMembers: async () => ghost,
  findMemberByEmail: async () => null,
  isPaidMember: () => true,
}));
vi.mock("@/lib/user", async (orig) => ({
  ...(await orig<typeof import("@/lib/user")>()),
  ensureUserId: async (e: string) => (e === "system@backspace.fm" ? "uid_beagle" : `uid_${e.split("@")[0]}`),
}));
vi.mock("@/lib/display-name", async (orig) => ({
  ...(await orig<typeof import("@/lib/display-name")>()),
  resolveDisplayNames: async () => new Map(),
}));

let appIssued = false;
const query = vi.fn(async (sql: unknown) => {
  const s = String(sql);
  if (s.includes("SELECT id, token_hash"))
    return {
      rows: [
        {
          id: appIssued ? 11 : 12,
          email: "me@example.com",
          scopes: appIssued ? ["read", "chat", "post"] : ["read"],
          device_name: "d",
          expires_at: new Date(Date.now() + 86400_000),
          last_membership_check: new Date(),
          app_issued: appIssued,
        },
      ],
    };
  if (s.includes("rate_limits")) return { rows: [{ count: 1, window_start: new Date() }] };
  return { rows: [], rowCount: 0 };
});
vi.mock("@/lib/db", () => ({ pool: { query: (...a: unknown[]) => query(...(a as [unknown])) } }));

import {
  matchMembers,
  memberSearchKey,
  parseMemberQuery,
  lookupMentionMembers,
  MEMBER_SEARCH_MAX_LIMIT,
  MEMBER_SEARCH_DEFAULT_LIMIT,
  _resetMentionMembersForTest,
} from "../members";
import { GET as webGET } from "@/app/api/members/route";
import { GET as agentGET } from "@/app/api/agent/members/route";

const web = (qs: string) => webGET(new NextRequest(new Request(`http://x/api/members${qs}`)));
const agent = (qs: string) =>
  agentGET(new NextRequest(new Request(`http://x/api/agent/members${qs}`, { headers: { Authorization: "Bearer bga_x" } })));
const names = (list: { name: string }[]) => list.map((m) => m.name);

beforeEach(() => {
  _resetMentionMembersForTest();
  sessionEmail.mockReset();
  appIssued = false;
});

describe("memberSearchKey / matchMembers", () => {
  const list = NAMES.map((name) => ({ name }));

  it("空白（全角も）・大文字小文字・全角半角を無視する", () => {
    expect(memberSearchKey("柳家　三之助")).toBe("柳家三之助");
    expect(memberSearchKey("Ｔａｒｏ")).toBe("taro");
    expect(memberSearchKey("ｶﾀｶﾅ")).toBe("カタカナ");
  });

  it("日本語: @柳家・@柳家三之助・@柳家三 どれでも空白入りの名前に合う", () => {
    for (const q of ["柳家", "柳家三之助", "柳家三", "柳家 三"]) expect(names(matchMembers(list, q, 20))).toEqual(["柳家 三之助"]);
  });

  it("名前に含まれる人（先頭一致が先、次に名前順）", () => {
    expect(names(matchMembers(list, "ドリキン", 20))).toEqual(["ドリキン", "ポンコツ散財王ドリキン"]);
    expect(names(matchMembers(list, "taka", 20))).toEqual(["NORIO TAKAHASHI"]);
    expect(names(matchMembers(list, "TAKU", 20))).toEqual(["takuto"]);
    expect(names(matchMembers(list, "taro", 20))).toEqual(["Ｔａｒｏ"]);
    expect(names(matchMembers(list, "カタ", 20))).toEqual(["ｶﾀｶﾅ"]);
  });

  it("空の q（空白だけも）は 0 件 — 全員は返さない", () => {
    expect(matchMembers(list, "", 20)).toEqual([]);
    expect(matchMembers(list, "　 ", 20)).toEqual([]);
  });

  it("limit を超えない（上限 50）", () => {
    expect(matchMembers(list, "会員", 5)).toHaveLength(5);
    expect(matchMembers(list, "会員", 999)).toHaveLength(MEMBER_SEARCH_MAX_LIMIT);
  });
});

describe("parseMemberQuery", () => {
  const p = (qs: string) => parseMemberQuery(new URLSearchParams(qs));
  it("limit は既定 20・1..50 に収める・数でなければ bad", () => {
    expect(p("q=a")).toEqual({ kind: "search", q: "a", limit: MEMBER_SEARCH_DEFAULT_LIMIT });
    expect(p("q=a&limit=500")).toEqual({ kind: "search", q: "a", limit: 50 });
    expect(p("q=a&limit=0")).toEqual({ kind: "search", q: "a", limit: 1 });
    expect(p("q=a&limit=x").kind).toBe("bad");
  });
  it("ids は 100 件まで", () => {
    expect(p("ids=a,b,,a")).toEqual({ kind: "ids", ids: ["a", "b"] });
    expect(p(`ids=${Array.from({ length: 101 }, (_, i) => `u${i}`).join(",")}`).kind).toBe("bad");
  });
  it("names は改行区切り（無ければ ,）", () => {
    expect(p(`names=${encodeURIComponent("a, b\nc")}`)).toEqual({ kind: "names", names: ["a, b", "c"] });
    expect(p("names=a,b")).toEqual({ kind: "names", names: ["a", "b"] });
  });
  it("何も無ければ all", () => {
    expect(p("")).toEqual({ kind: "all" });
  });
});

describe("lookupMentionMembers", () => {
  it("ids: その人たちだけ", async () => {
    const r = await lookupMentionMembers({ kind: "ids", ids: ["uid_m1", "uid_m3", "nope"] });
    expect(names(r).sort()).toEqual(["ドリキン", "mazzo"].sort());
  });
  it("names: 完全一致（空白・大文字小文字は無視）、部分一致は含めない", async () => {
    const r = await lookupMentionMembers({ kind: "names", names: ["柳家三之助", "MAZZO", "ドリ", "知らない人"] });
    expect(names(r).sort()).toEqual(["mazzo", "柳家 三之助"].sort());
  });
  it("ビーグルも探せる", async () => {
    expect(names(await lookupMentionMembers({ kind: "search", q: "ビーグ", limit: 20 }))).toEqual(["ビーグル"]);
  });
});

describe("GET /api/members（Web）", () => {
  it("401 without a session", async () => {
    sessionEmail.mockResolvedValue(null);
    expect((await web("?q=a")).status).toBe(401);
  });

  it("q: 合う人だけ・me つき・メールなし", async () => {
    sessionEmail.mockResolvedValue("someone@example.com");
    const res = await web(`?q=${encodeURIComponent("柳家")}`);
    const j = await res.json();
    expect(names(j.members)).toEqual(["柳家 三之助"]);
    expect(j.me).toBe("uid_someone");
    expect(JSON.stringify(j)).not.toContain("example.com");
  });

  it("q: 既定 20 件・limit は 50 まで", async () => {
    sessionEmail.mockResolvedValue("someone@example.com");
    expect((await (await web(`?q=${encodeURIComponent("会員")}`)).json()).members).toHaveLength(20);
    expect((await (await web(`?q=${encodeURIComponent("会員")}&limit=1000`)).json()).members).toHaveLength(50);
  });

  it("空の q は 0 件", async () => {
    sessionEmail.mockResolvedValue("someone@example.com");
    expect((await (await web("?q=")).json()).members).toEqual([]);
  });

  it("ids で自分の名前を引ける", async () => {
    sessionEmail.mockResolvedValue("m1@example.com");
    const j = await (await web("?ids=uid_m1")).json();
    expect(j.members).toEqual([{ userId: "uid_m1", name: "ドリキン", avatar: expect.any(String) }]);
  });

  it("ids が多すぎると 400", async () => {
    sessionEmail.mockResolvedValue("someone@example.com");
    expect((await web(`?ids=${Array.from({ length: 101 }, (_, i) => `u${i}`).join(",")}`)).status).toBe(400);
  });

  it("q も ids も names も無ければ 400 — 全員の一覧も人数も出さない（オーナー決定 2026-12-07）", async () => {
    sessionEmail.mockResolvedValue("someone@example.com");
    for (const qs of ["", "?limit=50", "?x=1"]) {
      const res = await web(qs);
      expect(res.status, qs).toBe(400);
      expect(await res.json()).toEqual({ error: "q が必要です" });
    }
  });
});

describe("GET /api/agent/members", () => {
  it("外部の鍵: q なしは 400「q が必要です」", async () => {
    appIssued = false;
    const res = await agent("");
    expect(res.status).toBe(400);
    const j = await res.json();
    expect(j.error).toBe("q が必要です");
    expect(j.code).toBe("invalid_request");
  });

  it("外部の鍵: q ありは合う人だけ（user_id・name・avatar）", async () => {
    appIssued = false;
    const j = await (await agent("?q=MAZ")).json();
    expect(j.members).toEqual([{ user_id: "uid_m3", name: "mazzo", avatar: expect.any(String) }]);
  });

  it("外部の鍵: 件数は limit を超えない", async () => {
    for (const [qs, n] of [["", 20], ["&limit=3", 3], ["&limit=51", 50]] as const) {
      const j = await (await agent(`?q=${encodeURIComponent("会員")}${qs}`)).json();
      expect(j.members).toHaveLength(n);
    }
  });

  it("外部の鍵: ids で引ける", async () => {
    const j = await (await agent("?ids=uid_m5,uid_m4")).json();
    expect(j.members.map((m: { user_id: string }) => m.user_id).sort()).toEqual(["uid_m4", "uid_m5"]);
  });

  it("アプリの鍵（app_issued）: q なしは今は全員（配布済みのアプリのため・TODO で消す）", async () => {
    appIssued = true;
    const res = await agent("");
    expect(res.status).toBe(200);
    expect((await res.json()).members).toHaveLength(NAMES.length + 1);
  });

  it("アプリの鍵: q ありは検索", async () => {
    appIssued = true;
    const j = await (await agent(`?q=${encodeURIComponent("ドリキン")}`)).json();
    expect(j.members.map((m: { name: string }) => m.name)).toEqual(["ドリキン", "ポンコツ散財王ドリキン"]);
  });
});
