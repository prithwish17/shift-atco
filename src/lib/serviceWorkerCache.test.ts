import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const source = readFileSync("public/sw.js", "utf8");
const origin = "https://atcora.in";

function worker() {
  const fetch = vi.fn();
  const put = vi.fn();
  const match = vi.fn().mockResolvedValue(undefined);
  const handlers: Record<string, (event: unknown) => void> = {};
  runInNewContext(source, {
    URL, fetch, caches: { match, open: async () => ({ put }) },
    self: { location: { origin }, addEventListener: (key: string, fn: () => void) => { handlers[key] = fn; } },
  });
  async function request(path: string, mode = "cors") {
    let result: Promise<Response> | undefined;
    const pending: Promise<unknown>[] = [];
    handlers.fetch({
      request: { method: "GET", mode, url: new URL(path, origin).href },
      respondWith: (promise: Promise<Response>) => { result = promise; },
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    });
    const response = await result;
    await Promise.all(pending);
    return response;
  }
  return { request, fetch, put, match };
}

it("leaves deployment checks and database requests to the browser", async () => {
  const sw = worker();
  for (const path of ["/version.json", "/api/supabase/rest/v1/rosters", "https://example.supabase.co/rest/v1"]) {
    await sw.request(path);
  }
  expect(sw.fetch).not.toHaveBeenCalled();
  expect(sw.match).not.toHaveBeenCalled();
});

it("refreshes the offline shell only after successful navigation", async () => {
  const sw = worker();
  sw.fetch.mockResolvedValue(new Response("new", { headers: { "content-type": "text/html" } }));
  await sw.request("/employee/roster", "navigate");
  expect(sw.put).toHaveBeenCalledWith("/index.html", expect.any(Response));
  sw.fetch.mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
  await sw.request("/employee", "navigate");
  expect(sw.put).toHaveBeenCalledTimes(1);
  sw.fetch.mockRejectedValueOnce(new Error("offline"));
  sw.match.mockResolvedValueOnce(new Response("offline copy"));
  expect(await (await sw.request("/employee", "navigate"))?.text()).toBe("offline copy");
});

it("reuses hashed assets without fetching and never stores HTML under missing chunk URLs", async () => {
  const sw = worker();
  sw.match.mockResolvedValueOnce(new Response("cached"));
  await sw.request("/assets/bundle-abc.js");
  expect(sw.fetch).not.toHaveBeenCalled();
  sw.fetch.mockResolvedValueOnce(new Response("fallback", { headers: { "content-type": "text/html" } }));
  await sw.request("/assets/missing.js");
  expect(sw.put).not.toHaveBeenCalled();
});
