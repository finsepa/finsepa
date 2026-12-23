/** Pure helpers for the daily close refresh (provider bars → overlay). */

import type { RatingCurrentOverlay } from "@/lib/finsepa-rating/record";
import { isUsEquitySession, latestCompletedSession, sessionsBetween } from "@/lib/finsepa-rating/sessions";

export { newYorkClock } from "@/lib/finsepa-rating/sessions";

export type RefreshBar = { date: string; close: number };

/** Largest plausible one-session move vs. the previous close before we suspect an adjustment mismatch. */
export const RATING_REFRESH_MAX_JUMP = 0.35;

/**
 * Max drift between the provider's adjusted close and the archived close on the archive's last
 * session. Larger means the provider's adjustment basis changed (split, special dividend) after
 * the archive was cut, so appending its closes would mix bases.
 */
export const RATING_REFRESH_MAX_BASIS_DRIFT = 0.03;

/** A verified jump exemption applies only when the provider close is this close to the verified one. */
export const VERIFIED_JUMP_TOLERANCE = 0.005;

export type RefreshJumpExemption = {
  date: string;
  close: number;
  prevClose: number;
  /** Evidence collected when verifying (no provider payloads). */
  evidence: { splitsInWindow: number; volumeRatio: number; bulkClose: number | null; perTickerClose: number };
  verifiedAt: string;
};

/**
 * A large one-session move is corroborated (not an adjustment artefact) when: no split is
 * reported in the window, the per-ticker and bulk endpoints agree on the close, the session traded
 * at least {@link JUMP_MIN_VOLUME_RATIO}× its recent median volume, and the move is not a
 * collapse to a tick floor (> 80% drop), which is how unreported reverse splits and bad prints look.
 */
export const JUMP_MIN_VOLUME_RATIO = 3;

export function corroborateJump(e: RefreshJumpExemption["evidence"] & { close: number; prevClose: number }): string | null {
  if (e.splitsInWindow > 0) return "split_in_window";
  if (e.bulkClose == null) return "no_bulk_close";
  if (Math.abs(e.bulkClose / e.perTickerClose - 1) > VERIFIED_JUMP_TOLERANCE) return "sources_disagree";
  if (!(e.volumeRatio >= JUMP_MIN_VOLUME_RATIO)) return "volume_not_confirming";
  if (e.close / e.prevClose < 0.2) return "collapse_unverifiable";
  return null;
}

export type AcceptResult = {
  accepted: RefreshBar[];
  /** First reason the response stopped being usable, or null. */
  rejected: string | null;
  /** Non-fatal observations (dropped bars, provider behind). */
  notes: string[];
  /** Latest completed session the refresh aims for. */
  target: string;
};

/**
 * Validates provider bars for the sessions after the archive, through the latest completed
 * session (`through`, default from the NY calendar + publication delay):
 * - identical duplicates collapse; conflicting duplicates reject the whole response;
 * - the archive's last session must be present and within {@link RATING_REFRESH_MAX_BASIS_DRIFT}
 *   of the archived close (split / adjustment-basis check);
 * - weekend/holiday bars and bars after the target (partial or unpublished sessions) are dropped;
 * - sessions are accepted in calendar order and stop at the first missing session that has later
 *   bars (gap), a non-positive close, or a jump above {@link RATING_REFRESH_MAX_JUMP}.
 */
export function acceptRefreshBars(args: {
  archiveLastDate: string;
  archiveLastClose: number;
  bars: readonly RefreshBar[];
  now: Date;
  through?: string;
  /**
   * Session → close of a corroborated large move for this ticker (see refresh-exemptions). The
   * jump check is waived only for that session and only when the provider close matches.
   */
  verifiedJumps?: ReadonlyMap<string, number>;
}): AcceptResult {
  const target = args.through ?? latestCompletedSession(args.now);
  const notes: string[] = [];
  const done = (accepted: RefreshBar[], rejected: string | null): AcceptResult => ({ accepted, rejected, notes, target });

  const byDate = new Map<string, number>();
  for (const bar of args.bars) {
    const seen = byDate.get(bar.date);
    if (seen === undefined) byDate.set(bar.date, bar.close);
    else if (seen === bar.close) notes.push(`duplicate_collapsed_${bar.date}`);
    else return done([], `duplicate_conflict_${bar.date}`);
  }

  const overlap = byDate.get(args.archiveLastDate);
  if (overlap === undefined) return done([], "no_overlap");
  if (!(overlap > 0) || Math.abs(overlap / args.archiveLastClose - 1) > RATING_REFRESH_MAX_BASIS_DRIFT) {
    return done([], "basis_mismatch");
  }

  let lastBarDate = args.archiveLastDate;
  for (const date of byDate.keys()) {
    if (date <= args.archiveLastDate) continue;
    if (!isUsEquitySession(date)) notes.push(`non_session_${date}`);
    else if (date > target) notes.push(`not_final_${date}`);
    else if (date > lastBarDate) lastBarDate = date;
  }

  const accepted: RefreshBar[] = [];
  let prev = args.archiveLastClose;
  for (const date of sessionsBetween(args.archiveLastDate, target)) {
    const close = byDate.get(date);
    if (close === undefined) {
      if (date < lastBarDate) return done(accepted, `gap_${date}`);
      notes.push(`provider_behind_${date}`);
      break;
    }
    if (!(close > 0) || !Number.isFinite(close)) return done(accepted, `bad_close_${date}`);
    if (Math.abs(close / prev - 1) > RATING_REFRESH_MAX_JUMP) {
      const verified = args.verifiedJumps?.get(date);
      if (verified === undefined || Math.abs(close / verified - 1) > VERIFIED_JUMP_TOLERANCE) return done(accepted, `jump_${date}`);
      notes.push(`verified_jump_${date}`);
    }
    accepted.push({ date, close });
    prev = close;
  }
  return done(accepted, null);
}

export type OverlayPlan = { action: "write" | "keep"; bars: RefreshBar[]; note: string | null };

/**
 * Decides how a refresh response may change an existing overlay. An empty or partial upstream
 * response never shrinks the overlay or leaves gaps: sessions already stored are kept and only
 * sessions after the stored last date are appended. A response covering every stored session
 * replaces it (provider re-adjustments flow through).
 */
export function planOverlayUpdate(
  existing: { dates: readonly string[]; closes: readonly number[] } | null | undefined,
  accepted: readonly RefreshBar[],
): OverlayPlan {
  const stored: RefreshBar[] = (existing?.dates ?? []).map((date, i) => ({ date, close: existing!.closes[i]! }));
  if (!stored.length) {
    return accepted.length ? { action: "write", bars: [...accepted], note: null } : { action: "keep", bars: [], note: "no_new_sessions" };
  }
  if (!accepted.length) return { action: "keep", bars: stored, note: "upstream_empty_kept_existing" };

  const storedLast = stored.at(-1)!.date;
  const byDate = new Map(accepted.map((b) => [b.date, b]));
  const coversAll = stored.every((b) => byDate.has(b.date));
  let bars: RefreshBar[];
  let note: string | null = null;
  if (coversAll) {
    bars = [...accepted];
  } else {
    bars = [...stored, ...accepted.filter((b) => b.date > storedLast)];
    note = accepted.at(-1)!.date < storedLast ? "upstream_partial_kept_existing" : "upstream_gap_kept_existing";
  }
  const same = bars.length === stored.length && bars.every((b, i) => b.date === stored[i]!.date && b.close === stored[i]!.close);
  return same ? { action: "keep", bars: stored, note } : { action: "write", bars, note };
}

export function overlayFromBars(ticker: string, bars: readonly RefreshBar[], now: Date): RatingCurrentOverlay {
  return {
    version: 1,
    ticker,
    source: "eodhd_eod",
    refreshedAt: now.toISOString(),
    dates: bars.map((b) => b.date),
    closes: bars.map((b) => b.close),
  };
}
