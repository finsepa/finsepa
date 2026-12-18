/**
 * Fair extras selection under EQUITY_LIVE_QUOTE_MAX_BATCH (Phase 2.6.2).
 * Client-safe pure helpers — no network.
 *
 * High-priority symbols (active asset / portfolio) are always included first.
 * Remaining capacity rotates through lower-priority extras by age + epoch so
 * no eligible instrument is permanently starved.
 */

export type EquityLiveQuoteRotationTier = {
  /** Lower = higher priority (0 active · 1 portfolio · 2 watchlist · 3 fill). */
  priority: number;
  symbols: readonly string[];
};

export type SelectFairBatchExtrasArgs = {
  tiers: readonly EquityLiveQuoteRotationTier[];
  /** Last time the symbol was included in a successful tip batch (ms). Missing = never. */
  lastIncludedAtMs: ReadonlyMap<string, number>;
  nowMs: number;
  /** Max extras to return (typically batch cap − hub slots). */
  maxExtras: number;
  /** Increments each poll; breaks ties for fair round-robin. */
  rotationEpoch: number;
};

function normalizeSymbol(raw: string): string | null {
  const s = raw.trim().toUpperCase();
  if (!s || s === "*") return null;
  return s;
}

/**
 * Select up to `maxExtras` symbols: priority 0–1 fully (deduped), then age-ordered
 * rotation of priority ≥2 so every eligible symbol eventually enters the batch.
 */
export function selectFairBatchExtras(args: SelectFairBatchExtrasArgs): string[] {
  const max = Math.max(0, Math.floor(args.maxExtras));
  if (max < 1) return [];

  const seen = new Set<string>();
  const high: string[] = [];
  const low: string[] = [];

  const sortedTiers = [...args.tiers].sort((a, b) => a.priority - b.priority);
  for (const tier of sortedTiers) {
    for (const raw of tier.symbols) {
      const s = normalizeSymbol(raw);
      if (!s || seen.has(s)) continue;
      seen.add(s);
      if (tier.priority <= 1) high.push(s);
      else low.push(s);
    }
  }

  // Keep a slice for lower-priority rotation so large portfolios cannot permanently starve
  // watchlist / markets fill under the batch cap.
  const rotationReserve =
    low.length === 0 ? 0 : Math.min(low.length, Math.max(4, Math.floor(max * 0.2)));
  const highCap = Math.max(0, max - rotationReserve);

  const out: string[] = [];
  for (const s of high) {
    if (out.length >= highCap) break;
    out.push(s);
  }

  const remaining = max - out.length;
  if (remaining <= 0 || low.length === 0) return out;

  // Oldest inclusion first; never-included (0) sorts before any timestamp.
  // Tie-break: (index + epoch) % n for stable rotation among equal ages.
  const ranked = low
    .map((s, index) => ({
      s,
      index,
      last: args.lastIncludedAtMs.get(s) ?? 0,
    }))
    .sort((a, b) => {
      if (a.last !== b.last) return a.last - b.last;
      const ra = (a.index + args.rotationEpoch) % low.length;
      const rb = (b.index + args.rotationEpoch) % low.length;
      return ra - rb;
    });

  for (const row of ranked.slice(0, remaining)) {
    out.push(row.s);
  }
  return out;
}

export type FairBatchRotationSimResult = {
  inclusionCounts: Record<string, number>;
  neverIncluded: string[];
  /** Max ticks between consecutive inclusions (or until first). */
  maxGapTicks: number;
  p95GapTicks: number;
  medianGapTicks: number;
  /** Max extras actually selected across ticks. */
  maxBatchExtras: number;
  /** Mean extras selected. */
  meanBatchExtras: number;
  ticks: number;
  eligibleCount: number;
};

/** Simulate N poll ticks; returns per-symbol inclusion counts and gap stats. */
export function simulateFairBatchRotation(args: {
  tiers: readonly EquityLiveQuoteRotationTier[];
  maxExtras: number;
  ticks: number;
  pollIntervalMs: number;
  nowMs?: number;
}): FairBatchRotationSimResult {
  const all = new Set<string>();
  for (const t of args.tiers) {
    for (const raw of t.symbols) {
      const s = normalizeSymbol(raw);
      if (s) all.add(s);
    }
  }

  const inclusionCounts: Record<string, number> = {};
  for (const s of all) inclusionCounts[s] = 0;

  const lastIncluded = new Map<string, number>();
  const lastIncludeTick = new Map<string, number>();
  const gaps: number[] = [];
  let maxBatchExtras = 0;
  let sumBatchExtras = 0;
  const start = args.nowMs ?? 1_000_000;

  for (let tick = 0; tick < args.ticks; tick++) {
    const nowMs = start + tick * args.pollIntervalMs;
    const batch = selectFairBatchExtras({
      tiers: args.tiers,
      lastIncludedAtMs: lastIncluded,
      nowMs,
      maxExtras: args.maxExtras,
      rotationEpoch: tick,
    });
    maxBatchExtras = Math.max(maxBatchExtras, batch.length);
    sumBatchExtras += batch.length;

    for (const s of batch) {
      inclusionCounts[s] = (inclusionCounts[s] ?? 0) + 1;
      lastIncluded.set(s, nowMs);
      const prev = lastIncludeTick.get(s);
      if (prev != null) gaps.push(tick - prev);
      else gaps.push(tick); // wait until first inclusion
      lastIncludeTick.set(s, tick);
    }
  }

  const neverIncluded = [...all].filter((s) => (inclusionCounts[s] ?? 0) === 0).sort();
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const pct = (p: number) => {
    if (!sortedGaps.length) return args.ticks;
    const i = Math.min(sortedGaps.length - 1, Math.floor((p / 100) * sortedGaps.length));
    return sortedGaps[i]!;
  };

  return {
    inclusionCounts,
    neverIncluded,
    maxGapTicks: sortedGaps.length ? sortedGaps[sortedGaps.length - 1]! : args.ticks,
    p95GapTicks: pct(95),
    medianGapTicks: pct(50),
    maxBatchExtras,
    meanBatchExtras: args.ticks > 0 ? sumBatchExtras / args.ticks : 0,
    ticks: args.ticks,
    eligibleCount: all.size,
  };
}
