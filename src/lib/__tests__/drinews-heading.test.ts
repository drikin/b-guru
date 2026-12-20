import { describe, expect, it, vi } from "vitest";

vi.mock("../db", () => ({ pool: { query: vi.fn() } }));

import { drinewsHeading } from "../drinews";

describe("drinewsHeading", () => {
  it("新しい記事は題名の「ドリ日記」を重ねない", () => {
    expect(drinewsHeading("ドリ日記 2026年12月22日")).toBe("ドリ日記 2026年12月22日");
  });
  it("それ以外の題名には「ドリ日記」を付ける", () => {
    expect(drinewsHeading("2026年8月10日号")).toBe("ドリ日記: 2026年8月10日号");
  });
});
