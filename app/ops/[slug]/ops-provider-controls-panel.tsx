"use client";

import { useCallback, useEffect, useState } from "react";

import { Spinner, SpinnerLabel } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

type ProviderControls = {
  yahooUpstreamEnabled: boolean;
  tiingoUpstreamEnabled: boolean;
  updatedAt: string | null;
  source: string;
};

type Props = {
  slug: string;
};

function formatWhen(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "medium",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function OpsProviderControlsPanel({ slug }: Props) {
  const [controls, setControls] = useState<ProviderControls | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<"yahoo" | "tiingo" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ops/${encodeURIComponent(slug)}/provider-controls`, {
        credentials: "same-origin",
      });
      if (!res.ok) throw new Error("Could not load provider controls.");
      const data = (await res.json()) as { controls?: ProviderControls };
      if (!data.controls) throw new Error("Invalid provider-controls response.");
      setControls(data.controls);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Load failed.");
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void load();
  }, [load]);

  async function patchControls(body: {
    yahooUpstreamEnabled?: boolean;
    tiingoUpstreamEnabled?: boolean;
  }) {
    const which = "yahooUpstreamEnabled" in body ? "yahoo" : "tiingo";
    setSaving(which);
    setError(null);
    try {
      const res = await fetch(`/api/ops/${encodeURIComponent(slug)}/provider-controls`, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errBody?.error ?? "Update failed.");
      }
      const data = (await res.json()) as { controls?: ProviderControls };
      if (!data.controls) throw new Error("Invalid provider-controls response.");
      setControls(data.controls);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed.");
    } finally {
      setSaving(null);
    }
  }

  return (
    <section className="mt-8 rounded-xl border border-stroke bg-surface p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-fg">Provider upstream kill switches</h2>
          <p className="mt-1 text-sm text-fg-muted">
            Disable Yahoo or Tiingo HTTP centrally. Does not flip{" "}
            <span className="font-mono text-[12px]">LIVE_TIP_PROVIDER</span> — set that in env for
            authorized testing. Unauthorized Yahoo fallback is not used when Tiingo is selected.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading || saving != null}
          className="rounded-lg border border-stroke bg-surface px-3 py-1.5 text-sm font-medium text-fg-muted transition hover:bg-surface-muted disabled:opacity-60"
        >
          Refresh
        </button>
      </div>

      {loading && !controls ? (
        <div className="mt-4 flex items-center gap-2 text-sm text-fg-muted">
          <Spinner className="size-4 text-[#71717A]" />
          Loading…
        </div>
      ) : null}

      {error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}

      {controls ? (
        <div className="mt-4 space-y-6">
          <dl className="grid gap-1 text-xs text-fg-muted">
            <div className="flex justify-between gap-4">
              <dt>Source</dt>
              <dd className="font-mono text-[#3F3F46]">{controls.source}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>Updated</dt>
              <dd className="font-mono text-[#3F3F46]">{formatWhen(controls.updatedAt)}</dd>
            </div>
          </dl>

          <div className="space-y-3 rounded-lg border border-stroke/80 p-3">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-medium text-fg">Yahoo</h3>
              <span
                className={cn(
                  "font-mono text-xs",
                  controls.yahooUpstreamEnabled ? "text-emerald-700" : "text-red-600",
                )}
              >
                {controls.yahooUpstreamEnabled ? "enabled" : "disabled"}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={saving != null || !controls.yahooUpstreamEnabled}
                onClick={() => void patchControls({ yahooUpstreamEnabled: false })}
                className="rounded-lg bg-red-600 px-3 py-2 text-sm font-medium text-white transition hover:bg-red-700 disabled:opacity-60"
              >
                {saving === "yahoo" && controls.yahooUpstreamEnabled ? (
                  <SpinnerLabel>Disabling…</SpinnerLabel>
                ) : (
                  "Disable Yahoo"
                )}
              </button>
              <button
                type="button"
                disabled={saving != null || controls.yahooUpstreamEnabled}
                onClick={() => void patchControls({ yahooUpstreamEnabled: true })}
                className="rounded-lg border border-stroke bg-surface px-3 py-2 text-sm font-medium text-fg transition hover:bg-surface-muted disabled:opacity-60"
              >
                {saving === "yahoo" && !controls.yahooUpstreamEnabled ? (
                  <SpinnerLabel>Enabling…</SpinnerLabel>
                ) : (
                  "Enable Yahoo"
                )}
              </button>
            </div>
          </div>

          <div className="space-y-3 rounded-lg border border-stroke/80 p-3">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-medium text-fg">Tiingo 24x5</h3>
              <span
                className={cn(
                  "font-mono text-xs",
                  controls.tiingoUpstreamEnabled ? "text-emerald-700" : "text-red-600",
                )}
              >
                {controls.tiingoUpstreamEnabled ? "enabled" : "disabled"}
              </span>
            </div>
            <p className="text-xs text-fg-muted">
              Applies to every Tiingo snapshot/bars request (batch + single). Tip cache / last-good
              may still serve stale quotes.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={saving != null || !controls.tiingoUpstreamEnabled}
                onClick={() => void patchControls({ tiingoUpstreamEnabled: false })}
                className="rounded-lg bg-red-600 px-3 py-2 text-sm font-medium text-white transition hover:bg-red-700 disabled:opacity-60"
              >
                {saving === "tiingo" && controls.tiingoUpstreamEnabled ? (
                  <SpinnerLabel>Disabling…</SpinnerLabel>
                ) : (
                  "Disable Tiingo"
                )}
              </button>
              <button
                type="button"
                disabled={saving != null || controls.tiingoUpstreamEnabled}
                onClick={() => void patchControls({ tiingoUpstreamEnabled: true })}
                className="rounded-lg border border-stroke bg-surface px-3 py-2 text-sm font-medium text-fg transition hover:bg-surface-muted disabled:opacity-60"
              >
                {saving === "tiingo" && !controls.tiingoUpstreamEnabled ? (
                  <SpinnerLabel>Enabling…</SpinnerLabel>
                ) : (
                  "Enable Tiingo"
                )}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
