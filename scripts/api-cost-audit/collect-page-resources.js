/**
 * Injected via CDP — summarize Performance resource timings for localhost API calls.
 */
(() => {
  const entries = performance.getEntriesByType("resource");
  const api = entries.filter((e) => String(e.name).includes("/api/"));
  const by = {};
  let bytes = 0;
  for (const e of api) {
    const u = e.name;
    let cat = "api_other";
    if (u.includes("/live-price")) cat = "live_price";
    else if (u.includes("/equities/live-quotes")) cat = "equities_live_quotes";
    else if (u.includes("/crypto/live-quotes")) cat = "crypto_live_quotes";
    else if (u.includes("/chart")) cat = "chart";
    else if (u.includes("/portfolio")) cat = "portfolio";
    else if (u.includes("/extended")) cat = "extended_hours";
    by[cat] = (by[cat] || 0) + 1;
    bytes += e.transferSize || 0;
  }
  return {
    href: location.href,
    apiCount: api.length,
    byCategory: by,
    transferBytesApprox: bytes,
    top: api
      .slice(-15)
      .map((e) => ({
        name: e.name.replace(location.origin, "").slice(0, 100),
        ms: Math.round(e.duration),
        transfer: e.transferSize,
      })),
  };
})();
