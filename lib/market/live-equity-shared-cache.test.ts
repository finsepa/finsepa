import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  clearSharedLiveCache,
  sharedLiveCacheGet,
  sharedLiveCacheSize,
} from "@/lib/market/live-equity-shared-cache";

describe("sharedLiveCacheGet", () => {
  it("coalesces parallel loaders for the same key", async () => {
    clearSharedLiveCache();
    let loads = 0;
    const loader = async () => {
      loads += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true as const };
    };
    const [a, b, c] = await Promise.all([
      sharedLiveCacheGet("t1", 5_000, loader),
      sharedLiveCacheGet("t1", 5_000, loader),
      sharedLiveCacheGet("t1", 5_000, loader),
    ]);
    assert.equal(loads, 1);
    assert.deepEqual(a, { ok: true });
    assert.deepEqual(b, { ok: true });
    assert.deepEqual(c, { ok: true });
    assert.equal(sharedLiveCacheSize(), 1);
    clearSharedLiveCache();
  });
});
