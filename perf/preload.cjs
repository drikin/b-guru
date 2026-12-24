/* perf/run.mjs が next start の前に読ませる: 外への通信を止め、メモリと後始末の数を答える口を開ける。 */
const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const local = (h) => /^(127\.0\.0\.1|localhost|\[::1\])$/.test(h);
const realFetch = globalThis.fetch;
globalThis.fetch = (u, o) => (local(new URL(String(u?.url ?? u)).hostname) ? realFetch(u, o) : Promise.reject(new Error("perf: outbound blocked")));
https.request = https.get = () => {
  throw new Error("perf: outbound blocked");
};
if (process.env.PERF_STAT_PORT && process.argv.includes("start")) {
  http
    .createServer((_q, r) => {
      for (let i = 0; i < 3; i++) global.gc();
      const m = process.memoryUsage();
      r.end(
        JSON.stringify({
          rss: m.rss,
          heap: m.heapUsed,
          external: m.external,
          files: fs.readdirSync(process.platform === "darwin" ? "/dev/fd" : "/proc/self/fd").length,
          live: globalThis.__bguruLiveBus?.listenerCount("change") ?? null,
        })
      );
    })
    .on("error", () => {})
    .listen(Number(process.env.PERF_STAT_PORT), "127.0.0.1");
}
