import type { NextConfig } from "next";

/** 「uploads」を、どの文字を %xx で書いてあっても拾う正規表現（public の側は符号をほどいてから探すので、
 *  /%75ploads/… が素通りしていた）。 */
const UPLOADS = [..."uploads"].map((c) => `(?:${c}|%${c.charCodeAt(0).toString(16)})`).join("");

const nextConfig: NextConfig = {
  // next/image は使っていない。/_next/image（誰でも叩ける画像の変換）を 404 にして、変換の部品の
  // 脆弱性（GHSA-2464-fhr4-w9xw・GHSA-7qx7-33qx-rqx2 など）の入口を無くす。
  images: { unoptimized: true },
  /**
   * 上げられた写真は public/uploads にあり、next start は起動のときにそこにあったファイルを
   * /uploads/<名前> でログインなしに（縮小前の原本を）配ってしまう。画面もアプリも /api/media だけを
   * 使うので、public を見る前にログイン確認つきの経路へ流す（セキュリティレビュー 2026-12-24）。
   * ドリ日記の画像はメールに載るので、もともと公開の経路へ。
   */
  async rewrites() {
    return {
      beforeFiles: [
        { source: `/:u(${UPLOADS})/drinews/:filename`, destination: "/api/drinews/image/:filename" },
        { source: `/:u(${UPLOADS})/:filename`, destination: "/api/media/:filename" },
        // それより深いもの・区切りの / まで符号にしたもの（/uploads%2Fx）は 401 / 404 に。
        { source: `/:u(${UPLOADS})/:path*`, destination: "/api/media/-" },
        { source: `/:u(${UPLOADS}%2f.*)`, destination: "/api/media/-" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },

  /**
   * NOTE: `crossOrigin: "anonymous"` was considered here to stop the browser
   * masking our own chunk errors as "Script error." — but it is NOT safe on
   * this deployment. The attribute makes the browser fetch every script in CORS
   * mode, and nginx does not return `Access-Control-Allow-Origin` for
   * /_next/static/ (verified: `curl -I -H 'Origin: ...'` returns no CORS
   * header). Enabling it would fail every script load and take the whole app
   * down. To use it, nginx must first add the header for /_next/static/.
   *
   * The error badge instead recovers what it can from `e.error` in page.tsx.
   */
};

export default nextConfig;
