/* 画像の控えの量の管理（lib/disk-cache-budget.ts）: 上限を超えたら古い半分を消す・毎回は測らない */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, readdir, rm, utimes, writeFile } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import { diskCacheBudget } from "../disk-cache-budget";

let dir: string;
beforeEach(async () => (dir = await mkdtemp(path.join(tmpdir(), "budget-"))));
afterEach(() => rm(dir, { recursive: true, force: true }));
const put = async (name: string, bytes: number, age: number) => {
  await writeFile(path.join(dir, name), Buffer.alloc(bytes));
  await utimes(path.join(dir, name), 1_700_000_000 - age, 1_700_000_000 - age);
};

describe("diskCacheBudget", () => {
  it("上限までは消さない", async () => {
    await put("a", 100, 3);
    const b = diskCacheBudget(dir, 1000);
    b.wrote(100);
    await b.idle();
    expect(await readdir(dir)).toEqual(["a"]);
  });

  it("前からある分も数えて、超えたら古い半分を消す", async () => {
    for (let i = 0; i < 6; i++) await put(`f${i}`, 200, i); // f5 がいちばん古い
    const b = diskCacheBudget(dir, 1000);
    b.wrote(200);
    await b.idle();
    expect((await readdir(dir)).sort()).toEqual(["f0", "f1", "f2"]);
  });

  it("2 回目からは書いた分の足し算だけで気づく", async () => {
    await put("old", 100, 9);
    const b = diskCacheBudget(dir, 1000);
    b.wrote(100);
    await b.idle();
    await put("new1", 600, 2);
    b.wrote(600);
    await b.idle();
    expect((await readdir(dir)).length).toBe(2);
    await put("new2", 600, 1);
    b.wrote(600);
    await b.idle();
    expect((await readdir(dir)).sort()).toEqual(["new1", "new2"]); // 3 つの古い半分 = old
  });

  it("フォルダがまだ無くても落ちない", async () => {
    const b = diskCacheBudget(path.join(dir, "none"), 10);
    b.wrote(5);
    await b.idle();
  });
});
