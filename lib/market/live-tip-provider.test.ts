import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import {
  inspectLiveTipProviderEnv,
  resolveLiveTipProviderEnv,
} from "@/lib/market/live-tip-provider";

const PREV_TIP = process.env.LIVE_TIP_PROVIDER;
const PREV_PUB = process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER;

afterEach(() => {
  if (PREV_TIP === undefined) delete process.env.LIVE_TIP_PROVIDER;
  else process.env.LIVE_TIP_PROVIDER = PREV_TIP;
  if (PREV_PUB === undefined) delete process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER;
  else process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER = PREV_PUB;
});

describe("inspectLiveTipProviderEnv", () => {
  it("defaults to yahoo when unset", () => {
    delete process.env.LIVE_TIP_PROVIDER;
    delete process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER;
    const info = inspectLiveTipProviderEnv();
    assert.equal(info.provider, "yahoo");
    assert.equal(info.mismatch, false);
    assert.equal(info.partial, false);
  });

  it("requires both env vars for full Tiingo parity", () => {
    process.env.LIVE_TIP_PROVIDER = "tiingo";
    delete process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER;
    const info = inspectLiveTipProviderEnv();
    assert.equal(info.provider, "tiingo");
    assert.equal(info.partial, true);
    assert.equal(info.mismatch, false);
  });

  it("flags mismatch and prefers public", () => {
    process.env.LIVE_TIP_PROVIDER = "tiingo";
    process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER = "yahoo";
    const info = inspectLiveTipProviderEnv();
    assert.equal(info.mismatch, true);
    assert.equal(info.provider, "yahoo");
    assert.equal(resolveLiveTipProviderEnv(), "yahoo");
  });

  it("accepts matching tiingo pair", () => {
    process.env.LIVE_TIP_PROVIDER = "tiingo";
    process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER = "tiingo";
    const info = inspectLiveTipProviderEnv();
    assert.equal(info.provider, "tiingo");
    assert.equal(info.mismatch, false);
    assert.equal(info.partial, false);
  });
});
