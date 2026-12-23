"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

type PreferencesResponse = {
  earningsResultsEnabled?: boolean;
  superinvestorActivityEnabled?: boolean;
  slidesEnabled?: boolean;
  reportsEnabled?: boolean;
  marketHighLowEnabled?: boolean;
  priceAlertsEnabled?: boolean;
  ratingBuySignalsEnabled?: boolean;
  ratingChangesEnabled?: boolean;
  ratingOpportunitiesEnabled?: boolean;
  ratingFundamentalsEnabled?: boolean;
  error?: string;
};

export function useNotificationPreferences(options?: { enabled?: boolean }) {
  const enabled = options?.enabled ?? true;
  const [earningsResultsEnabled, setEarningsResultsEnabled] = useState(true);
  const [superinvestorActivityEnabled, setSuperinvestorActivityEnabled] = useState(true);
  const [slidesEnabled, setSlidesEnabled] = useState(true);
  const [reportsEnabled, setReportsEnabled] = useState(true);
  const [marketHighLowEnabled, setMarketHighLowEnabled] = useState(true);
  const [priceAlertsEnabled, setPriceAlertsEnabled] = useState(true);
  const [ratingBuySignalsEnabled, setRatingBuySignalsEnabled] = useState(true);
  const [ratingChangesEnabled, setRatingChangesEnabled] = useState(true);
  const [ratingOpportunitiesEnabled, setRatingOpportunitiesEnabled] = useState(true);
  const [ratingFundamentalsEnabled, setRatingFundamentalsEnabled] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    try {
      const res = await fetch("/api/notifications/preferences", { credentials: "include" });
      const json = (await res.json()) as PreferencesResponse;
      if (res.ok) {
        if (typeof json.earningsResultsEnabled === "boolean") {
          setEarningsResultsEnabled(json.earningsResultsEnabled);
        }
        if (typeof json.superinvestorActivityEnabled === "boolean") {
          setSuperinvestorActivityEnabled(json.superinvestorActivityEnabled);
        }
        if (typeof json.slidesEnabled === "boolean") {
          setSlidesEnabled(json.slidesEnabled);
        }
        if (typeof json.reportsEnabled === "boolean") {
          setReportsEnabled(json.reportsEnabled);
        }
        if (typeof json.marketHighLowEnabled === "boolean") {
          setMarketHighLowEnabled(json.marketHighLowEnabled);
        }
        if (typeof json.priceAlertsEnabled === "boolean") {
          setPriceAlertsEnabled(json.priceAlertsEnabled);
        }
        if (typeof json.ratingBuySignalsEnabled === "boolean") {
          setRatingBuySignalsEnabled(json.ratingBuySignalsEnabled);
        }
        if (typeof json.ratingChangesEnabled === "boolean") {
          setRatingChangesEnabled(json.ratingChangesEnabled);
        }
        if (typeof json.ratingOpportunitiesEnabled === "boolean") {
          setRatingOpportunitiesEnabled(json.ratingOpportunitiesEnabled);
        }
        if (typeof json.ratingFundamentalsEnabled === "boolean") {
          setRatingFundamentalsEnabled(json.ratingFundamentalsEnabled);
        }
      }
    } catch {
      /* keep default */
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  const patchPreference = useCallback(
    async (
      body: Record<string, boolean>,
      applyOptimistic: () => void,
      revert: () => void,
      successOn: string,
      successOff: string,
      next: boolean,
    ) => {
      applyOptimistic();
      setSaving(true);
      try {
        const res = await fetch("/api/notifications/preferences", {
          method: "PATCH",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          revert();
          toast.error("Could not update notification preference. Try again.");
          return;
        }
        toast.success(next ? successOn : successOff);
      } catch {
        revert();
        toast.error("Could not update notification preference. Try again.");
      } finally {
        setSaving(false);
      }
    },
    [],
  );

  const setEarningsResults = useCallback(
    async (next: boolean) => {
      const prev = earningsResultsEnabled;
      await patchPreference(
        { earningsResultsEnabled: next },
        () => setEarningsResultsEnabled(next),
        () => setEarningsResultsEnabled(prev),
        "Earning results alerts turned on.",
        "Earning results alerts turned off.",
        next,
      );
    },
    [earningsResultsEnabled, patchPreference],
  );

  const setSuperinvestorActivity = useCallback(
    async (next: boolean) => {
      const prev = superinvestorActivityEnabled;
      await patchPreference(
        { superinvestorActivityEnabled: next },
        () => setSuperinvestorActivityEnabled(next),
        () => setSuperinvestorActivityEnabled(prev),
        "Superinvestor activity alerts turned on.",
        "Superinvestor activity alerts turned off.",
        next,
      );
    },
    [superinvestorActivityEnabled, patchPreference],
  );

  const setSlides = useCallback(
    async (next: boolean) => {
      const prev = slidesEnabled;
      await patchPreference(
        { slidesEnabled: next },
        () => setSlidesEnabled(next),
        () => setSlidesEnabled(prev),
        "Slides alerts turned on.",
        "Slides alerts turned off.",
        next,
      );
    },
    [slidesEnabled, patchPreference],
  );

  const setReports = useCallback(
    async (next: boolean) => {
      const prev = reportsEnabled;
      await patchPreference(
        { reportsEnabled: next },
        () => setReportsEnabled(next),
        () => setReportsEnabled(prev),
        "Reports alerts turned on.",
        "Reports alerts turned off.",
        next,
      );
    },
    [reportsEnabled, patchPreference],
  );

  const setMarketHighLow = useCallback(
    async (next: boolean) => {
      const prev = marketHighLowEnabled;
      await patchPreference(
        { marketHighLowEnabled: next },
        () => setMarketHighLowEnabled(next),
        () => setMarketHighLowEnabled(prev),
        "High-Low price alerts turned on.",
        "High-Low price alerts turned off.",
        next,
      );
    },
    [marketHighLowEnabled, patchPreference],
  );

  const setPriceAlerts = useCallback(
    async (next: boolean) => {
      const prev = priceAlertsEnabled;
      await patchPreference(
        { priceAlertsEnabled: next },
        () => setPriceAlertsEnabled(next),
        () => setPriceAlertsEnabled(prev),
        "Price alerts turned on.",
        "Price alerts turned off.",
        next,
      );
    },
    [priceAlertsEnabled, patchPreference],
  );

  const setRatingBuySignals = useCallback(
    async (next: boolean) => {
      const prev = ratingBuySignalsEnabled;
      await patchPreference(
        { ratingBuySignalsEnabled: next },
        () => setRatingBuySignalsEnabled(next),
        () => setRatingBuySignalsEnabled(prev),
        "Buy & Strong Buy alerts turned on.",
        "Buy & Strong Buy alerts turned off.",
        next,
      );
    },
    [ratingBuySignalsEnabled, patchPreference],
  );

  const setRatingChanges = useCallback(
    async (next: boolean) => {
      const prev = ratingChangesEnabled;
      await patchPreference(
        { ratingChangesEnabled: next },
        () => setRatingChangesEnabled(next),
        () => setRatingChangesEnabled(prev),
        "Rating change alerts turned on.",
        "Rating change alerts turned off.",
        next,
      );
    },
    [ratingChangesEnabled, patchPreference],
  );

  const setRatingOpportunities = useCallback(
    async (next: boolean) => {
      const prev = ratingOpportunitiesEnabled;
      await patchPreference(
        { ratingOpportunitiesEnabled: next },
        () => setRatingOpportunitiesEnabled(next),
        () => setRatingOpportunitiesEnabled(prev),
        "Opportunity alerts turned on.",
        "Opportunity alerts turned off.",
        next,
      );
    },
    [ratingOpportunitiesEnabled, patchPreference],
  );

  const setRatingFundamentals = useCallback(
    async (next: boolean) => {
      const prev = ratingFundamentalsEnabled;
      await patchPreference(
        { ratingFundamentalsEnabled: next },
        () => setRatingFundamentalsEnabled(next),
        () => setRatingFundamentalsEnabled(prev),
        "Weaker fundamentals alerts turned on.",
        "Weaker fundamentals alerts turned off.",
        next,
      );
    },
    [ratingFundamentalsEnabled, patchPreference],
  );

  useEffect(() => {
    if (!enabled) return;
    void refresh();
  }, [enabled, refresh]);

  return {
    earningsResultsEnabled,
    superinvestorActivityEnabled,
    slidesEnabled,
    reportsEnabled,
    marketHighLowEnabled,
    priceAlertsEnabled,
    ratingBuySignalsEnabled,
    ratingChangesEnabled,
    ratingOpportunitiesEnabled,
    ratingFundamentalsEnabled,
    loading,
    saving,
    refresh,
    setEarningsResults,
    setSuperinvestorActivity,
    setSlides,
    setReports,
    setMarketHighLow,
    setPriceAlerts,
    setRatingBuySignals,
    setRatingChanges,
    setRatingOpportunities,
    setRatingFundamentals,
  };
}
