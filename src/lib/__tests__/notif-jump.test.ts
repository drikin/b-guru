import { describe, it, expect } from "vitest";
import { notifJumpClub } from "../notif-jump";

// 削除済み（active=false）の retired も含む全部活
const known = new Set(["car", "camera", "retired"]);
const none = new Set<string>();

describe("notifJumpClub（通知ジャンプ時の部活フィルタ）", () => {
  it("同じ部活で絞り込み中ならそのまま", () => {
    expect(notifJumpClub("car", "car", known, none)).toBe("car");
  });
  it("別の部活の投稿なら「すべて」へ（リュー 2026-10-16 の報告）", () => {
    expect(notifJumpClub("car", "camera", known, none)).toBeNull();
    expect(notifJumpClub("car", null, known, none)).toBeNull();
  });
  it("絞り込みなしなら「すべて」のまま", () => {
    expect(notifJumpClub(null, "camera", known, none)).toBeNull();
  });
  it("隠した部活の投稿はその部活へ切り替える（「すべて」に出ないため）", () => {
    expect(notifJumpClub(null, "camera", known, new Set(["camera"]))).toBe("camera");
    expect(notifJumpClub("car", "camera", known, new Set(["camera"]))).toBe("camera");
  });
  it("削除済み部活の投稿は、未設定を隠していても「すべて」に出る（サーバーと同じ）", () => {
    expect(notifJumpClub(null, "retired", known, new Set(["__unset__"]))).toBeNull();
    expect(notifJumpClub("car", "retired", known, none)).toBeNull();
  });
  it("削除済み部活そのものを隠していれば、その部活へ（未設定へは行かない）", () => {
    expect(notifJumpClub(null, "retired", known, new Set(["retired"]))).toBe("retired");
    expect(notifJumpClub("retired", "retired", known, new Set(["retired"]))).toBe("retired");
  });
  it("未設定の投稿は、未設定を隠していれば未設定へ", () => {
    expect(notifJumpClub(null, "__unset__", known, new Set(["__unset__"]))).toBe("__unset__");
    expect(notifJumpClub("__unset__", "__unset__", known, none)).toBe("__unset__");
    expect(notifJumpClub(null, "__unset__", known, none)).toBeNull();
  });
  it("表に無いキーは未設定と一緒に隠れるので、そのキーで開く", () => {
    expect(notifJumpClub(null, "ghost", known, new Set(["__unset__"]))).toBe("ghost");
    expect(notifJumpClub(null, "ghost", known, none)).toBeNull();
  });
  it("未分類（club=NULL）は隠せないので常に「すべて」", () => {
    expect(notifJumpClub(null, null, known, new Set(["__unset__"]))).toBeNull();
  });
});
