/** Security review 2026-12-07: what a signed-out visitor must not get.
 *  - /api/posts/stream answers 401 (it carries chat messages, reactions with names, polls).
 *  - GET /api/reactions answers 401 (who reacted, by name).
 *  - Link cards never fetch from loopback / private addresses.
 *  DB-free: the session is mocked; the routes return before touching the DB. */
import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/session", () => ({ getSessionEmail: async () => null }));

import { GET as streamGET } from "@/app/api/posts/stream/route";
import { GET as reactionsGET } from "@/app/api/reactions/route";
import { fetchUrlPreview } from "@/lib/urlpreview";

describe("signed out", () => {
  it("the live stream answers 401 and never opens", async () => {
    const r = await streamGET(new NextRequest("https://bsm.example/api/posts/stream"));
    expect(r.status).toBe(401);
    expect(r.headers.get("content-type")).not.toContain("text/event-stream");
  });

  it("reactions answer 401", async () => {
    const r = await reactionsGET(new NextRequest("https://bsm.example/api/reactions?targetType=post&ids=1,2"));
    expect(r.status).toBe(401);
  });
});

describe("link cards", () => {
  it("never fetch an internal address (the url alone comes back)", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    for (const u of ["http://127.0.0.1:3000/", "http://localhost/", "http://10.0.0.5/", "http://[::1]/", "http://169.254.169.254/latest/meta-data/"]) {
      await expect(fetchUrlPreview(u)).resolves.toEqual({ url: u });
    }
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
