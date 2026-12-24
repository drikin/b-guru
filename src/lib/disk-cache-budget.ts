/* ディスクの控え（/api/img・/api/avatar）の量の管理。
 * 前は 1 枚取りに行くたびにフォルダの全ファイルを stat していた（1 万ファイルで CPU 0.45 秒、しかも取得枠を
 * 持ったまま）。最初に 1 回だけ測り、あとは書いた分を足す。上限を超えたら古い半分を消す（前と同じ）。 */
import { readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";

export function diskCacheBudget(dir: string, maxBytes: number) {
  let bytes: number | null = null; // null = まだ測っていない
  let busy: Promise<void> | null = null;

  const list = async () => {
    const out: { f: string; mtime: number; size: number }[] = [];
    for (const f of await readdir(dir).catch(() => [] as string[])) {
      const s = await stat(path.join(dir, f)).catch(() => null); // 途中で消えたもの
      if (s?.isFile()) out.push({ f, mtime: s.mtimeMs, size: s.size });
    }
    return out;
  };

  const sweep = async () => {
    const files = await list();
    let total = files.reduce((n, x) => n + x.size, 0);
    if (total > maxBytes) {
      files.sort((a, b) => a.mtime - b.mtime);
      for (const x of files.slice(0, Math.floor(files.length / 2))) {
        await unlink(path.join(dir, x.f)).then(() => (total -= x.size), () => {});
      }
    }
    bytes = total;
  };

  return {
    /** n バイト書いた。待たない（測る・消すのは裏で、同時に 1 つ）。 */
    wrote(n: number): void {
      if (bytes !== null) bytes += n;
      if ((bytes === null || bytes > maxBytes) && !busy) {
        busy = sweep()
          .catch(() => {})
          .finally(() => (busy = null));
      }
    },
    /** テスト用。 */
    idle: () => busy ?? Promise.resolve(),
  };
}
