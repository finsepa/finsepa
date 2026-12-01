/**
 * Compact structured Yahoo HTTP logs for Vercel log search (fleet-wide).
 * No secrets, tokens, or PII — symbol is a public ticker only.
 */

export type YahooStructuredLogEvent = {
  type: "yahoo_http";
  v: 1;
  ok: boolean;
  stale: boolean;
  fromCache: boolean;
  status: number | null;
  bucket: string | null;
  range: "1d" | "5d" | null;
  latencyMs: number | null;
  /** Public market symbol only (not user data). */
  symbol: string | null;
  killSwitch: boolean;
};

export function logYahooHttpEvent(event: Omit<YahooStructuredLogEvent, "type" | "v">): void {
  // Always emit in production so Vercel logs can aggregate across instances.
  // Keep one line JSON for queryability.
  const payload: YahooStructuredLogEvent = {
    type: "yahoo_http",
    v: 1,
    ok: event.ok,
    stale: event.stale,
    fromCache: event.fromCache,
    status: event.status,
    bucket: event.bucket,
    range: event.range,
    latencyMs: event.latencyMs,
    symbol: event.symbol,
    killSwitch: event.killSwitch,
  };
  if (event.ok && event.fromCache && !event.stale) {
    // Avoid flooding logs on hot cache hits — metrics still count them.
    return;
  }
  console.info(JSON.stringify(payload));
}
