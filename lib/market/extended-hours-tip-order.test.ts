import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { extendedHoursTipProviderOrder } from "@/lib/market/stock-extended-hours-pick";

describe("extendedHoursTipProviderOrder", () => {
  it("prefers Tiingo first when tip=tiingo", () => {
    assert.deepEqual(extendedHoursTipProviderOrder("tiingo"), ["tiingo", "massive", "yahoo"]);
  });

  it("prefers Massive first when tip=massive", () => {
    assert.deepEqual(extendedHoursTipProviderOrder("massive"), ["massive", "tiingo", "yahoo"]);
  });

  it("prefers Yahoo first when tip=yahoo", () => {
    assert.deepEqual(extendedHoursTipProviderOrder("yahoo"), ["yahoo", "massive", "tiingo"]);
  });
});
