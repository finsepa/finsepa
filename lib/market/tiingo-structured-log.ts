/**
 * Compact structured Tiingo HTTP logs for Vercel log search (fleet-wide).
 * No secrets, tokens, or PII — symbol is a public ticker only.
 */

export type TiingoStructuredLogEvent = {
  type: "tiingo_http";
  v: 1;
  ok: boolean;
  stale: boolean;
  fromCache: boolean;
  status: number | null;
  bucket: string | null;
  kind: "snapshot" | "bars" | "batch";
  latencyMs: number | null;
  bytes: number | null;
  symbol: string | null;
  tickerCount: number | null;
  killSwitch: boolean;
};

export type TiingoQuotaLogEvent = {
  type: "tiingo_quota";
  v: 1;
  kind: "hourly_requests" | "monthly_bytes";
  thresholdPct: 50 | 75 | 90;
  usagePct: number;
  used: number;
  limit: number;
};

export function logTiingoHttpEvent(event: Omit<TiingoStructuredLogEvent, "type" | "v">): void {
  const payload: TiingoStructuredLogEvent = {
    type: "tiingo_http",
    v: 1,
    ok: event.ok,
    stale: event.stale,
    fromCache: event.fromCache,
    status: event.status,
    bucket: event.bucket,
    kind: event.kind,
    latencyMs: event.latencyMs,
    bytes: event.bytes,
    symbol: event.symbol,
    tickerCount: event.tickerCount,
    killSwitch: event.killSwitch,
  };
  if (event.ok && event.fromCache && !event.stale) return;
  console.info(JSON.stringify(payload));
}

export function logTiingoQuotaEvent(event: Omit<TiingoQuotaLogEvent, "type" | "v">): void {
  const payload: TiingoQuotaLogEvent = {
    type: "tiingo_quota",
    v: 1,
    kind: event.kind,
    thresholdPct: event.thresholdPct,
    usagePct: event.usagePct,
    used: event.used,
    limit: event.limit,
  };
  console.warn(JSON.stringify(payload));
}
