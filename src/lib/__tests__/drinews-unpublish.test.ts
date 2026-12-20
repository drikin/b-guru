import { expect, it, vi } from "vitest";

const query = vi.hoisted(() => vi.fn());
vi.mock("../db", () => ({ pool: { query } }));
vi.mock("../user", () => ({ emailToUserId: vi.fn(async () => null), emailToUserIds: vi.fn(async () => new Map()) }));

import { unpublishDrinews } from "../drinews";

it("下書きに戻すと予約時刻も消す（残ると次の cron が再公開して 2 通目のメールを送る）", async () => {
  const now = new Date();
  query.mockResolvedValueOnce({ rows: [{ id: 1, status: "draft", created_at: now, updated_at: now }] });
  await unpublishDrinews(1);
  expect(query.mock.calls[0][0]).toMatch(/scheduled_at = NULL/);
});
