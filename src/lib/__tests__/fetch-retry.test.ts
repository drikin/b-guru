import { describe, it, expect } from "vitest";
import { fetchWithRetry } from "../fetch-retry";

const res = (status: number) => new Response("{}", { status });
const noWait = async () => {};

describe("fetchWithRetry", () => {
  it("returns a 2xx or 4xx at once", async () => {
    let n = 0;
    expect((await fetchWithRetry(async () => (n++, res(401)), [1, 1], noWait)).status).toBe(401);
    expect(n).toBe(1);
  });
  it("tries again on 502 and on a network error, then succeeds", async () => {
    const seq: Array<() => Response> = [() => res(502), () => { throw new TypeError("network"); }, () => res(200)];
    let i = 0;
    expect((await fetchWithRetry(async () => seq[i++](), [1, 1, 1], noWait)).status).toBe(200);
    expect(i).toBe(3);
  });
  it("gives the last answer when every try fails", async () => {
    let n = 0;
    expect((await fetchWithRetry(async () => (n++, res(503)), [1, 1], noWait)).status).toBe(503);
    expect(n).toBe(3);
    await expect(fetchWithRetry(async () => { throw new TypeError("down"); }, [1], noWait)).rejects.toThrow("down");
  });
});
