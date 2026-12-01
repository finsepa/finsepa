import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  parseStockFeelTestAlias,
  resolveStockDataTicker,
  stockFeelTestApproach,
} from "@/lib/market/stock-feel-test-aliases";
import { tiingoSymbolForEquity } from "@/lib/market/tiingo-equity-symbol";

describe("stock feel-test aliases", () => {
  it("parses TSLA_TIINGO and typo TSLA_TINGO", () => {
    assert.equal(stockFeelTestApproach("TSLA_TIINGO"), "tiingo");
    assert.equal(stockFeelTestApproach("TSLA_TINGO"), "tiingo");
    assert.equal(resolveStockDataTicker("TSLA_TIINGO"), "TSLA");
    assert.equal(parseStockFeelTestAlias("jpm_tiingo")?.label, "Tiingo 24x5");
  });

  it("maps equities to Tiingo tickers", () => {
    assert.equal(tiingoSymbolForEquity("TSLA"), "TSLA");
    assert.equal(tiingoSymbolForEquity("AAPL.US"), "AAPL");
    assert.equal(tiingoSymbolForEquity("BRK-B"), "BRK-B");
    assert.equal(tiingoSymbolForEquity("GSPC.INDX"), null);
  });
});
