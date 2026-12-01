#!/usr/bin/env python3
"""Smoke: yfinance last price for BTC-USD only (compare to Binance live tip)."""
from __future__ import annotations

import json
import time

import yfinance as yf


def main() -> None:
    t0 = time.time()
    ticker = yf.Ticker("BTC-USD")
    # fast_info is the light live-ish snapshot; history(1d) is a fallback
    price = None
    prev_close = None
    source = None
    try:
        fi = ticker.fast_info
        price = float(fi.last_price) if getattr(fi, "last_price", None) is not None else None
        prev_close = (
            float(fi.previous_close) if getattr(fi, "previous_close", None) is not None else None
        )
        source = "fast_info"
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"fast_info_error": str(e)}))

    if price is None:
        hist = ticker.history(period="5d", interval="1m")
        if not hist.empty:
            price = float(hist["Close"].iloc[-1])
            source = "history_1m"
            if len(hist) > 1:
                # rough prior UTC day open/close not attempted here
                pass

    out = {
        "ok": price is not None and price > 0,
        "symbol": "BTC-USD",
        "source": f"yfinance/{source}",
        "price": price,
        "previousClose": prev_close,
        "elapsedMs": int((time.time() - t0) * 1000),
        "yfinance": yf.__version__,
    }
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
