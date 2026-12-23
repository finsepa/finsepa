import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { isRatingDevHarnessEnabled, parseHarnessTier } from "@/lib/finsepa-rating/dev-harness";
import { displayCompanyName, normalizeRatingTicker } from "@/lib/finsepa-rating/record";
import { loadRatingRecord } from "@/lib/finsepa-rating/store.server";

import { RatingHarnessClient } from "./rating-harness-client";

export const dynamic = "force-dynamic";

type PageProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Local QA harness for the stock Rating tab (dev + env flag + localhost only). */
export default async function RatingHarnessPage({ searchParams }: PageProps) {
  const h = await headers();
  if (!isRatingDevHarnessEnabled(h.get("host"))) notFound();
  const sp = await searchParams;
  const ticker = normalizeRatingTicker(one(sp.ticker) ?? "GOOGL");
  const tier = parseHarnessTier(one(sp.tier));
  const date = one(sp.ratingDate);
  const raw = loadRatingRecord(ticker)?.name;
  const name = raw ? displayCompanyName(raw) : ticker;
  return (
    <RatingHarnessClient
      ticker={ticker}
      name={name}
      tier={tier}
      dark={one(sp.theme) === "dark"}
      focusDate={date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null}
    />
  );
}
