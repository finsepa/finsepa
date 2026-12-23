/**
 * Dev scheduler: ticks go through the token-guarded dev route; the in-process path refuses stale code.
 *   npx tsx --test lib/finsepa-rating/local-scheduler.test.ts
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

let tick: typeof import("./local-tick.server");
let route: typeof import("@/app/api/dev/finsepa-rating-scheduler/tick/route");
let sched: typeof import("./local-scheduler");
const root = mkdtempSync(path.join(os.tmpdir(), "finr-sched-"));

before(async () => {
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) => (r === "server-only" ? {} : load(r, ...a));
  tick = await import("./local-tick.server");
  sched = await import("./local-scheduler");
  route = await import("@/app/api/dev/finsepa-rating-scheduler/tick/route");
});
after(() => rmSync(root, { recursive: true, force: true }));

test("stale-code guard reports rating sources edited after load, ignoring tests", () => {
  const dir = path.join(root, "lib", "finsepa-rating");
  mkdirSync(dir, { recursive: true });
  const t0 = Date.parse("2026-12-23T05:00:00Z") / 1000;
  for (const f of ["preview.ts", "refresh.server.ts", "preview.test.ts"]) {
    writeFileSync(path.join(dir, f), "");
    utimesSync(path.join(dir, f), t0, t0);
  }
  const loadedAt = (t0 + 60) * 1000;
  assert.equal(tick.ratingSourceChangedAfterLoad(loadedAt, root), null);
  utimesSync(path.join(dir, "preview.test.ts"), t0 + 120, t0 + 120);
  assert.equal(tick.ratingSourceChangedAfterLoad(loadedAt, root), null, "test edits do not matter");
  utimesSync(path.join(dir, "preview.ts"), t0 + 120, t0 + 120);
  assert.equal(tick.ratingSourceChangedAfterLoad(loadedAt, root), "preview.ts");
});

test("tick route: 404 without the scheduler's per-process token, never cached", async () => {
  const env = { ...process.env };
  Object.assign(process.env, { NODE_ENV: "development", FINSEPA_RATING_DEV_HARNESS: "1", EODHD_API_KEY: "x" });
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  delete process.env.CI;
  try {
    const req = (token?: string, host = "localhost:3000") =>
      new Request(`http://${host}${sched.LOCAL_TICK_PATH}`, { method: "POST", headers: { host, ...(token ? { [sched.LOCAL_TICK_HEADER]: token } : {}) } });
    // No scheduler armed in this process → no token → always 404.
    assert.equal(sched.localSchedulerToken(), null);
    let res = await route.POST(req("anything"));
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    (globalThis as { __finsepaRatingScheduler?: unknown }).__finsepaRatingScheduler = { token: "a".repeat(64) };
    res = await route.POST(req("b".repeat(64)));
    assert.equal(res.status, 404, "wrong token");
    res = await route.POST(req("ä"));
    assert.equal(res.status, 404, "non-ascii / wrong length");
    res = await route.POST(req("a".repeat(64), "example.com"));
    assert.equal(res.status, 404, "non-local host");
    process.env.FINSEPA_RATING_LOCAL_SCHEDULER = "0";
    res = await route.POST(req("a".repeat(64)));
    assert.equal(res.status, 404, "scheduler disabled");
  } finally {
    delete (globalThis as { __finsepaRatingScheduler?: unknown }).__finsepaRatingScheduler;
    for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
    Object.assign(process.env, env);
  }
});
