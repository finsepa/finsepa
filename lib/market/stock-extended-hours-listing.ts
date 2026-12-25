/**
 * Listing identity for the extended-hours header route. Clients may omit `exchange` / `country`
 * (cold iOS warmup before page-initial / header-meta) — fall back to the server's cached
 * fundamentals identity instead of assuming a US listing.
 */

export type ExtendedHoursListingHints = {
  exchange: string | null;
  countryIso: string | null;
};

function nonEmpty(v: string | null | undefined): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s : null;
}

export function hasExtendedHoursListingHint(hints: ExtendedHoursListingHints): boolean {
  return nonEmpty(hints.exchange) != null || nonEmpty(hints.countryIso) != null;
}

/**
 * Client hints when present; otherwise the trusted server identity. Null when neither is known
 * (unknown instrument, identity load failed) so the caller answers `quote: null`.
 */
export async function resolveExtendedHoursListingMeta(
  dataTicker: string,
  hints: ExtendedHoursListingHints,
  loadIdentity: (ticker: string) => Promise<{ exchange: string | null; countryIso: string | null } | null>,
): Promise<ExtendedHoursListingHints | null> {
  if (hasExtendedHoursListingHint(hints)) {
    return { exchange: nonEmpty(hints.exchange), countryIso: nonEmpty(hints.countryIso) };
  }
  try {
    const identity = await loadIdentity(dataTicker);
    const exchange = nonEmpty(identity?.exchange);
    const countryIso = nonEmpty(identity?.countryIso);
    if (exchange == null && countryIso == null) return null;
    return { exchange, countryIso };
  } catch {
    return null;
  }
}
