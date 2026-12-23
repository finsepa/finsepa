/**
 * Regression of {@link evaluateOpportunityBase} against the prototype's `sample.csv.gz` (parsed as
 * data). The sample's own semantics treat a missing input as failing; here it is unknown, so rows
 * the sample marks false only because of a missing input come out "unavailable", never "on".
 */

import { evaluateOpportunityBase, type OpportunityBaseInputs } from "@/lib/finsepa-rating/opportunity-base";

export type BaseSampleRow = { k: string; d: string; base: boolean; inputs: OpportunityBaseInputs };

const REQUIRED = ["k", "d", "Base", "sessions", "fc", "rev", "pe", "med", "business", "val", "draw", "sp", "acc"] as const;

export function parseBaseSample(csv: string): BaseSampleRow[] {
  const lines = csv.trim().split("\n");
  const head = lines[0]!.split(",");
  const at = Object.fromEntries(REQUIRED.map((h) => [h, head.indexOf(h)])) as Record<(typeof REQUIRED)[number], number>;
  const missing = REQUIRED.filter((h) => at[h] < 0);
  if (missing.length) throw new Error(`sample_columns_missing:${missing.join(",")}`);
  if (csv.includes('"')) throw new Error("sample_quoted_fields_unsupported");
  return lines.slice(1).map((line) => {
    const v = line.split(",");
    const num = (h: (typeof REQUIRED)[number]) => {
      const s = v[at[h]] ?? "";
      const x = s === "" ? NaN : Number(s);
      return Number.isFinite(x) ? x : null;
    };
    const acc = v[at.acc];
    return {
      k: v[at.k]!,
      d: v[at.d]!,
      base: v[at.Base] === "True",
      inputs: {
        sessions: num("sessions"),
        fc: num("fc"),
        rev: num("rev"),
        pe: num("pe"),
        med: num("med"),
        business: num("business"),
        val: num("val"),
        draw: num("draw"),
        sp: num("sp"),
        acc: acc === "True" ? true : acc === "False" ? false : null,
      },
    };
  });
}

export type BaseSampleReport = {
  rows: number;
  positives: number;
  matches: number;
  /** Same, with the legacy price score derived from P/E and median instead of the sample's `val`. */
  matchesDerivedPriceScore: number;
  falsePositives: number;
  falseNegatives: number;
  unavailable: number;
  mismatches: string[];
};

export function verifyBaseSample(rows: readonly BaseSampleRow[]): BaseSampleReport {
  const report: BaseSampleReport = {
    rows: rows.length,
    positives: 0,
    matches: 0,
    matchesDerivedPriceScore: 0,
    falsePositives: 0,
    falseNegatives: 0,
    unavailable: 0,
    mismatches: [],
  };
  for (const r of rows) {
    if (r.base) report.positives++;
    const res = evaluateOpportunityBase(r.inputs);
    const on = res.status === "on";
    if (res.status === "unavailable") report.unavailable++;
    if (on === r.base) report.matches++;
    else {
      if (on) report.falsePositives++;
      else report.falseNegatives++;
      if (report.mismatches.length < 10) report.mismatches.push(`${r.k} ${r.d} ${res.status} failed=${res.failed.join("|")}`);
    }
    if ((evaluateOpportunityBase({ ...r.inputs, val: null }).status === "on") === r.base) report.matchesDerivedPriceScore++;
  }
  return report;
}
