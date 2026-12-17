#!/usr/bin/env node
/**
 * Phase 2.4.1 — real-session validation (run during pre / AH / overnight).
 *
 * Usage (from repo root, with .env.local loaded):
 *   node --env-file=.env.local scripts/validate-us-equity-session.mjs
 *   node --env-file=.env.local scripts/validate-us-equity-session.mjs AAPL SPY IBIT
 *
 * Reports session, provider quote age, official close, EH print, and whether
 * the secondary row should show. Does not poll in a loop. Does not print tokens.
 */
import { pathToFileURL } from "node:url";

const token = process.env.TIINGO_API_KEY || process.env.TIINGO_TOKEN;
if (!token) {
  console.error("Missing TIINGO_API_KEY / TIINGO_TOKEN in env.");
  process.exit(1);
}

const symbols = (process.argv.slice(2).length ? process.argv.slice(2) : ["AAPL", "NVDA", "SPY", "QQQ", "IBIT"])
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

function nyParts(d = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
  const hour = Number(get("hour"));
  const minute = Number(get("minute"));
  return {
    weekday: get("weekday"),
    ymd: `${get("year")}-${get("month")}-${get("day")}`,
    dayMinutes: hour * 60 + minute,
    label: `${get("weekday")} ${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")} ET`,
  };
}

/** Mirrors production session windows (incl. early-close heuristics used in app). */
function resolveSession(now = new Date()) {
  const { weekday, dayMinutes, ymd } = nyParts(now);
  if (weekday === "Sat") return "closed";
  if (weekday === "Sun") return dayMinutes >= 20 * 60 ? "overnight" : "closed";
  // Early-close days (day after Thanksgiving, Dec 24 weekday, Jul 3 weekday trading day)
  // — keep in sync with lib/market/us-equity-exchange-holidays.ts
  const early = isEarlyCloseYmd(ymd);
  const regularClose = early ? 13 * 60 : 16 * 60;
  const postEnd = early ? 17 * 60 : 20 * 60;
  if (dayMinutes < 4 * 60) return "overnight";
  if (dayMinutes < 9 * 60 + 30) return "pre";
  if (dayMinutes < regularClose) return "regular";
  if (dayMinutes < postEnd) return "post";
  if (dayMinutes < 20 * 60) return "closed";
  if (weekday === "Fri") return "closed";
  return "overnight";
}

function isEarlyCloseYmd(ymd) {
  // Lightweight mirror for the CLI — full calendar lives in TypeScript modules.
  const [y, m, d] = ymd.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
  if (wd === 0 || wd === 6) return false;
  if (m === 12 && d === 24) return true;
  if (m === 7 && d === 3) return true;
  // Day after Thanksgiving ≈ 4th Thu + 1
  if (m === 11) {
    let thurs = 0;
    for (let day = 1; day <= 30; day++) {
      if (new Date(Date.UTC(y, 10, day, 12)).getUTCDay() === 4) {
        thurs += 1;
        if (thurs === 4) return d === day + 1;
      }
    }
  }
  return false;
}

async function fetchTiingo(symbolsList) {
  const url =
    `https://api.tiingo.com/tiingo/equity/intraday?tickers=${encodeURIComponent(symbolsList.join(",").toLowerCase())}` +
    `&token=${encodeURIComponent(token)}`;
  const res = await fetch(url, { cache: "no-store", headers: { Accept: "application/json" } });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Tiingo HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return JSON.parse(text);
}

function classifyStamp(iso) {
  if (!iso) return { sessionBucket: "unknown", et: null, utc: null, ageSec: null };
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return { sessionBucket: "unknown", et: null, utc: null, ageSec: null };
  const { dayMinutes, label } = nyParts(d);
  let sessionBucket = "regular";
  if (dayMinutes < 4 * 60 || dayMinutes >= 20 * 60) sessionBucket = "overnight";
  else if (dayMinutes < 9 * 60 + 30) sessionBucket = "pre";
  else if (dayMinutes < 16 * 60) sessionBucket = "regular";
  else sessionBucket = "post";
  const ageSec = Math.round((Date.now() - d.getTime()) / 1000);
  return {
    sessionBucket,
    et: label,
    utc: d.toISOString(),
    ageSec,
  };
}

const now = new Date();
const wall = resolveSession(now);
const ny = nyParts(now);

console.log("=== Finsepa US equity session validation ===");
console.log("now_utc", now.toISOString());
console.log("now_et", ny.label);
console.log("resolved_session", wall);
console.log("provider", "tiingo:/tiingo/equity/intraday");
console.log("");

const rows = await fetchTiingo(symbols);
const byTicker = new Map((Array.isArray(rows) ? rows : []).map((r) => [String(r.ticker || "").toUpperCase(), r]));

for (const sym of symbols) {
  const r = byTicker.get(sym);
  if (!r) {
    console.log(JSON.stringify({ instrument: sym, error: "no_row" }));
    continue;
  }
  const stamp = classifyStamp(r.timestamp);
  const price = typeof r.tngoLast === "number" ? r.tngoLast : null;
  const prevClose = typeof r.prevClose === "number" ? r.prevClose : null;
  const belongsToActive =
    wall === "regular"
      ? stamp.sessionBucket === "regular"
      : wall === "pre"
        ? stamp.sessionBucket === "pre"
        : wall === "post"
          ? stamp.sessionBucket === "post"
          : wall === "overnight"
            ? stamp.sessionBucket === "overnight"
            : false;
  const priceEqualsClose =
    price != null && prevClose != null && Math.abs(price - prevClose) < 0.0001;
  // Secondary visible outside RTH when stamp belongs to active EH session
  // (price may equal close — 0.00% is valid).
  const secondaryShouldShow =
    (wall === "pre" || wall === "post" || wall === "overnight") && belongsToActive && !priceEqualsClose
      ? true
      : (wall === "pre" || wall === "post" || wall === "overnight") && belongsToActive;

  // Refine: equal price OK if stamp is EH; frozen RTH during overnight → hide
  const secondary =
    wall === "regular" || wall === "closed"
      ? false
      : belongsToActive && stamp.sessionBucket !== "regular";

  const ehChangeAbs =
    secondary && price != null && prevClose != null ? price - prevClose : null;
  const ehChangePct =
    ehChangeAbs != null && prevClose ? (ehChangeAbs / prevClose) * 100 : null;

  console.log(
    JSON.stringify(
      {
        instrument: sym,
        resolvedSession: wall,
        provider: "tiingo",
        quoteTimestampEt: stamp.et,
        quoteTimestampUtc: stamp.utc,
        quoteAgeSec: stamp.ageSec,
        stampSessionBucket: stamp.sessionBucket,
        tngoLast: price,
        prevClose,
        belongsToActiveSession: belongsToActive,
        secondaryRowShouldShow: secondary,
        extendedChangeAbs: ehChangeAbs,
        extendedChangePct: ehChangePct,
        note:
          wall !== "regular" && stamp.sessionBucket === "regular"
            ? "stamp looks like frozen RTH — do not treat as live EH"
            : undefined,
      },
      null,
      0,
    ),
  );
}

console.log("\nDone. Re-run during pre-market / after-hours / overnight for live EH evidence.");
