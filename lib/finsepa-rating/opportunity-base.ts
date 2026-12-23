/**
 * Original monthly Opportunity filter (`Base`), as in the prototype's `core.py` (Finsepa-55-64):
 *
 *   valid  = sessions ≥ 253 & FCF margin > 0 & revenue growth ≥ 0 & P/E > 0 & own P/E median > 0
 *   checks = legacy business ≥ 70 & legacy price score ≥ 60 & drawdown ≤ -20 & P/E ≤ 0.8 × median
 *            & (S&P drawdown ≤ -12.5 or revenue and EPS acceleration)
 *
 * Reproduces all 44,056 rows (808 positives) of `sample.csv.gz`. Inputs are tri-state: a missing
 * input is unknown, never false and never substituted. `business` / `val` are the prototype's
 * legacy scores, not the archived category scores b / p.
 */

export type OpportunityBaseInputs = {
  /** Sessions of price history at the month end. */
  sessions: number | null;
  /** FCF margin (%). */
  fc: number | null;
  /** Revenue growth (%). */
  rev: number | null;
  pe: number | null;
  /** Median of the stock's own P/E history. */
  med: number | null;
  /** Legacy prototype Business score (not the archived Business category). */
  business: number | null;
  /** Legacy prototype price score (not the archived Valuation category). */
  val: number | null;
  /** Stock drawdown from its 252-session high (%). */
  draw: number | null;
  /** S&P 500 (adjusted SPY) drawdown from its 252-session high (%). */
  sp: number | null;
  /** Revenue and EPS both positive and higher than the previous report filed 40–150 days earlier. */
  acc: boolean | null;
};

export type OpportunityStatus = "on" | "off" | "unavailable";

export type OpportunityBaseCheck =
  | "sessions"
  | "fcf_margin"
  | "revenue_growth"
  | "pe_positive"
  | "median_positive"
  | "business"
  | "price_score"
  | "drawdown"
  | "pe_discount"
  | "market_or_acceleration";

export type OpportunityBaseResult = {
  status: OpportunityStatus;
  failed: OpportunityBaseCheck[];
  unknown: OpportunityBaseCheck[];
};

export const OPPORTUNITY_BASE_RULES = {
  minSessions: 253,
  minBusiness: 70,
  minPriceScore: 60,
  maxDrawdown: -20,
  maxPeToMedian: 0.8,
  maxMarketDrawdown: -12.5,
} as const;

const known = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
const cmp = (v: number | null | undefined, test: (x: number) => boolean): boolean | null => (known(v) ? test(v) : null);

/**
 * Legacy price score from P/E and the own P/E median (the closed form behind `core.py`'s `level()`):
 * matches all 37,813 sample rows with P/E > 0 and median > 0. Null otherwise (formula unknown there).
 */
export function legacyPriceScore(pe: number | null, med: number | null): number | null {
  if (!known(pe) || !known(med) || pe <= 0 || med <= 0) return null;
  const clip = (x: number) => Math.min(100, Math.max(0, x));
  return Math.floor((clip(143 - 3.5 * pe) + clip(50 + 140 * (1 - pe / med))) / 2 + 0.5);
}

export function evaluateOpportunityBase(i: OpportunityBaseInputs): OpportunityBaseResult {
  const r = OPPORTUNITY_BASE_RULES;
  const val = known(i.val) ? i.val : legacyPriceScore(i.pe, i.med);
  const marketGate: boolean | null =
    (known(i.sp) && i.sp <= r.maxMarketDrawdown) || i.acc === true
      ? true
      : known(i.sp) && i.acc === false
        ? false
        : null;
  const checks: [OpportunityBaseCheck, boolean | null][] = [
    ["sessions", cmp(i.sessions, (x) => x >= r.minSessions)],
    ["fcf_margin", cmp(i.fc, (x) => x > 0)],
    ["revenue_growth", cmp(i.rev, (x) => x >= 0)],
    ["pe_positive", cmp(i.pe, (x) => x > 0)],
    ["median_positive", cmp(i.med, (x) => x > 0)],
    ["business", cmp(i.business, (x) => x >= r.minBusiness)],
    ["price_score", cmp(val, (x) => x >= r.minPriceScore)],
    ["drawdown", cmp(i.draw, (x) => x <= r.maxDrawdown)],
    ["pe_discount", known(i.pe) && known(i.med) ? i.pe <= r.maxPeToMedian * i.med : null],
    ["market_or_acceleration", marketGate],
  ];
  const failed = checks.filter(([, v]) => v === false).map(([k]) => k);
  const unknown = checks.filter(([, v]) => v === null).map(([k]) => k);
  return { status: failed.length ? "off" : unknown.length ? "unavailable" : "on", failed, unknown };
}

/** No input known: every check unknown. */
export const UNKNOWN_BASE_INPUTS: OpportunityBaseInputs = {
  sessions: null,
  fc: null,
  rev: null,
  pe: null,
  med: null,
  business: null,
  val: null,
  draw: null,
  sp: null,
  acc: null,
};

/**
 * Inputs verifiable on a monthly row that has no archived `Base` flag (Preview, fallback and
 * supplementary months): only the stock's 252-session drawdown (column 27, the same price formula
 * as the archive's `draw`, equal on all 44,056 sample rows). Legacy business / price score, own
 * P/E median, FCF margin and acceleration are unknown; the Preview S&P series (index, not adjusted
 * SPY) is not used.
 */
export function verifiedRowBaseInputs(row: readonly unknown[]): OpportunityBaseInputs {
  const draw = row[27];
  return { ...UNKNOWN_BASE_INPUTS, draw: known(draw as number) ? (draw as number) : null };
}
