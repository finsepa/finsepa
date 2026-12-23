/**
 * Month-end rollover progress. An empty plan is not completion: listings waiting out a gap
 * backoff are still owed. Completion is the last successful generation once nothing owed is left;
 * listings that were already failing before the month end (prior gaps) are reported separately.
 */
export type RolloverProgress = {
  completedAt: Date | null;
  completedIncludingPriorGapsAt: Date | null;
  pendingNew: string[];
  pendingPriorGaps: string[];
};

export function rolloverProgress(args: {
  owed: Iterable<string>;
  priorGaps: ReadonlySet<string>;
  generatedAt: ReadonlyMap<string, Date>;
}): RolloverProgress {
  const pendingNew: string[] = [];
  const pendingPriorGaps: string[] = [];
  let lastNew: Date | null = null;
  let lastAll: Date | null = null;
  for (const t of args.owed) {
    const at = args.generatedAt.get(t);
    const prior = args.priorGaps.has(t);
    if (!at) {
      (prior ? pendingPriorGaps : pendingNew).push(t);
      continue;
    }
    if (!prior && (!lastNew || at > lastNew)) lastNew = at;
    if (!lastAll || at > lastAll) lastAll = at;
  }
  return {
    completedAt: pendingNew.length ? null : lastNew,
    completedIncludingPriorGapsAt: pendingNew.length || pendingPriorGaps.length ? null : lastAll,
    pendingNew,
    pendingPriorGaps,
  };
}
