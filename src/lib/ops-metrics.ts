/* One log line a minute for the quality work (2026-12-07): memory by kind, live-stream listeners, the DB pool.
 *   [metrics] rss=… heap=… ext=… ab=… live=… personal=… pg=total/idle/waiting pools=… up=…m
 * external / arrayBuffers growing = image buffers; heap growing = maps or listeners; live = open SSE streams
 * (web + apps); pools must stay 1. Read with `pm2 logs bsm-portal | grep metrics`. Nothing personal is logged. */
import { pool } from "./db";
import { liveBus } from "./live";
import { personalBus } from "./personal-live";

const g = globalThis as unknown as { __bguruMetrics?: ReturnType<typeof setInterval>; __pgPoolsMade?: number };
const mb = (n: number) => Math.round(n / 1048576);

export function metricsLine(): string {
  const m = process.memoryUsage();
  const personal = personalBus.eventNames().reduce((n, e) => n + personalBus.listenerCount(e), 0);
  return (
    `[metrics] rss=${mb(m.rss)}M heap=${mb(m.heapUsed)}/${mb(m.heapTotal)}M ext=${mb(m.external)}M ab=${mb(m.arrayBuffers)}M` +
    ` live=${liveBus.listenerCount("change")} personal=${personal}` +
    ` pg=${pool.totalCount}/${pool.idleCount}/${pool.waitingCount} pools=${g.__pgPoolsMade ?? 1}` +
    ` up=${Math.round(process.uptime() / 60)}m`
  );
}

export function ensureOpsMetrics(everyMs = 60_000): void {
  if (g.__bguruMetrics) return;
  g.__bguruMetrics = setInterval(() => console.log(metricsLine()), everyMs);
  g.__bguruMetrics.unref?.();
}
