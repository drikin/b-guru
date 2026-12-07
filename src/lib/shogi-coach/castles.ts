/* ☗ 囲いの見分け（先手の目で書いた形。後手は回して当てる）。
 *
 *   形は駒の最小限の配置だけで見る（歩の形までは見ない）。上から順に、より完成した囲いを先に当てる。
 *   level: その囲いを教え始める段階（コーチの段階 1〜10）。next: 次に目指す形のひとこと。 */
import type { Side } from "../shogi-rules";
import { has, type Board } from "./board";

export type CastleId =
  | "anaguma_ibisha"
  | "anaguma_furibisha"
  | "ginkanmuri"
  | "takamino"
  | "honmino"
  | "katamino"
  | "kinyagura"
  | "funagakoi";

export type Castle = {
  id: CastleId;
  name: string;
  /** その囲いに当てはまる駒（先手の目の升 → 駒）。 */
  pieces: [number, string][];
  /** 戦型: 居飛車向き / 振り飛車向き。 */
  style: "ibisha" | "furibisha";
  /** ひとことの解説（帯に収まる短さ）。 */
  tip: string;
  /** 次の一歩（より堅い形へ）。なければ null。 */
  next: string | null;
};

export const CASTLES: Castle[] = [
  {
    id: "anaguma_ibisha",
    name: "居飛車穴熊",
    pieces: [[99, "K"], [98, "L"], [88, "S"], [79, "G"]],
    style: "ibisha",
    tip: "玉を隅に潜らせる、いちばん堅い囲い。王手がかかりにくいので強く攻められます",
    next: "金をもう 1 枚 78 に寄せると「松尾流」に近い堅さに",
  },
  {
    id: "anaguma_furibisha",
    name: "振り飛車穴熊",
    pieces: [[19, "K"], [18, "L"], [28, "S"], [39, "G"]],
    style: "furibisha",
    tip: "振り飛車の穴熊。玉が遠いので、駒損しても攻め合いで勝ちやすい形です",
    next: null,
  },
  {
    id: "ginkanmuri",
    name: "銀冠",
    pieces: [[28, "K"], [27, "S"], [37, "G"], [38, "G"]],
    style: "furibisha",
    tip: "銀が玉の頭を守る、上からの攻めに強い美濃の発展形です",
    next: null,
  },
  {
    id: "takamino",
    name: "高美濃",
    pieces: [[28, "K"], [38, "S"], [37, "G"], [49, "G"]],
    style: "furibisha",
    tip: "美濃より上に厚い形。端歩を突き、銀を 27 に上がれば銀冠です",
    next: "銀を 27、金を 38 へ寄せると「銀冠」",
  },
  {
    id: "honmino",
    name: "美濃囲い",
    pieces: [[28, "K"], [38, "S"], [49, "G"], [58, "G"]],
    style: "furibisha",
    tip: "振り飛車の基本の囲い。少ない手数で横からの攻めに強い形です",
    next: "46 歩・金 47→37 で「高美濃」へ",
  },
  {
    id: "katamino",
    name: "片美濃",
    pieces: [[28, "K"], [38, "S"], [49, "G"]],
    style: "furibisha",
    tip: "美濃囲いのあと一歩手前。金を 58 に寄せると本美濃です",
    next: "金を 58 に寄せて「美濃囲い」",
  },
  {
    id: "kinyagura",
    name: "金矢倉",
    pieces: [[88, "K"], [78, "G"], [77, "S"], [67, "G"]],
    style: "ibisha",
    tip: "居飛車の代表的な囲い。正面からの攻めに強く、玉の上が厚い形です",
    next: null,
  },
  {
    id: "funagakoi",
    name: "舟囲い",
    pieces: [[78, "K"], [69, "G"], [58, "G"]],
    style: "ibisha",
    tip: "対振り飛車で早く戦える簡単な囲い。上からの攻めには少し薄いので注意",
    next: "左美濃や穴熊に組み替えるとさらに堅く",
  },
];

/** その側が今組んでいる囲い（いちばん完成したもの）。なければ null。 */
export function detectCastle(b: Board, side: Side): Castle | null {
  for (const c of CASTLES) if (c.pieces.every(([s, code]) => has(b, side, s, code))) return c;
  return null;
}
