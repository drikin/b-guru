/** fetch, tried again after each delay in `delaysMs` while the answer is a network error or a 5xx.
 *  4xx and 2xx come back at once. The last try's answer (or error) is what the caller gets. */
export async function fetchWithRetry(
  attempt: () => Promise<Response>,
  delaysMs: number[],
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<Response> {
  for (let i = 0; ; i++) {
    const last = i >= delaysMs.length;
    try {
      const r = await attempt();
      if (r.status < 500 || last) return r;
    } catch (e) {
      if (last) throw e;
    }
    await wait(delaysMs[i]);
  }
}
