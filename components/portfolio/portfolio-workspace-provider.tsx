"use client";

import type { Dispatch, ReactNode, SetStateAction } from "react";
import {
  startTransition,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";

import { usePlanAccessOptional } from "@/components/account/plan-access-provider";
import { FreePortfolioPickModal } from "@/components/account/free-plan-modals";
import { countBrokeragePortfolios, countManualPortfoliosForFreeQuota, isManualPortfolioForFreeQuota } from "@/lib/account/free-plan-quota";
import {
  FREE_HOLDINGS_LIMIT_CODE,
  freeHoldingsLimitMessage,
} from "@/lib/account/free-plan-asset-limits";
import { PATH_ACCOUNT_PLANS } from "@/lib/auth/routes";
import { toastProUpgrade } from "@/lib/account/toast-pro-upgrade";
import { buildDemoPortfolioSeed, demoLedgerNeedsReseed, ensureDemoDividendTransactions } from "@/lib/portfolio/demo-portfolio-seed";
import { defaultDemoPortfolioGoal } from "@/lib/portfolio/demo-portfolio-goal";
import { AddCashModal } from "@/components/layout/add-cash-modal";
import { DeletePortfolioConfirmModal } from "@/components/portfolio/delete-portfolio-confirm-modal";
import { ClearableInput } from "@/components/layout/clearable-input";

/** Lazy: keeps xlsx + company picker out of the shared protected-shell client graph. */
const ImportTransactionsModal = dynamic(
  () =>
    import("@/components/portfolio/import-transactions-modal").then((m) => m.ImportTransactionsModal),
  { ssr: false },
);
const NewTransactionModal = dynamic(
  () => import("@/components/layout/new-transaction-modal").then((m) => m.NewTransactionModal),
  { ssr: false },
);
const EditTransactionModal = dynamic(
  () => import("@/components/layout/edit-transaction-modal").then((m) => m.EditTransactionModal),
  { ssr: false },
);
import {
  CombinedPortfolioSourceHint,
  CombinedPortfolioSourcesPicker,
} from "@/components/portfolio/combined-portfolio-sources-picker";
import { ConnectBrokerageFlow } from "@/components/portfolio/connect-brokerage-flow";
import { useSnapTradeConnectPortal } from "@/components/portfolio/use-snaptrade-connect-portal";
import { PortfolioSnaptradeSyncModal } from "@/components/portfolio/portfolio-snaptrade-sync-modal";
import { CreateCombinedPortfolioModal } from "@/components/portfolio/create-combined-portfolio-modal";
import { PortfolioWorkspaceContext } from "@/components/portfolio/portfolio-workspace-context";
import { AppModalOverlay } from "@/components/ui/app-modal-overlay";
import {
  AppModalFooter,
  AppModalShell,
  appModalCancelButtonClass,
  appModalPrimaryButtonClass,
} from "@/components/ui/app-modal-shell";
import {
  DEFAULT_PORTFOLIO_SNAPTRADE_SYNC_SETTINGS,
} from "@/lib/snaptrade/sync-settings";
import { mergeSnaptradeSyncSafe } from "@/lib/snaptrade/snaptrade-sync-merge";
import {
  isSnaptradeBrokerRow,
  normalizeTransactionsProvenance,
} from "@/lib/snaptrade/snaptrade-provenance";
import { defaultSnaptradeUpdateFromYmd } from "@/lib/snaptrade/sync-update-from";
import {
  DEFAULT_PORTFOLIO_APPEARANCE,
  PortfolioAppearancePicker,
  PortfolioAppearancePreview,
  type PortfolioAppearanceValue,
} from "@/components/portfolio/portfolio-appearance-picker";
import {
  appearancePersistFields,
  appearanceValueFromPortfolio,
} from "@/lib/portfolio/portfolio-appearance";
import { PortfolioPrivacySelect, PortfolioPrivacyFieldLabel } from "@/components/portfolio/portfolio-privacy-select";
import { PortfolioSnaptradeConnectionInfo } from "@/components/portfolio/portfolio-snaptrade-connection-info";
import type { CompanyPick } from "@/components/charting/company-picker";
import {
  newPortfolioId,
  newTransactionRowId,
  portfolioIsCombined,
  portfolioIsDemo,
  portfolioIsBrokerageOrigin,
  portfolioIsLiveBrokerage,
  portfolioIsOfflineBrokerage,
  clearedPortfolioGoal,
  stampPortfolioGoal,
  type ConnectBrokerageCompletePayload,
  type PersistedPortfolioGoalEntry,
  type PortfolioEntry,
  type PortfolioGoal,
  type PortfolioHolding,
  type PortfolioPrivacy,
  type PortfolioSnaptradeLink,
  type PortfolioTransaction,
} from "@/components/portfolio/portfolio-types";
import { mergeHoldingsBySymbol, mergeTransactionsSorted } from "@/lib/portfolio/merge-combined-portfolio";
import {
  stampNewTransaction,
  validatePortfolioLedgerMutation,
} from "@/lib/portfolio/ledger/portfolio-ledger-validate";
import { migratePortfolioTransactionSequences } from "@/lib/portfolio/ledger/portfolio-ledger-migrate";
import { tagLegacyAnomalySells } from "@/lib/portfolio/ledger/portfolio-ledger-engine";
import { prepareWorkspaceLedgerForPersist } from "@/lib/portfolio/ledger/portfolio-ledger-prepare";
import {
  coalesceSelectedPortfolioId,
  loadLastSelectedPortfolioId,
  loadPersistedPortfolioStateForUser,
  loadPortfolioWorkspaceSyncMeta,
  mergeGoalMaps,
  mergePersistedPortfolioAppearances,
  mergePersistedPortfolioGoals,
  parsePersistedPortfolioUnknown,
  persistedGoalsNeedCloudSync,
  portfolioStateHasLedgerData,
  saveLastSelectedPortfolioId,
  savePersistedPortfolioStateForUser,
  savePortfolioWorkspaceSyncMeta,
  type PersistedPortfolioState,
} from "@/lib/portfolio/portfolio-storage";
import { computePublicPortfolioListingMetrics, withListingOwner } from "@/lib/portfolio/public-listing-metrics";
import { buildPublicListingSnapshot } from "@/lib/portfolio/public-listing-snapshot";
import {
  fetchPortfolioWorkspaceCoalesced,
  invalidatePortfolioWorkspaceClientCache,
} from "@/lib/portfolio/client-request-coalesce";
import { dispatchPublicListingsChanged, putPublicPortfolioListingRequest } from "@/lib/portfolio/sync-public-listing-client";
import { applyLivePricesToHoldings } from "@/lib/portfolio/apply-live-prices-to-holdings";
import {
  holdingsSliceForPortfolioLiveQuotes,
  portfolioPathnameAllowsStockSplitsHeal,
  portfolioPathnameUsesEagerLiveQuotes,
} from "@/lib/portfolio/portfolio-live-quotes-paths";
import { portfolioLedgerFingerprint, portfolioWorkspacePersistFingerprint } from "@/lib/portfolio/portfolio-ledger-fingerprint";
import {
  isStockSplitsHealFingerprintChecked,
  markStockSplitsHealFingerprintChecked,
} from "@/lib/portfolio/stock-splits-heal-fingerprint";
import {
  portfolioQuoteSessionIsFresh,
  portfolioSliceHasSessionMarks,
  PORTFOLIO_QUOTE_SESSION_TTL_MS,
  mergePortfolioQuoteSessionPrices,
  readPortfolioQuoteSession,
  writePortfolioQuoteSession,
} from "@/lib/portfolio/portfolio-quote-session";
import {
  refreshHoldingsByPortfolioIdMarketPrices,
  refreshHoldingMarketPrices,
  replayTradeTransactionsToHoldings,
} from "@/lib/portfolio/rebuild-holdings-from-trades";
import { cryptoRouteBase } from "@/lib/crypto/crypto-symbol-base";
import { findCryptoLiveQuote } from "@/lib/market/crypto-live-quotes-shared";
import { useCryptoLiveQuotes } from "@/lib/market/use-crypto-live-quotes";
import { findEquityLiveQuote } from "@/lib/market/equity-live-quotes-shared";
import { useEquityLiveQuotes } from "@/lib/market/use-equity-live-quotes";
import { portfolioEquityTipOverlayEnabled } from "@/lib/portfolio/portfolio-mark-policy";
import {
  equityRegularLiveMark,
  mergePortfolioMarks,
  portfolioExpectedEquitySessionYmd,
  portfolioMarkPrices,
  portfolioPendingMarksForSession,
  type PortfolioMark,
} from "@/lib/portfolio/portfolio-live-marks";
import { subscribePortfolioLiveMarks } from "@/lib/portfolio/client-symbol-quotes";
import { isPortfolioCryptoSymbol } from "@/lib/portfolio/portfolio-crypto-symbol";

/** Default portfolio; created when the user deletes the last one. */
const DEFAULT_PORTFOLIO_NAME = "My Portfolio";
/** Post-close gap retry: ~5 min, bounded to ~2 h per session (EOD normally lands within ~1 h). */
const PENDING_MARK_RECOVERY_INTERVAL_MS = 5 * 60_000;
const PENDING_MARK_RECOVERY_MAX_ATTEMPTS = 24;

type WorkspacePutResult =
  | { ok: true; updatedAt: string | null }
  | {
      ok: false;
      conflict?: false;
      warning?: string;
    }
  | {
      ok: false;
      conflict: true;
      state: PersistedPortfolioState;
      updatedAt: string | null;
    };

async function persistWorkspaceStateToCloud(
  state: PersistedPortfolioState,
  baseUpdatedAt: string | null,
): Promise<WorkspacePutResult> {
  const { state: prepared } = prepareWorkspaceLedgerForPersist(state);
  const putRes = await fetch("/api/portfolio/workspace", {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      state: prepared,
      ...(baseUpdatedAt != null ? { baseUpdatedAt } : {}),
    }),
  });
  const putBody = (await putRes.json().catch(() => null)) as {
    ok?: boolean;
    warning?: string;
    updatedAt?: string | null;
    state?: unknown;
    code?: string;
  } | null;

  if (putRes.status === 409 && putBody?.code === "WORKSPACE_CONFLICT") {
    const conflictState =
      putBody.state != null ? parsePersistedPortfolioUnknown(putBody.state) : null;
    if (conflictState) {
      return {
        ok: false,
        conflict: true,
        state: conflictState,
        updatedAt:
          typeof putBody.updatedAt === "string" ? putBody.updatedAt : null,
      };
    }
  }

  if (putRes.ok && putBody?.ok !== false && putBody?.warning !== "db_unavailable") {
    invalidatePortfolioWorkspaceClientCache();
    return {
      ok: true,
      updatedAt: typeof putBody?.updatedAt === "string" ? putBody.updatedAt : null,
    };
  }

  return { ok: false, warning: putBody?.warning };
}

function ensureAtLeastOnePortfolio(portfolios: PortfolioEntry[]): PortfolioEntry[] {
  if (portfolios.length > 0) return portfolios;
  return [{ id: newPortfolioId(), name: DEFAULT_PORTFOLIO_NAME, privacy: "private" }];
}

function ModalField({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex w-full flex-col gap-2">
      {typeof label === "string" ? (
        <span className="text-sm font-medium leading-5 text-fg">{label}</span>
      ) : (
        label
      )}
      {children}
    </div>
  );
}

function EditPortfolioModal({
  initialName,
  initialPrivacy,
  initialAppearance,
  isCombined = false,
  isDemo = false,
  showAppearance = false,
  allPortfolios,
  initialCombinedFromIds,
  snaptradeLink,
  privacyDisabled = false,
  privacyDisabledValues,
  onClose,
  onSave,
  onRequestDelete,
}: {
  initialName: string;
  initialPrivacy: PortfolioPrivacy;
  initialAppearance: PortfolioAppearanceValue;
  isCombined?: boolean;
  isDemo?: boolean;
  /** Manual books get color/icon; brokerage / combined keep provider / Finsepa marks. */
  showAppearance?: boolean;
  allPortfolios: PortfolioEntry[];
  initialCombinedFromIds?: string[];
  snaptradeLink?: PortfolioSnaptradeLink | null;
  /** Empty portfolios cannot change privacy until they have transactions. */
  privacyDisabled?: boolean;
  /** e.g. Free plan cannot select Public. */
  privacyDisabledValues?: readonly PortfolioPrivacy[];
  onClose: () => void;
  onSave: (
    name: string,
    privacy: PortfolioPrivacy,
    appearance: PortfolioAppearanceValue,
    combinedSourceIds?: string[],
  ) => void;
  /** Opens delete confirmation; does not delete immediately. */
  onRequestDelete: () => void;
}) {
  const titleId = useId();
  const [name, setName] = useState(initialName);
  const [privacy, setPrivacy] = useState<PortfolioPrivacy>(isDemo ? "private" : initialPrivacy);
  const [appearance, setAppearance] = useState<PortfolioAppearanceValue>(initialAppearance);

  const standardPortfolios = useMemo(
    () => allPortfolios.filter((p) => p.kind !== "combined"),
    [allPortfolios],
  );

  const [picked, setPicked] = useState<Record<string, boolean>>(() => {
    if (!isCombined || !initialCombinedFromIds) return {};
    const allowed = new Set(standardPortfolios.map((p) => p.id));
    const o: Record<string, boolean> = {};
    for (const id of initialCombinedFromIds) {
      if (allowed.has(id)) o[id] = true;
    }
    return o;
  });

  const selectedSourceIds = useMemo(
    () => standardPortfolios.filter((p) => picked[p.id]).map((p) => p.id),
    [standardPortfolios, picked],
  );

  const toggleSource = useCallback((id: string) => {
    setPicked((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  useEffect(() => {
    setName(initialName);
  }, [initialName]);

  useEffect(() => {
    setPrivacy(isDemo ? "private" : initialPrivacy);
  }, [initialPrivacy, isDemo]);

  const saveEnabled =
    name.trim().length > 0 && !(isCombined && selectedSourceIds.length < 2);

  const plan = usePlanAccessOptional();
  const router = useRouter();
  const appearanceLocked = plan?.isFree === true;
  const onAppearanceLocked = useCallback(() => {
    toastProUpgrade({
      title: "Custom icons are on Pro",
      description: "Upgrade to change portfolio color and icon.",
      onUpgrade: () => router.push(PATH_ACCOUNT_PLANS),
    });
  }, [router]);

  return (
    <AppModalOverlay open onClose={onClose} zIndex={110}>
      <AppModalShell
        titleId={titleId}
        title={isCombined ? "Edit combined portfolio" : "Edit portfolio"}
        onClose={onClose}
        bodyClassName="flex flex-col gap-4 px-5 pb-5 pt-5"
        footer={
          <AppModalFooter>
            <button
              type="button"
              onClick={onRequestDelete}
              className="inline-flex min-h-9 shrink-0 items-center justify-center rounded-full px-4 py-2 text-sm font-medium text-down transition-colors hover:bg-down-soft hover:text-down"
            >
              Delete
            </button>
            <button
              type="button"
              disabled={!saveEnabled}
              onClick={() =>
                isCombined
                  ? onSave(name.trim(), privacy, appearance, selectedSourceIds)
                  : onSave(name.trim(), privacy, appearance)
              }
              className={appModalPrimaryButtonClass(saveEnabled)}
            >
              Save
            </button>
          </AppModalFooter>
        }
      >
        {showAppearance ? (
          <>
            <PortfolioAppearancePreview
              name={name}
              onNameChange={setName}
              accentColor={appearance.accentColor}
              iconId={appearance.iconId}
            />
            <PortfolioAppearancePicker
              value={appearance}
              onChange={setAppearance}
              locked={appearanceLocked}
              onLockedClick={onAppearanceLocked}
            />
          </>
        ) : (
          <ModalField label="Name">
            <ClearableInput
              type="text"
              value={name}
              onChange={setName}
              placeholder="Portfolio name"
              clearLabel="Clear name"
            />
          </ModalField>
        )}
        {isCombined ? (
          <ModalField label="Portfolios to include">
            <CombinedPortfolioSourceHint />
            <CombinedPortfolioSourcesPicker
              standardPortfolios={standardPortfolios}
              picked={picked}
              onToggle={toggleSource}
            />
          </ModalField>
        ) : null}
        {!isDemo ? (
          <ModalField label={<PortfolioPrivacyFieldLabel />}>
            <PortfolioPrivacySelect
              value={privacy}
              onChange={setPrivacy}
              disabled={privacyDisabled}
              disabledValues={privacyDisabledValues}
            />
          </ModalField>
        ) : null}
        {snaptradeLink ? <PortfolioSnaptradeConnectionInfo snaptrade={snaptradeLink} /> : null}
      </AppModalShell>
    </AppModalOverlay>
  );
}

function CreatePortfolioModal({
  onClose,
  onAdd,
  privacyDisabledValues,
}: {
  onClose: () => void;
  onAdd: (name: string, appearance: PortfolioAppearanceValue, privacy: PortfolioPrivacy) => void;
  privacyDisabledValues?: readonly PortfolioPrivacy[];
}) {
  const titleId = useId();
  const router = useRouter();
  const plan = usePlanAccessOptional();
  const [name, setName] = useState("");
  const [privacy, setPrivacy] = useState<PortfolioPrivacy>("private");
  const [appearance, setAppearance] = useState<PortfolioAppearanceValue>(DEFAULT_PORTFOLIO_APPEARANCE);
  const appearanceLocked = plan?.isFree === true;

  const closeAll = useCallback(() => {
    setName("");
    setPrivacy("private");
    setAppearance(DEFAULT_PORTFOLIO_APPEARANCE);
    onClose();
  }, [onClose]);

  const onAppearanceLocked = useCallback(() => {
    toastProUpgrade({
      title: "Custom icons are on Pro",
      description: "Upgrade to change portfolio color and icon.",
      onUpgrade: () => router.push(PATH_ACCOUNT_PLANS),
    });
  }, [router]);

  const canSubmit = name.trim().length > 0;

  return (
    <AppModalOverlay open onClose={closeAll} zIndex={110}>
      <AppModalShell
        titleId={titleId}
        title="Create New Portfolio"
        onClose={closeAll}
        bodyClassName="flex flex-col gap-4 px-5 pb-5 pt-5"
        footer={
          <AppModalFooter>
            <button type="button" onClick={closeAll} className={appModalCancelButtonClass}>
              Cancel
            </button>
            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => onAdd(name, appearance, privacy)}
              className={appModalPrimaryButtonClass(canSubmit)}
            >
              Add
            </button>
          </AppModalFooter>
        }
      >
        <PortfolioAppearancePreview
          name={name}
          onNameChange={setName}
          accentColor={appearance.accentColor}
          iconId={appearance.iconId}
        />
        <PortfolioAppearancePicker
          value={appearance}
          onChange={setAppearance}
          locked={appearanceLocked}
          onLockedClick={onAppearanceLocked}
        />
        <ModalField label={<PortfolioPrivacyFieldLabel />}>
          <PortfolioPrivacySelect
            value={privacy}
            onChange={setPrivacy}
            disabledValues={privacyDisabledValues}
          />
        </ModalField>
      </AppModalShell>
    </AppModalOverlay>
  );
}

export function PortfolioWorkspaceProvider({
  children,
  userId,
  listingOwnerDisplayName,
  listingOwnerAvatarUrl,
}: {
  children: ReactNode;
  userId: string;
  /** Shown on `/portfolios` community cards (from account profile). */
  listingOwnerDisplayName: string;
  listingOwnerAvatarUrl: string | null;
}) {
  const ownerForListing = useMemo(
    () => ({ displayName: listingOwnerDisplayName, avatarUrl: listingOwnerAvatarUrl }),
    [listingOwnerDisplayName, listingOwnerAvatarUrl],
  );

  const metricsForPublicListing = useCallback(
    (holdings: PortfolioHolding[], txs: PortfolioTransaction[]) => {
      const base = withListingOwner(computePublicPortfolioListingMetrics(holdings, txs), ownerForListing);
      const snapshot = buildPublicListingSnapshot(holdings, txs);
      return snapshot ? { ...base, snapshot } : base;
    },
    [ownerForListing],
  );
  const plan = usePlanAccessOptional();
  const router = useRouter();
  const openUpgradePlans = useCallback(() => {
    router.push(PATH_ACCOUNT_PLANS);
  }, [router]);
  const [freePortfolioPickOpen, setFreePortfolioPickOpen] = useState(false);
  /** True after Free has auto-seeded (or hydrated with) a demo — blocks silent re-seed. */
  const freeDemoAutoSeedAttemptedRef = useRef(false);
  /**
   * User deleted their only demo this session — Free must not force it back;
   * empty-setup “Demo portfolio” tile can restore it.
   */
  const userRemovedDemoRef = useRef(false);
  /** Portfolio ids whose demo ledger was replaced for {@link DEMO_LEDGER_REVISION}. */
  const demoReseedDoneRef = useRef(new Set<string>());

  /** Must match server vs client first paint — never use {@link newPortfolioId} in initial seed (random UUID). */
  const portfolioSeedId = useId().replace(/:/g, "");
  const portfolioSeed = useMemo(() => {
    const id = `pf_${portfolioSeedId}`;
    return {
      list: [{ id, name: DEFAULT_PORTFOLIO_NAME, privacy: "private" as const }],
      selectedId: id,
    };
  }, [portfolioSeedId]);

  const [portfolios, setPortfolios] = useState<PortfolioEntry[]>(portfolioSeed.list);
  const [selectedPortfolioId, setSelectedPortfolioState] = useState<string | null>(portfolioSeed.selectedId);

  const isFreePortfolioAccessible = useCallback(
    (portfolioId: string | null) => {
      if (!plan?.isFree || !portfolioId) return true;
      const entry = portfolios.find((p) => p.id === portfolioId);
      if (!entry) return true;
      if (portfolioIsDemo(entry)) return true;
      if (portfolioIsCombined(entry)) return false;
      // Brokerage (live or offline freeze): openable on Free as read-only offline.
      // Live links are demoted to offline async; still allow open while demoting.
      if (entry.snaptrade) return true;
      const manualCount = countManualPortfoliosForFreeQuota(portfolios);
      if (manualCount <= 1) return true;
      const active = plan.freeActivePortfolioId;
      // Invalid lock: free active must be a manual portfolio only.
      if (!active) return false;
      const activeEntry = portfolios.find((p) => p.id === active);
      if (!activeEntry || activeEntry.snaptrade || portfolioIsCombined(activeEntry) || portfolioIsDemo(activeEntry)) {
        return false;
      }
      return portfolioId === active;
    },
    [plan, portfolios],
  );

  const setSelectedPortfolioId = useCallback<Dispatch<SetStateAction<string | null>>>(
    (action) => {
      /**
       * Always update selection state first. Navigating `/home/[id]` without setting
       * `selectedPortfolioId` left the page on the loading shell (URL ≠ state) and looked frozen.
       */
      if (typeof action === "string") {
        if (plan?.isFree && !isFreePortfolioAccessible(action)) {
          const entry = portfolios.find((p) => p.id === action);
          if (entry && portfolioIsCombined(entry)) {
            toastProUpgrade({
              title: "Pro feature",
              description: "Combined portfolios are available on Pro only.",
              onUpgrade: openUpgradePlans,
            });
            return;
          }
          if (plan.needsFreePortfolioPick) {
            setFreePortfolioPickOpen(true);
            return;
          }
          toastProUpgrade({
            title: "Portfolio locked",
            description: "This portfolio is locked on Free. Upgrade to Pro to open it.",
            onUpgrade: openUpgradePlans,
          });
          return;
        }
        setSelectedPortfolioState((prev) => {
          if (action !== prev) saveLastSelectedPortfolioId(userId, action);
          return action;
        });
        if (typeof window !== "undefined") {
          const urlId = /^\/home\/([^/?#]+)/.exec(window.location.pathname)?.[1];
          if (urlId && urlId !== action) {
            router.push(`/home/${action}`);
          }
        }
        return;
      }

      setSelectedPortfolioState((prev) => {
        const next = (action as (p: string | null) => string | null)(prev);
        if (next != null && plan?.isFree && !isFreePortfolioAccessible(next)) {
          const entry = portfolios.find((p) => p.id === next);
          if (entry && portfolioIsCombined(entry)) {
            queueMicrotask(() => {
              toastProUpgrade({
                title: "Pro feature",
                description: "Combined portfolios are available on Pro only.",
                onUpgrade: openUpgradePlans,
              });
            });
            return prev;
          }
          if (plan.needsFreePortfolioPick) {
            queueMicrotask(() => setFreePortfolioPickOpen(true));
            return prev;
          }
          queueMicrotask(() => {
            toastProUpgrade({
              title: "Portfolio locked",
              description: "This portfolio is locked on Free. Upgrade to Pro to open it.",
              onUpgrade: openUpgradePlans,
            });
          });
          return prev;
        }
        if (next !== prev) saveLastSelectedPortfolioId(userId, next);
        return next;
      });
    },
    [userId, plan, isFreePortfolioAccessible, portfolios, openUpgradePlans, router],
  );

  const [editPortfolioOpen, setEditPortfolioOpen] = useState(false);
  const [editPortfolioId, setEditPortfolioId] = useState<string | null>(null);
  const [deletePortfolioConfirmId, setDeletePortfolioConfirmId] = useState<string | null>(null);
  const [createPortfolioOpen, setCreatePortfolioOpen] = useState(false);
  const [createCombinedOpen, setCreateCombinedOpen] = useState(false);
  const [connectBrokerageOpen, setConnectBrokerageOpen] = useState(false);
  const [snaptradeSyncPortfolioId, setSnaptradeSyncPortfolioId] = useState<string | null>(null);
  const [snaptradeSyncUpdating, setSnaptradeSyncUpdating] = useState(false);
  const [newTransactionOpen, setNewTransactionOpen] = useState(false);
  const [newTransactionPreset, setNewTransactionPreset] = useState<CompanyPick | null>(null);
  const [addCashModalOpen, setAddCashModalOpen] = useState(false);
  const [importTransactionsOpen, setImportTransactionsOpen] = useState(false);
  const [editTransaction, setEditTransaction] = useState<PortfolioTransaction | null>(null);
  const [holdingsByPortfolioId, setHoldingsByPortfolioId] = useState<Record<string, PortfolioHolding[]>>(
    {},
  );
  const [transactionsByPortfolioId, setTransactionsByPortfolioId] = useState<
    Record<string, PortfolioTransaction[]>
  >({});
  const [goalByPortfolioId, setGoalByPortfolioIdState] = useState<Record<string, PersistedPortfolioGoalEntry>>({});
  /** False until local + server merge has finished (avoids overwriting cloud with the default seed). */
  const [workspaceHydrated, setWorkspaceHydrated] = useState(false);
  /** True after we synchronously applied a local snapshot (fast path for repeat visits / post-login). */
  const [portfolioBootstrapFromLocal, setPortfolioBootstrapFromLocal] = useState(false);
  /**
   * False while a blocking live-quote pass is in flight.
   * Gates community listing sync (prefer fresh marks); does **not** gate page chrome —
   * {@link portfolioDisplayReady} unlocks as soon as the ledger hydrates.
   */
  const [holdingsMarkToMarketReady, setHoldingsMarkToMarketReady] = useState(true);
  const [holdingsLiveMarked, setHoldingsLiveMarked] = useState(false);
  /** Accepted session-tagged mark per symbol; display holdings are derived from it. */
  const [holdingMarks, setHoldingMarks] = useState<Record<string, PortfolioMark>>({});
  const holdingMarksRef = useRef(holdingMarks);
  holdingMarksRef.current = holdingMarks;
  const ingestPortfolioMarks = useCallback((incoming: Record<string, PortfolioMark>) => {
    setHoldingMarks((prev) => mergePortfolioMarks(prev, incoming));
  }, []);
  useEffect(() => subscribePortfolioLiveMarks(ingestPortfolioMarks), [ingestPortfolioMarks]);
  const lastQuoteRefreshAtRef = useRef(0);
  const holdingsQuoteRefreshGenRef = useRef(0);
  const appliedLedgerFingerprintRef = useRef<string | null>(null);
  /** Server `portfolio_workspace.updated_at` from last successful GET/PUT (optimistic concurrency). */
  const cloudUpdatedAtRef = useRef<string | null>(null);
  /** Persist fingerprint last confirmed on the server — quote-only local bumps must not re-upload. */
  const lastSyncedPersistFingerprintRef = useRef<string | null>(null);
  /** Last persist fingerprint that bumped {@link workspaceEpochRef} (ignores live marks). */
  const lastEpochPersistFingerprintRef = useRef<string | null>(null);
  /** Prevent overlapping full-blob PUTs (Strict Mode / quote+edit races → repeated 409 toasts). */
  const workspacePutInFlightRef = useRef(false);
  const workspacePutQueuedRef = useRef(false);
  /** Bumps when user-owned workspace data changes so stale in-flight PUT responses are ignored. */
  const workspaceEpochRef = useRef(0);
  const portfoliosRef = useRef(portfolios);
  const selectedPortfolioIdRef = useRef(selectedPortfolioId);
  const holdingsByPortfolioIdRef = useRef(holdingsByPortfolioId);
  const transactionsByPortfolioIdRef = useRef(transactionsByPortfolioId);
  const goalByPortfolioIdRef = useRef(goalByPortfolioId);
  portfoliosRef.current = portfolios;
  selectedPortfolioIdRef.current = selectedPortfolioId;
  holdingsByPortfolioIdRef.current = holdingsByPortfolioId;
  transactionsByPortfolioIdRef.current = transactionsByPortfolioId;
  goalByPortfolioIdRef.current = goalByPortfolioId;

  const markWorkspaceSynced = useCallback(
    (fingerprint: string, cloudUpdatedAt: string | null) => {
      lastSyncedPersistFingerprintRef.current = fingerprint;
      cloudUpdatedAtRef.current = cloudUpdatedAt;
      savePortfolioWorkspaceSyncMeta(userId, {
        persistFingerprint: fingerprint,
        cloudUpdatedAt,
      });
    },
    [userId],
  );

  const buildLatestWorkspaceSnapshot = useCallback((): PersistedPortfolioState => {
    return {
      v: 1,
      savedAt: Date.now(),
      portfolios: portfoliosRef.current,
      selectedPortfolioId: selectedPortfolioIdRef.current,
      holdingsByPortfolioId: holdingsByPortfolioIdRef.current,
      transactionsByPortfolioId: transactionsByPortfolioIdRef.current,
      goalByPortfolioId: goalByPortfolioIdRef.current,
    };
  }, []);

  const quotedLedgerFingerprintRef = useRef<string | null>(null);
  /** Selection last covered by a deferred-route quote refresh (avoids duplicate fetches on hydrate). */
  const prevQuotedSelectionRef = useRef<string | null | undefined>(undefined);
  /** In-flight quote key — collapses Strict Mode / local+cloud double hydrate into one POST. */
  const quotesInFlightKeyRef = useRef<string | null>(null);
  /**
   * v3: drop missed symbols on refresh (v2 merged forever — a one-off miss left GOOGL etc.
   * frozen while other tickers kept the session "fresh"). v1 could cache fill prices.
   */
  const quoteSessionKey = useMemo(() => `finsepa.portfolio.quotedLedger.v3.${userId}`, [userId]);
  /** True after {@link applyWorkspaceState} skipped live quotes on a read-mostly route; cleared when catch-up runs. */
  const [deferredQuotesPending, setDeferredQuotesPending] = useState(false);
  const pathname = usePathname() ?? "";
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  /**
   * Holdings priced by the accepted mark ledger. Writers that set raw holdings (rebuild, add/edit,
   * slow quote responses) can never override a newer accepted mark.
   */
  const markedHoldingsByPortfolioId = useMemo(() => {
    const prices = portfolioMarkPrices(holdingMarks);
    if (!Object.keys(prices).length) return holdingsByPortfolioId;
    let changed = false;
    const out: Record<string, PortfolioHolding[]> = {};
    for (const [pid, holds] of Object.entries(holdingsByPortfolioId)) {
      const next = applyLivePricesToHoldings(holds, prices);
      if (next !== holds) changed = true;
      out[pid] = next;
    }
    return changed ? out : holdingsByPortfolioId;
  }, [holdingsByPortfolioId, holdingMarks]);

  const displayHoldingsByPortfolioId = useMemo(() => {
    const out: Record<string, PortfolioHolding[]> = { ...markedHoldingsByPortfolioId };
    for (const p of portfolios) {
      if (!portfolioIsCombined(p)) continue;
      const from = p.combinedFrom ?? [];
      const lists = from
        .filter((sid) => portfolios.some((x) => x.id === sid && x.kind !== "combined"))
        .map((sid) => markedHoldingsByPortfolioId[sid] ?? []);
      out[p.id] = mergeHoldingsBySymbol(lists);
    }
    return out;
  }, [portfolios, markedHoldingsByPortfolioId]);

  const displayTransactionsByPortfolioId = useMemo(() => {
    const out: Record<string, PortfolioTransaction[]> = { ...transactionsByPortfolioId };
    for (const p of portfolios) {
      if (!portfolioIsCombined(p)) continue;
      const from = p.combinedFrom ?? [];
      const lists = from
        .filter((sid) => portfolios.some((x) => x.id === sid && x.kind !== "combined"))
        .map((sid) => transactionsByPortfolioId[sid] ?? []);
      out[p.id] = mergeTransactionsSorted(lists);
    }
    return out;
  }, [portfolios, transactionsByPortfolioId]);

  const selectedPortfolioReadOnly = useMemo(() => {
    const p = portfolios.find((x) => x.id === selectedPortfolioId);
    if (!p) return false;
    if (portfolioIsCombined(p)) return true;
    if (portfolioIsDemo(p)) return true;
    // Offline freezes always read-only until Pro reconnect clears offline.
    if (portfolioIsOfflineBrokerage(p)) return true;
    // Free: any brokerage book is view-only while demoting or offline.
    if (plan?.isFree && p.snaptrade) return true;
    return false;
  }, [portfolios, selectedPortfolioId, plan?.isFree]);

  const rebuildHoldingsFromSaved = useCallback((saved: PersistedPortfolioState) => {
    const rebuilt: Record<string, PortfolioHolding[]> = {};
    for (const p of saved.portfolios) {
      if (portfolioIsCombined(p)) continue;
      const txs = saved.transactionsByPortfolioId[p.id] ?? [];
      rebuilt[p.id] = replayTradeTransactionsToHoldings(txs);
    }
    return rebuilt;
  }, []);

  const runHoldingsQuoteRefresh = useCallback(
    (
      slice: Record<string, PortfolioHolding[]>,
      opts?: { recordQuotedLedger?: string; keepReady?: boolean },
    ) => {
      if (!Object.values(slice).some((h) => h.length > 0)) {
        setHoldingsMarkToMarketReady(true);
        setHoldingsLiveMarked(true);
        return;
      }

      const symbolsKey = [
        ...new Set(
          Object.values(slice)
            .flat()
            .map((h) => h.symbol.trim().toUpperCase())
            .filter(Boolean),
        ),
      ]
        .sort()
        .join(",");
      const flightKey = `${opts?.recordQuotedLedger ?? ""}|${symbolsKey}`;
      if (quotesInFlightKeyRef.current === flightKey) {
        return;
      }
      quotesInFlightKeyRef.current = flightKey;

      const refreshGen = ++holdingsQuoteRefreshGenRef.current;
      if (!opts?.keepReady) {
        setHoldingsMarkToMarketReady(false);
      }

      void (async () => {
        try {
          const { livePrices, marks } = await refreshHoldingsByPortfolioIdMarketPrices(slice);
          lastQuoteRefreshAtRef.current = Date.now();
          // Prices only — never restore the request-time holdings list (a trade added meanwhile
          // must survive). Marks reach display through the accepted-mark ledger.
          if (Object.keys(livePrices).length) {
            setHoldingsByPortfolioId((prev) => {
              let changed = false;
              const next: Record<string, PortfolioHolding[]> = { ...prev };
              for (const pid of Object.keys(slice)) {
                const holds = prev[pid];
                if (!holds?.length) continue;
                const updated = applyLivePricesToHoldings(holds, livePrices);
                if (updated !== holds) {
                  next[pid] = updated;
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
          }
          if (opts?.recordQuotedLedger && holdingsQuoteRefreshGenRef.current === refreshGen) {
            quotedLedgerFingerprintRef.current = opts.recordQuotedLedger;
            // Only persist true live marks — never fill/provisional prices as session "quotes"
            // (that understates NW vs the chart, which marks every symbol from EOD).
            // Drop symbols requested this pass but missed so a stale print cannot stick forever.
            const prevSession = readPortfolioQuoteSession(quoteSessionKey);
            const quotedSymbols = symbolsKey ? symbolsKey.split(",") : [];
            writePortfolioQuoteSession(quoteSessionKey, {
              ledger: opts.recordQuotedLedger,
              at: Date.now(),
              prices: mergePortfolioQuoteSessionPrices(
                prevSession?.prices,
                quotedSymbols,
                livePrices,
              ),
              marks: mergePortfolioMarks(
                mergePortfolioMarks(prevSession?.marks ?? {}, holdingMarksRef.current),
                marks,
              ),
            });
          }
        } finally {
          if (quotesInFlightKeyRef.current === flightKey) {
            quotesInFlightKeyRef.current = null;
          }
          if (holdingsQuoteRefreshGenRef.current === refreshGen) {
            setHoldingsMarkToMarketReady(true);
            setHoldingsLiveMarked(true);
          }
        }
      })();
    },
    [quoteSessionKey],
  );

  const applySessionMarksToHoldings = useCallback(
    (rebuilt: Record<string, PortfolioHolding[]>, prices: Record<string, number>) => {
      if (!Object.keys(prices).length) return;
      setHoldingsByPortfolioId((prev) => {
        const next: Record<string, PortfolioHolding[]> = { ...prev };
        for (const [pid, holds] of Object.entries(rebuilt)) {
          const base = prev[pid] ?? holds;
          next[pid] = applyLivePricesToHoldings(base.length ? base : holds, prices);
        }
        return next;
      });
    },
    [],
  );

  const scheduleHoldingsQuoteRefresh = useCallback(
    (
      rebuilt: Record<string, PortfolioHolding[]>,
      ledgerFingerprint: string,
      scope: { selectedPortfolioId: string | null; portfolios: PortfolioEntry[] },
    ) => {
      const eagerQuotes = portfolioPathnameUsesEagerLiveQuotes(pathnameRef.current);
      const session = readPortfolioQuoteSession(quoteSessionKey);
      const topbarSlice = holdingsSliceForPortfolioLiveQuotes(
        rebuilt,
        scope.portfolios,
        scope.selectedPortfolioId,
      );

      const paintSessionMarks = () => {
        if (session?.prices && Object.keys(session.prices).length) {
          applySessionMarksToHoldings(rebuilt, session.prices);
          if (session.marks) ingestPortfolioMarks(session.marks);
          setHoldingsLiveMarked(true);
        }
      };

      if (!eagerQuotes) {
        setDeferredQuotesPending(true);
        // Never block top-bar chrome waiting on live quotes on Screener/hubs.
        setHoldingsMarkToMarketReady(true);
        paintSessionMarks();
        prevQuotedSelectionRef.current = scope.selectedPortfolioId;

        const fresh = portfolioQuoteSessionIsFresh(session, ledgerFingerprint);
        const sliceComplete = portfolioSliceHasSessionMarks(
          topbarSlice,
          session?.prices ?? {},
        );
        // Fresh + complete: keep session paint. Fresh but missing a symbol (dropped after a
        // quote miss) or stale TTL: fetch so one ticker cannot stay blank/frozen forever.
        if (fresh && sliceComplete) {
          quotedLedgerFingerprintRef.current = ledgerFingerprint;
          return;
        }

        quotedLedgerFingerprintRef.current = ledgerFingerprint;
        runHoldingsQuoteRefresh(topbarSlice, {
          recordQuotedLedger: ledgerFingerprint,
          keepReady: true,
        });
        return;
      }

      setDeferredQuotesPending(false);

      // Outside RTH a session mark already on the expected session (verified last regular print
      // or official close) is final evidence — reuse it so a reload during the post-close gap
      // never falls back to the prior close. Prices are still not painted first.
      if (session?.marks && !portfolioEquityTipOverlayEnabled(new Date())) {
        const expected = portfolioExpectedEquitySessionYmd(new Date());
        const sameSession: Record<string, PortfolioMark> = {};
        for (const [sym, m] of Object.entries(session.marks)) {
          if (m.kind !== "crypto_live" && m.kind !== "reference" && m.sessionYmd === expected) {
            sameSession[sym] = m;
          }
        }
        if (Object.keys(sameSession).length) ingestPortfolioMarks(sameSession);
      }

      // Portfolio / home: always fetch live marks. Do **not** paint session first — a symbol
      // missed by a later batch stayed frozen in session (e.g. GOOGL at an old print) while
      // the stock page showed the real tip. Fill prices show briefly until quotes return.
      quotedLedgerFingerprintRef.current = ledgerFingerprint;
      runHoldingsQuoteRefresh(rebuilt, {
        recordQuotedLedger: ledgerFingerprint,
        keepReady: true,
      });
    },
    [quoteSessionKey, runHoldingsQuoteRefresh, applySessionMarksToHoldings, ingestPortfolioMarks],
  );

  const applyWorkspaceState = useCallback(
    (saved: PersistedPortfolioState, opts?: { refreshQuotes?: boolean }) => {
      const ledgerFingerprint = portfolioLedgerFingerprint(saved);
      const rebuilt = rebuildHoldingsFromSaved(saved);

      // Goals are independent of ledger txs — merge by updatedAt so a stale cloud
      // snapshot cannot wipe a goal just saved on this device.
      if (saved.goalByPortfolioId !== undefined) {
        setGoalByPortfolioIdState((prev) => mergeGoalMaps(prev, saved.goalByPortfolioId) ?? {});
      }

      // Always apply portfolio metadata (name/privacy/snaptrade). Ledger fingerprint ignores
      // names, so a rename must not be skipped when txs are unchanged.
      setPortfolios(saved.portfolios);
      const lastTouched = loadLastSelectedPortfolioId(userId);
      const resolved = coalesceSelectedPortfolioId(
        saved.portfolios,
        saved.selectedPortfolioId,
        lastTouched,
      );
      setSelectedPortfolioState(resolved);
      saveLastSelectedPortfolioId(userId, resolved);

      if (appliedLedgerFingerprintRef.current !== ledgerFingerprint) {
        appliedLedgerFingerprintRef.current = ledgerFingerprint;
        setTransactionsByPortfolioId(saved.transactionsByPortfolioId);
        // Rebuild uses fill prices as provisional marks — don't treat them as live until
        // quote refresh finishes (otherwise Value / Trading profit flash fill-era %).
        setHoldingsLiveMarked(false);
        setHoldingsByPortfolioId(rebuilt);
      }

      if (opts?.refreshQuotes !== false) {
        const lastTouchedSel = loadLastSelectedPortfolioId(userId);
        const resolvedSelected = coalesceSelectedPortfolioId(
          saved.portfolios,
          saved.selectedPortfolioId,
          lastTouchedSel,
        );
        scheduleHoldingsQuoteRefresh(rebuilt, ledgerFingerprint, {
          selectedPortfolioId: resolvedSelected,
          portfolios: saved.portfolios,
        });
      }
    },
    [userId, rebuildHoldingsFromSaved, scheduleHoldingsQuoteRefresh],
  );

  const flushWorkspaceCloudPut = useCallback(() => {
    if (!workspaceHydrated) return;
    if (workspacePutInFlightRef.current) {
      workspacePutQueuedRef.current = true;
      return;
    }

    const snapshot = buildLatestWorkspaceSnapshot();
    if (appliedLedgerFingerprintRef.current === null) {
      appliedLedgerFingerprintRef.current = portfolioLedgerFingerprint(snapshot);
    }
    const persistFp = portfolioWorkspacePersistFingerprint(snapshot);
    if (persistFp === lastSyncedPersistFingerprintRef.current) {
      return;
    }

    const { state: prepared, report } = prepareWorkspaceLedgerForPersist(snapshot);
    if (report.changed) {
      setTransactionsByPortfolioId(prepared.transactionsByPortfolioId);
    }
    const preparedFp = portfolioWorkspacePersistFingerprint(prepared);
    if (preparedFp === lastSyncedPersistFingerprintRef.current) {
      return;
    }

    const baseUpdatedAt = cloudUpdatedAtRef.current;
    const putEpoch = workspaceEpochRef.current;
    workspacePutInFlightRef.current = true;

    void fetch("/api/portfolio/workspace", {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        state: prepared,
        ...(baseUpdatedAt != null ? { baseUpdatedAt } : {}),
      }),
    })
      .then(async (res) => {
        const epochMoved = putEpoch !== workspaceEpochRef.current;

        if (res.status === 409) {
          const body = (await res.json().catch(() => null)) as {
            code?: string;
            state?: unknown;
            updatedAt?: string | null;
          } | null;
          const conflictState =
            body?.state != null ? parsePersistedPortfolioUnknown(body.state) : null;
          const conflictUpdatedAt =
            typeof body?.updatedAt === "string" ? body.updatedAt : null;
          if (conflictUpdatedAt) {
            cloudUpdatedAtRef.current = conflictUpdatedAt;
          }
          if (!conflictState) {
            workspacePutQueuedRef.current = true;
            return;
          }
          const conflictFp = portfolioWorkspacePersistFingerprint(conflictState);
          const latestFp = portfolioWorkspacePersistFingerprint(buildLatestWorkspaceSnapshot());
          // Local rename/delete still pending — retry with latest instead of snapping back.
          if (epochMoved || latestFp !== conflictFp) {
            workspacePutQueuedRef.current = true;
            return;
          }
          markWorkspaceSynced(conflictFp, conflictUpdatedAt);
          applyWorkspaceState(conflictState);
          savePersistedPortfolioStateForUser(userId, {
            ...conflictState,
            savedAt: Date.now(),
          });
          return;
        }

        if (res.status === 422) {
          const body = (await res.json().catch(() => null)) as {
            message?: string;
            code?: string;
          } | null;
          toast.error("Portfolio not synced", {
            description: body?.message ?? "Ledger validation failed on the server.",
          });
          return;
        }
        if (res.status === 403) {
          const body = (await res.json().catch(() => null)) as {
            code?: string;
            message?: string;
            max?: number;
          } | null;
          if (body?.code === FREE_HOLDINGS_LIMIT_CODE) {
            toastProUpgrade({
              title: "Free plan limit",
              description: body.message ?? freeHoldingsLimitMessage(body.max),
              onUpgrade: () => router.push(PATH_ACCOUNT_PLANS),
            });
            return;
          }
        }

        const body = (await res.json().catch(() => null)) as {
          ok?: boolean;
          warning?: string;
          updatedAt?: string | null;
        } | null;
        if (!res.ok || body?.ok === false || body?.warning === "db_unavailable") {
          toast.error("Portfolio not synced", {
            description: "Saved on this device — we could not update your account yet.",
          });
          return;
        }

        const updatedAt =
          typeof body?.updatedAt === "string" ? body.updatedAt : cloudUpdatedAtRef.current;
        cloudUpdatedAtRef.current = updatedAt;
        if (epochMoved) {
          workspacePutQueuedRef.current = true;
          return;
        }
        markWorkspaceSynced(preparedFp, updatedAt);
      })
      .finally(() => {
        workspacePutInFlightRef.current = false;
        if (workspacePutQueuedRef.current) {
          workspacePutQueuedRef.current = false;
          queueMicrotask(() => {
            flushWorkspaceCloudPut();
          });
        }
      });
  }, [
    workspaceHydrated,
    buildLatestWorkspaceSnapshot,
    applyWorkspaceState,
    markWorkspaceSynced,
    userId,
    router,
  ]);

  /** Run deferred mark-to-market once when user lands on a portfolio-heavy route after a skipped hydrate. */
  useEffect(() => {
    if (!deferredQuotesPending) return;
    if (!portfolioPathnameUsesEagerLiveQuotes(pathname)) return;
    if (!workspaceHydrated && !portfolioBootstrapFromLocal) return;

    const rebuilt: Record<string, PortfolioHolding[]> = {};
    for (const p of portfolios) {
      if (portfolioIsCombined(p)) continue;
      rebuilt[p.id] = holdingsByPortfolioId[p.id] ?? [];
    }
    if (!Object.values(rebuilt).some((h) => h.length > 0)) {
      setDeferredQuotesPending(false);
      return;
    }

    setDeferredQuotesPending(false);
    const ledger = appliedLedgerFingerprintRef.current;
    // Landing on Portfolio after a deferred route — don't blank the shell for quotes.
    runHoldingsQuoteRefresh(
      rebuilt,
      ledger ? { recordQuotedLedger: ledger, keepReady: true } : { keepReady: true },
    );
  }, [
    deferredQuotesPending,
    pathname,
    workspaceHydrated,
    portfolioBootstrapFromLocal,
    portfolios,
    holdingsByPortfolioId,
    runHoldingsQuoteRefresh,
  ]);

  /**
   * Deferred chrome TTL: while staying on Screener/hubs, refresh selected-portfolio marks
   * about every 3 minutes (paused when the tab is hidden).
   */
  useEffect(() => {
    if (portfolioPathnameUsesEagerLiveQuotes(pathname)) return;
    if (!workspaceHydrated && !portfolioBootstrapFromLocal) return;

    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      const ledger = appliedLedgerFingerprintRef.current;
      if (!ledger) return;
      const session = readPortfolioQuoteSession(quoteSessionKey);
      if (portfolioQuoteSessionIsFresh(session, ledger)) return;
      const slice = holdingsSliceForPortfolioLiveQuotes(
        holdingsByPortfolioId,
        portfolios,
        selectedPortfolioId,
      );
      if (!Object.values(slice).some((h) => h.length > 0)) return;
      runHoldingsQuoteRefresh(slice, { recordQuotedLedger: ledger, keepReady: true });
    };

    const id = window.setInterval(tick, PORTFOLIO_QUOTE_SESSION_TTL_MS);
    return () => window.clearInterval(id);
  }, [
    pathname,
    workspaceHydrated,
    portfolioBootstrapFromLocal,
    portfolios,
    holdingsByPortfolioId,
    selectedPortfolioId,
    quoteSessionKey,
    runHoldingsQuoteRefresh,
  ]);

  /** On deferred routes, refresh quotes when the user switches portfolio in the top bar. */
  useEffect(() => {
    if (!workspaceHydrated && !portfolioBootstrapFromLocal) return;
    if (portfolioPathnameUsesEagerLiveQuotes(pathname)) {
      prevQuotedSelectionRef.current = selectedPortfolioId;
      return;
    }
    if (prevQuotedSelectionRef.current === selectedPortfolioId) return;

    prevQuotedSelectionRef.current = selectedPortfolioId;
    const slice = holdingsSliceForPortfolioLiveQuotes(
      holdingsByPortfolioId,
      portfolios,
      selectedPortfolioId,
    );
    const ledger = appliedLedgerFingerprintRef.current;
    runHoldingsQuoteRefresh(slice, ledger ? { recordQuotedLedger: ledger, keepReady: true } : { keepReady: true });
  }, [
    selectedPortfolioId,
    pathname,
    workspaceHydrated,
    portfolioBootstrapFromLocal,
    portfolios,
    holdingsByPortfolioId,
    runHoldingsQuoteRefresh,
  ]);

  /**
   * Demo seed uses early-2023 fill prices as provisional marks. Ensure the selected demo is
   * live-quoted on Portfolio (eager) routes — not on Screener/hubs.
   */
  const demoLiveQuoteAttemptedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!workspaceHydrated && !portfolioBootstrapFromLocal) return;
    if (!portfolioPathnameUsesEagerLiveQuotes(pathname)) return;
    if (!selectedPortfolioId) return;
    const selected = portfolios.find((p) => p.id === selectedPortfolioId);
    if (!selected || !portfolioIsDemo(selected)) return;
    if (demoLiveQuoteAttemptedRef.current.has(selectedPortfolioId)) return;
    const holds = holdingsByPortfolioId[selectedPortfolioId] ?? [];
    if (!holds.length) return;
    demoLiveQuoteAttemptedRef.current.add(selectedPortfolioId);
    const ledger = appliedLedgerFingerprintRef.current;
    runHoldingsQuoteRefresh(
      { [selectedPortfolioId]: holds },
      ledger ? { recordQuotedLedger: ledger, keepReady: true } : { keepReady: true },
    );
  }, [
    selectedPortfolioId,
    pathname,
    portfolios,
    holdingsByPortfolioId,
    workspaceHydrated,
    portfolioBootstrapFromLocal,
    runHoldingsQuoteRefresh,
  ]);

  /** Instant balance from device cache; server merge still runs in the effect below. */
  useLayoutEffect(() => {
    setPortfolioBootstrapFromLocal(false);
    const local = loadPersistedPortfolioStateForUser(userId);
    if (local && local.portfolios.length > 0) {
      applyWorkspaceState(local, { refreshQuotes: true });
      setPortfolioBootstrapFromLocal(true);
    }
  }, [userId, applyWorkspaceState]);

  const applyWorkspaceStateRef = useRef(applyWorkspaceState);
  applyWorkspaceStateRef.current = applyWorkspaceState;
  const markWorkspaceSyncedRef = useRef(markWorkspaceSynced);
  markWorkspaceSyncedRef.current = markWorkspaceSynced;

  /**
   * Prefer cloud ledger/goals, but keep accent/icon from the freshest local + in-memory
   * portfolios so a slow GET (or re-hydrate) cannot wipe an edit that already painted.
   */
  const mergeRemotePreservingLocalAppearance = useCallback(
    (
      remote: PersistedPortfolioState,
      localSnapshot: PersistedPortfolioState | null | undefined,
    ): PersistedPortfolioState => {
      const freshLocal = loadPersistedPortfolioStateForUser(userId) ?? localSnapshot ?? null;
      const memoryDonor: PersistedPortfolioState = {
        ...remote,
        portfolios: portfoliosRef.current,
      };
      const withGoals = mergePersistedPortfolioGoals(freshLocal, remote);
      const withDisk = mergePersistedPortfolioAppearances(freshLocal, withGoals);
      return mergePersistedPortfolioAppearances(memoryDonor, withDisk);
    },
    [userId],
  );

  /** Load per-user local snapshot, merge with Supabase row, then allow debounced saves. */
  useEffect(() => {
    let cancelled = false;

    startTransition(() => {
      void (async () => {
        const apply = applyWorkspaceStateRef.current;
        const markSynced = markWorkspaceSyncedRef.current;
        const local = loadPersistedPortfolioStateForUser(userId);
        const syncMeta = loadPortfolioWorkspaceSyncMeta(userId);
        if (syncMeta) {
          lastSyncedPersistFingerprintRef.current = syncMeta.persistFingerprint;
          cloudUpdatedAtRef.current = syncMeta.cloudUpdatedAt;
        }
        const controller = new AbortController();
        let fetchTimeoutId: number | undefined;
        try {
          fetchTimeoutId = window.setTimeout(() => controller.abort(), 15_000);
          const res = await Promise.race([
            fetchPortfolioWorkspaceCoalesced(userId),
            new Promise<never>((_, reject) => {
              controller.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
                once: true,
              });
            }),
          ]);
          if (fetchTimeoutId !== undefined) {
            window.clearTimeout(fetchTimeoutId);
            fetchTimeoutId = undefined;
          }
          if (cancelled) return;
          if (res.ok) {
            const data = (await res.json()) as {
              state?: unknown;
              updatedAt?: string | null;
              warning?: string;
            };
            const remote =
              data.state != null ? parsePersistedPortfolioUnknown(data.state) : null;
            const remoteUpdatedAt =
              typeof data.updatedAt === "string" ? data.updatedAt : null;
            const remoteTime =
              remoteUpdatedAt && !Number.isNaN(Date.parse(remoteUpdatedAt)) ?
                Date.parse(remoteUpdatedAt)
              : 0;
            // Re-read after the network wait — edits during GET must count as unsynced.
            const latestLocal = loadPersistedPortfolioStateForUser(userId) ?? local;
            const localTime = latestLocal?.savedAt ?? 0;
            const localPersist =
              latestLocal && latestLocal.portfolios.length > 0 ?
                portfolioWorkspacePersistFingerprint(latestLocal)
              : null;
            const remotePersist =
              remote && remote.portfolios.length > 0 ?
                portfolioWorkspacePersistFingerprint(remote)
              : null;
            // Only treat local as having pending edits when we previously synced a
            // *different* fingerprint. Missing sync meta (upgrade) → prefer cloud.
            const unsyncedLocalEdits =
              syncMeta != null &&
              localPersist != null &&
              localPersist !== syncMeta.persistFingerprint &&
              (remotePersist == null || localPersist !== remotePersist);

            if (remote && remote.portfolios.length > 0) {
              const remoteHasLedger = portfolioStateHasLedgerData(remote);
              const localHasLedger = latestLocal ? portfolioStateHasLedgerData(latestLocal) : false;

              // Prefer cloud whenever local only looks "newer" because quotes bumped savedAt.
              // Promote local only when its persist fingerprint differs from last sync (real edits).
              if (unsyncedLocalEdits && localTime > remoteTime && remoteHasLedger && !localHasLedger) {
                const merged = mergeRemotePreservingLocalAppearance(remote, latestLocal);
                apply(merged);
                savePersistedPortfolioStateForUser(userId, {
                  ...merged,
                  savedAt: remoteTime > 0 ? remoteTime : Date.now(),
                });
                if (persistedGoalsNeedCloudSync(remote, merged)) {
                  const synced = await persistWorkspaceStateToCloud(
                    merged,
                    remoteUpdatedAt,
                  );
                  if (synced.ok) {
                    markSynced(
                      portfolioWorkspacePersistFingerprint(merged),
                      synced.updatedAt ?? remoteUpdatedAt,
                    );
                  } else if (synced.conflict) {
                    markSynced(
                      portfolioWorkspacePersistFingerprint(synced.state),
                      synced.updatedAt,
                    );
                    apply(mergeRemotePreservingLocalAppearance(synced.state, latestLocal));
                    savePersistedPortfolioStateForUser(userId, {
                      ...synced.state,
                      savedAt: Date.now(),
                    });
                  } else {
                    toast.error("Portfolio not synced", {
                      description: "Saved on this device — we could not update your account yet.",
                    });
                  }
                } else if (remotePersist) {
                  markSynced(
                    portfolioWorkspacePersistFingerprint(merged),
                    remoteUpdatedAt,
                  );
                }
              } else if (unsyncedLocalEdits && localTime > remoteTime) {
                apply(latestLocal!);
                const putResult = await persistWorkspaceStateToCloud(
                  latestLocal!,
                  remoteUpdatedAt,
                );
                if (putResult.ok) {
                  markSynced(localPersist!, putResult.updatedAt ?? remoteUpdatedAt);
                  savePersistedPortfolioStateForUser(userId, latestLocal!);
                } else if (putResult.conflict) {
                  const conflictMerged = mergeRemotePreservingLocalAppearance(
                    putResult.state,
                    latestLocal,
                  );
                  markSynced(
                    portfolioWorkspacePersistFingerprint(conflictMerged),
                    putResult.updatedAt,
                  );
                  apply(conflictMerged);
                  savePersistedPortfolioStateForUser(userId, {
                    ...conflictMerged,
                    savedAt: Date.now(),
                  });
                } else {
                  toast.error("Portfolio not synced", {
                    description: "Saved on this device — we could not update your account yet.",
                  });
                }
              } else {
                const merged = mergeRemotePreservingLocalAppearance(remote, latestLocal);
                apply(merged);
                markSynced(
                  portfolioWorkspacePersistFingerprint(merged),
                  remoteUpdatedAt,
                );
                savePersistedPortfolioStateForUser(userId, {
                  ...merged,
                  savedAt: remoteTime > 0 ? remoteTime : Date.now(),
                });
                if (persistedGoalsNeedCloudSync(remote, merged)) {
                  const synced = await persistWorkspaceStateToCloud(
                    merged,
                    remoteUpdatedAt,
                  );
                  if (synced.ok) {
                    markSynced(
                      portfolioWorkspacePersistFingerprint(merged),
                      synced.updatedAt ?? remoteUpdatedAt,
                    );
                  } else if (synced.conflict) {
                    const conflictMerged = mergeRemotePreservingLocalAppearance(
                      synced.state,
                      latestLocal,
                    );
                    markSynced(
                      portfolioWorkspacePersistFingerprint(conflictMerged),
                      synced.updatedAt,
                    );
                    apply(conflictMerged);
                    savePersistedPortfolioStateForUser(userId, {
                      ...conflictMerged,
                      savedAt: Date.now(),
                    });
                  } else {
                    toast.error("Portfolio not synced", {
                      description: "Saved on this device — we could not update your account yet.",
                    });
                  }
                }
              }
            } else if (latestLocal && latestLocal.portfolios.length > 0) {
              // Always promote local workspace when cloud has none — including empty
              // portfolios (no trades yet). Previously we only PUT when ledger data existed,
              // so multi-portfolio setups without trades never left the device.
              apply(latestLocal);
              const putResult = await persistWorkspaceStateToCloud(latestLocal, null);
              if (putResult.ok) {
                markSynced(
                  portfolioWorkspacePersistFingerprint(latestLocal),
                  putResult.updatedAt,
                );
              } else if (putResult.conflict) {
                const conflictMerged = mergeRemotePreservingLocalAppearance(
                  putResult.state,
                  latestLocal,
                );
                markSynced(
                  portfolioWorkspacePersistFingerprint(conflictMerged),
                  putResult.updatedAt,
                );
                apply(conflictMerged);
                savePersistedPortfolioStateForUser(userId, {
                  ...conflictMerged,
                  savedAt: Date.now(),
                });
              } else {
                toast.error("Portfolio not synced", {
                  description: "Saved on this device — we could not update your account yet.",
                });
              }
            }
          } else if (local) {
            apply(local);
          }
        } catch {
          if (local) applyWorkspaceStateRef.current(local);
        } finally {
          if (fetchTimeoutId !== undefined) window.clearTimeout(fetchTimeoutId);
          if (!cancelled) setWorkspaceHydrated(true);
        }
      })();
    });

    return () => {
      cancelled = true;
    };
    // Intentionally userId-only: apply/markSynced via refs so callback identity churn
    // cannot re-fetch and clobber an in-progress appearance edit.
  }, [userId, mergeRemotePreservingLocalAppearance]);

  const setPortfolioGoal = useCallback((portfolioId: string, goal: PortfolioGoal | null) => {
    setGoalByPortfolioIdState((prev) => ({
      ...prev,
      [portfolioId]: goal == null ? clearedPortfolioGoal() : stampPortfolioGoal(goal),
    }));
  }, []);

  const ensureDemoPortfolioGoal = useCallback((portfolioId: string) => {
    setGoalByPortfolioIdState((prev) => {
      if (portfolioId in prev) return prev;
      return { ...prev, [portfolioId]: defaultDemoPortfolioGoal() };
    });
  }, []);

  /** Immediate localStorage write so data survives fast sign-out / navigation (debounce cancel). */
  useEffect(() => {
    if (!workspaceHydrated) return;
    const snapshot: PersistedPortfolioState = {
      v: 1,
      savedAt: Date.now(),
      portfolios,
      selectedPortfolioId,
      holdingsByPortfolioId,
      transactionsByPortfolioId,
      goalByPortfolioId,
    };
    const persistFp = portfolioWorkspacePersistFingerprint(snapshot);
    if (persistFp !== lastEpochPersistFingerprintRef.current) {
      lastEpochPersistFingerprintRef.current = persistFp;
      workspaceEpochRef.current += 1;
    }
    // First session (no remote/local hydrate) never called applyWorkspaceState, so the
    // fingerprint stayed null and saves were skipped — portfolios vanished on refresh.
    if (appliedLedgerFingerprintRef.current === null) {
      appliedLedgerFingerprintRef.current = portfolioLedgerFingerprint(snapshot);
    }
    savePersistedPortfolioStateForUser(userId, snapshot);
  }, [
    workspaceHydrated,
    userId,
    portfolios,
    selectedPortfolioId,
    holdingsByPortfolioId,
    transactionsByPortfolioId,
    goalByPortfolioId,
  ]);

  /** Debounced cloud sync (local is already up to date via effect above). */
  useEffect(() => {
    if (!workspaceHydrated) return;
    const id = window.setTimeout(() => {
      flushWorkspaceCloudPut();
    }, 500);
    return () => window.clearTimeout(id);
  }, [
    workspaceHydrated,
    portfolios,
    selectedPortfolioId,
    holdingsByPortfolioId,
    transactionsByPortfolioId,
    goalByPortfolioId,
    flushWorkspaceCloudPut,
  ]);

  const prevPublishedPortfolioIdsRef = useRef<Set<string>>(new Set());
  /** One attempt per user session: publish public portfolios to Supabase right after hydrate (table row for /portfolios). */
  const attemptedHydratePublicListingSyncRef = useRef(false);

  const syncPublicPortfolioListings = useCallback(
    async (opts?: { unpublishRemoved?: boolean }) => {
      const publicListed = portfolios.filter(
        (p) => p.privacy === "public" && (p.kind !== "combined" || portfolioIsCombined(p)),
      );
      const current = new Set(publicListed.map((p) => p.id));
      const prev = prevPublishedPortfolioIdsRef.current;

      let listingsUpdated = false;

      if (opts?.unpublishRemoved !== false) {
        for (const id of prev) {
          if (current.has(id)) continue;
          try {
            const res = await fetch("/api/portfolios/listings", {
              method: "PUT",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ portfolioId: id, publish: false }),
            });
            const data = (await res.json()) as { ok?: boolean; warning?: string };
            if (res.ok && data.ok !== false && data.warning !== "db_unavailable") listingsUpdated = true;
          } catch {
            /* ignore */
          }
        }
      }

      if (publicListed.length > 0) {
        const slice: Record<string, PortfolioHolding[]> = {};
        for (const p of publicListed) {
          slice[p.id] = displayHoldingsByPortfolioId[p.id] ?? [];
        }
        const { holdingsByPortfolioId: quotedByPortfolioId } =
          await refreshHoldingsByPortfolioIdMarketPrices(slice);

        for (const p of publicListed) {
          const holdings = quotedByPortfolioId[p.id] ?? [];
          const txs = displayTransactionsByPortfolioId[p.id] ?? [];
          const metrics = metricsForPublicListing(holdings, txs);
          try {
            const res = await fetch("/api/portfolios/listings", {
              method: "PUT",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                portfolioId: p.id,
                displayName: p.name,
                publish: true,
                metrics,
              }),
            });
            const data = (await res.json()) as { ok?: boolean; warning?: string };
            if (res.ok && data.ok !== false && data.warning !== "db_unavailable") listingsUpdated = true;
          } catch {
            /* ignore */
          }
        }
      }

      prevPublishedPortfolioIdsRef.current = new Set(current);
      if (listingsUpdated) dispatchPublicListingsChanged();
    },
    [portfolios, displayHoldingsByPortfolioId, displayTransactionsByPortfolioId, metricsForPublicListing],
  );

  useEffect(() => {
    attemptedHydratePublicListingSyncRef.current = false;
  }, [userId]);

  useEffect(() => {
    if (!workspaceHydrated || !holdingsMarkToMarketReady) return;
    const publicListed = portfolios.filter(
      (p) => p.privacy === "public" && (p.kind !== "combined" || portfolioIsCombined(p)),
    );
    if (publicListed.length === 0) return;
    if (attemptedHydratePublicListingSyncRef.current) return;

    attemptedHydratePublicListingSyncRef.current = true;
    void syncPublicPortfolioListings({ unpublishRemoved: false });
  }, [
    workspaceHydrated,
    holdingsMarkToMarketReady,
    portfolios,
    syncPublicPortfolioListings,
  ]);

  /** Sync Supabase community listings when public standard portfolios change (debounced). */
  useEffect(() => {
    if (!workspaceHydrated || !holdingsMarkToMarketReady) return;
    const tid = window.setTimeout(() => {
      void syncPublicPortfolioListings({ unpublishRemoved: true });
    }, 600);
    return () => window.clearTimeout(tid);
  }, [
    workspaceHydrated,
    holdingsMarkToMarketReady,
    portfolios,
    displayHoldingsByPortfolioId,
    displayTransactionsByPortfolioId,
    syncPublicPortfolioListings,
  ]);

  /** Replaces the row for the same ticker, or appends — supports merged positions after multiple buys. */
  const addHolding = useCallback(
    (portfolioId: string, holding: PortfolioHolding) => {
      const port = portfolios.find((x) => x.id === portfolioId);
      if (port?.kind === "combined") return;
      setHoldingsByPortfolioId((prev) => {
      const list = [...(prev[portfolioId] ?? [])];
      const sym = holding.symbol.toUpperCase();
      const idx = list.findIndex((h) => h.symbol.toUpperCase() === sym);
      if (idx === -1) list.push(holding);
      else list[idx] = holding;
      return { ...prev, [portfolioId]: list };
    });
    },
    [portfolios],
  );

  const addTransaction = useCallback(
    (portfolioId: string, transaction: PortfolioTransaction) => {
      const port = portfolios.find((x) => x.id === portfolioId);
      if (port?.kind === "combined") return;
      const list = transactionsByPortfolioId[portfolioId] ?? [];
      const stamped = stampNewTransaction(list, transaction);
      const next = [...list, stamped];
      const validation = validatePortfolioLedgerMutation(portfolioId, next);
      if (!validation.ok) {
        const first = validation.errors[0];
        toast.error("Transaction rejected", {
          description: first?.message ?? "This transaction would make the portfolio invalid.",
        });
        return;
      }
      setTransactionsByPortfolioId((prev) => ({
        ...prev,
        [portfolioId]: next,
      }));
    },
    [portfolios, transactionsByPortfolioId],
  );

  const setPortfolioTransactions = useCallback(
    (
      portfolioId: string,
      transactions: PortfolioTransaction[],
      opts?: { forgivePositionAnomalies?: boolean },
    ): boolean => {
      const port = portfolios.find((x) => x.id === portfolioId);
      if (port?.kind === "combined") return false;
      const validation = validatePortfolioLedgerMutation(portfolioId, transactions, opts);
      if (!validation.ok) {
        const first = validation.errors[0];
        toast.error("Change rejected", {
          description: first?.message ?? "This change would make the portfolio invalid.",
        });
        return false;
      }
      const { transactions: migrated } = migratePortfolioTransactionSequences(transactions);
      setTransactionsByPortfolioId((prev) => ({ ...prev, [portfolioId]: migrated }));
      return true;
    },
    [portfolios],
  );

  const setPortfolioHoldings = useCallback(
    (portfolioId: string, holdings: PortfolioHolding[]) => {
      const port = portfolios.find((x) => x.id === portfolioId);
      if (port?.kind === "combined") return;
      setHoldingsByPortfolioId((prev) => ({ ...prev, [portfolioId]: holdings }));
    },
    [portfolios],
  );

  /**
   * Session-unknown fill (Overview EOD performance): offered as `reference` marks, which never
   * override an accepted live / official mark and never bump the quote-session TTL.
   */
  const applySymbolMarketPrices = useCallback(
    (prices: Record<string, number>) => {
      const marks: Record<string, PortfolioMark> = {};
      for (const [raw, p] of Object.entries(prices)) {
        const sym = raw.trim().toUpperCase();
        if (sym && typeof p === "number" && Number.isFinite(p) && p > 0) {
          marks[sym] = { price: p, kind: "reference", sessionYmd: null, asOfSec: null };
        }
      }
      if (Object.keys(marks).length) ingestPortfolioMarks(marks);
    },
    [ingestPortfolioMarks],
  );

  /** Keep the same-ledger quote session in step with accepted marks (TTL `at` unchanged). */
  useEffect(() => {
    const ledger = appliedLedgerFingerprintRef.current;
    if (!ledger) return;
    const prev = readPortfolioQuoteSession(quoteSessionKey);
    if (!prev || prev.ledger !== ledger) return;
    const real = Object.fromEntries(
      Object.entries(holdingMarks).filter(([, m]) => m.kind !== "reference"),
    );
    if (!Object.keys(real).length) return;
    writePortfolioQuoteSession(quoteSessionKey, {
      ledger,
      at: prev.at,
      prices: { ...prev.prices, ...portfolioMarkPrices(real) },
      marks: mergePortfolioMarks(prev.marks ?? {}, real),
    });
  }, [holdingMarks, quoteSessionKey]);

  /** Crypto holdings tick from the shared exchange poller; equities overlay Yahoo tips in session. */
  const cryptoHoldingSymbolsKey = useMemo(() => {
    const syms = new Set<string>();
    for (const holds of Object.values(holdingsByPortfolioId)) {
      for (const h of holds) {
        const sym = h.symbol.trim().toUpperCase();
        if (sym && isPortfolioCryptoSymbol(sym)) syms.add(sym);
      }
    }
    return [...syms].sort().join(",");
  }, [holdingsByPortfolioId]);
  const equityHoldingSymbolsKey = useMemo(() => {
    const syms = new Set<string>();
    for (const holds of Object.values(holdingsByPortfolioId)) {
      for (const h of holds) {
        const sym = h.symbol.trim().toUpperCase();
        if (sym && !isPortfolioCryptoSymbol(sym)) syms.add(sym);
      }
    }
    return [...syms].sort().join(",");
  }, [holdingsByPortfolioId]);
  const equityHoldingSymbols = useMemo(
    () => (equityHoldingSymbolsKey ? equityHoldingSymbolsKey.split(",") : []),
    [equityHoldingSymbolsKey],
  );
  // Tip overlay marks portfolio NAV only during RTH — never apply pre/AH/overnight as primary.
  const [equityLiveEnabled, setEquityLiveEnabled] = useState(
    () => portfolioEquityTipOverlayEnabled(new Date()),
  );
  const [expectedEquitySessionYmd, setExpectedEquitySessionYmd] = useState(() =>
    portfolioExpectedEquitySessionYmd(new Date()),
  );
  useEffect(() => {
    const tick = () => {
      const now = new Date();
      setEquityLiveEnabled(portfolioEquityTipOverlayEnabled(now));
      setExpectedEquitySessionYmd(portfolioExpectedEquitySessionYmd(now));
    };
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);
  const liveCryptoQuotes = useCryptoLiveQuotes(cryptoHoldingSymbolsKey.length > 0);
  const liveEquityQuotes = useEquityLiveQuotes(
    equityLiveEnabled && equityHoldingSymbolsKey.length > 0,
    equityHoldingSymbols,
    { priority: 1 },
  );
  /** Receipt time of the current crypto poll snapshot (the shared store carries no per-quote stamp). */
  const cryptoSnapshotSeenRef = useRef<{ snap: unknown; atSec: number }>({ snap: null, atSec: 0 });
  useEffect(() => {
    if (!liveCryptoQuotes || !cryptoHoldingSymbolsKey) return;
    if (cryptoSnapshotSeenRef.current.snap !== liveCryptoQuotes) {
      cryptoSnapshotSeenRef.current = { snap: liveCryptoQuotes, atSec: Math.floor(Date.now() / 1000) };
    }
    const asOfSec = cryptoSnapshotSeenRef.current.atSec;
    const marks: Record<string, PortfolioMark> = {};
    for (const sym of cryptoHoldingSymbolsKey.split(",")) {
      const q = findCryptoLiveQuote(liveCryptoQuotes, cryptoRouteBase(sym));
      if (q) marks[sym] = { price: q.price, kind: "crypto_live", sessionYmd: null, asOfSec };
    }
    if (Object.keys(marks).length) ingestPortfolioMarks(marks);
  }, [liveCryptoQuotes, cryptoHoldingSymbolsKey, ingestPortfolioMarks]);
  useEffect(() => {
    if (!equityLiveEnabled || !liveEquityQuotes || !equityHoldingSymbolsKey) return;
    const now = new Date();
    const marks: Record<string, PortfolioMark> = {};
    for (const sym of equityHoldingSymbolsKey.split(",")) {
      const q = findEquityLiveQuote(liveEquityQuotes, sym);
      // Stale last-good, extended-hours and prior-session prints never mark the portfolio.
      const mark = q ? equityRegularLiveMark(q, now) : null;
      if (mark) marks[sym] = mark;
    }
    if (Object.keys(marks).length) ingestPortfolioMarks(marks);
  }, [equityLiveEnabled, liveEquityQuotes, equityHoldingSymbolsKey, ingestPortfolioMarks]);

  /**
   * Session boundary (open / close) and tab resume: one batch re-quote on portfolio routes so
   * marks move to the new session's policy. Reuses the batch route — no added polling.
   */
  const refreshEagerMarksNow = useCallback(() => {
    if (!portfolioPathnameUsesEagerLiveQuotes(pathnameRef.current)) return;
    const slice: Record<string, PortfolioHolding[]> = {};
    for (const p of portfoliosRef.current) {
      if (portfolioIsCombined(p)) continue;
      const holds = holdingsByPortfolioIdRef.current[p.id];
      if (holds?.length) slice[p.id] = holds;
    }
    if (!Object.keys(slice).length) return;
    const ledger = appliedLedgerFingerprintRef.current;
    runHoldingsQuoteRefresh(
      slice,
      ledger ? { recordQuotedLedger: ledger, keepReady: true } : { keepReady: true },
    );
  }, [runHoldingsQuoteRefresh]);
  const prevEquityLiveEnabledRef = useRef(equityLiveEnabled);
  useEffect(() => {
    if (prevEquityLiveEnabledRef.current === equityLiveEnabled) return;
    prevEquityLiveEnabledRef.current = equityLiveEnabled;
    if (!workspaceHydrated && !portfolioBootstrapFromLocal) return;
    refreshEagerMarksNow();
  }, [equityLiveEnabled, workspaceHydrated, portfolioBootstrapFromLocal, refreshEagerMarksNow]);
  /** Open equity positions still on a prior-session mark (all real portfolios). */
  const pendingMarkSymbolsKey = useMemo(() => {
    const all: PortfolioHolding[] = [];
    for (const p of portfolios) {
      if (portfolioIsCombined(p)) continue;
      const holds = holdingsByPortfolioId[p.id];
      if (holds?.length) all.push(...holds);
    }
    return portfolioPendingMarksForSession(all, holdingMarks, expectedEquitySessionYmd).symbols.join(",");
  }, [portfolios, holdingsByPortfolioId, holdingMarks, expectedEquitySessionYmd]);
  // Post-close gap recovery: while a prior close is shown outside RTH, re-run the batch quote on
  // a slow bounded cadence until the session's evidence / official close is accepted. Stops as
  // soon as nothing is pending; RTH relies on the live store instead (no added polling there).
  useEffect(() => {
    if (!pendingMarkSymbolsKey || equityLiveEnabled) return;
    let attempts = 0;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      attempts += 1;
      if (attempts > PENDING_MARK_RECOVERY_MAX_ATTEMPTS) {
        window.clearInterval(id);
        return;
      }
      refreshEagerMarksNow();
    }, PENDING_MARK_RECOVERY_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [pendingMarkSymbolsKey, equityLiveEnabled, expectedEquitySessionYmd, refreshEagerMarksNow]);
  useEffect(() => {
    const onVisible = () => {
      if (document.hidden) return;
      if (Date.now() - lastQuoteRefreshAtRef.current < PORTFOLIO_QUOTE_SESSION_TTL_MS) return;
      refreshEagerMarksNow();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refreshEagerMarksNow]);

  /** Continuous-price ledger repair (strip auto CA splits / reverse as-traded heals). Silent. */
  const stockSplitsFpRef = useRef(new Map<string, string>());
  const stockSplitsInFlightRef = useRef(new Set<string>());
  const demoDividendsAppliedRef = useRef(new Set<string>());

  /** Demo-only: seed cash dividends into the ledger so Transactions + value include income. */
  const ensureDemoDividendsForPortfolio = useCallback(
    async (portfolioId: string, txsOverride?: PortfolioTransaction[]) => {
      const port = portfolios.find((x) => x.id === portfolioId);
      if (!port || !portfolioIsDemo(port)) return;
      if (demoDividendsAppliedRef.current.has(portfolioId)) return;

      const txs = txsOverride ?? transactionsByPortfolioId[portfolioId] ?? [];
      // Wait until ledger is present (hydrate can land demo before txs).
      if (txs.length === 0) return;

      const next = ensureDemoDividendTransactions(portfolioId, txs);
      if (next) {
        demoDividendsAppliedRef.current.add(portfolioId);
        setPortfolioTransactions(portfolioId, next);
        const rebuilt = replayTradeTransactionsToHoldings(next);
        const quoted = await refreshHoldingMarketPrices(rebuilt);
        setPortfolioHoldings(portfolioId, quoted);
        return;
      }

      // Already has dividends (or none owed) — don't keep retrying every render.
      demoDividendsAppliedRef.current.add(portfolioId);
    },
    [portfolios, transactionsByPortfolioId, setPortfolioTransactions, setPortfolioHoldings],
  );

  const ledgerTxFingerprint = useCallback((txs: readonly PortfolioTransaction[]) => {
    return txs
      .map((t) => `${t.id}|${t.date}|${t.operation}|${t.symbol}|${t.shares}|${t.price}|${t.sum}`)
      .join(";");
  }, []);

  const syncStockSplitsForPortfolio = useCallback(
    async (portfolioId: string, txsOverride?: PortfolioTransaction[]) => {
      const port = portfolios.find((x) => x.id === portfolioId);
      if (!port || portfolioIsCombined(port) || port.snaptrade) return;
      if (stockSplitsInFlightRef.current.has(portfolioId)) return;

      const txs = txsOverride ?? transactionsByPortfolioId[portfolioId] ?? [];
      if (!txs.some((t) => t.kind === "trade")) return;

      const fp = `continuous-v3|${ledgerTxFingerprint(txs)}`;
      if (stockSplitsFpRef.current.get(portfolioId) === fp) return;
      if (isStockSplitsHealFingerprintChecked(portfolioId, fp)) {
        stockSplitsFpRef.current.set(portfolioId, fp);
        return;
      }

      stockSplitsInFlightRef.current.add(portfolioId);
      try {
        const res = await fetch("/api/portfolio/stock-splits", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ portfolioId, transactions: txs }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          transactions?: PortfolioTransaction[];
          pricesHealed?: number;
          pricesRestored?: number;
          splitsRemoved?: number;
        };
        const pricesRestored =
          typeof data.pricesRestored === "number" ? data.pricesRestored
          : typeof data.pricesHealed === "number" ? data.pricesHealed
          : 0;
        const splitsRemoved = typeof data.splitsRemoved === "number" ? data.splitsRemoved : 0;
        const nextRaw =
          Array.isArray(data.transactions) && data.transactions.length > 0
            ? data.transactions
            : txs;

        // No repair needed — remember this ledger shape so we don't poll again every effect.
        if (pricesRestored === 0 && splitsRemoved === 0) {
          stockSplitsFpRef.current.set(portfolioId, fp);
          markStockSplitsHealFingerprintChecked(portfolioId, fp);
          return;
        }

        // Bypass strict mutation validation (orphan sells etc. already in display ledger).
        const tagged = tagLegacyAnomalySells(nextRaw, portfolioId);
        const { transactions: migrated } = migratePortfolioTransactionSequences(tagged.transactions);
        const migratedFp = `continuous-v3|${ledgerTxFingerprint(migrated)}`;
        stockSplitsFpRef.current.set(portfolioId, migratedFp);
        markStockSplitsHealFingerprintChecked(portfolioId, migratedFp);
        setTransactionsByPortfolioId((prev) => ({ ...prev, [portfolioId]: migrated }));
        const rebuilt = replayTradeTransactionsToHoldings(migrated);
        const quoted = await refreshHoldingMarketPrices(rebuilt);
        setPortfolioHoldings(portfolioId, quoted);
      } catch {
        /* non-fatal */
      } finally {
        stockSplitsInFlightRef.current.delete(portfolioId);
      }
    },
    [portfolios, transactionsByPortfolioId, ledgerTxFingerprint, setPortfolioHoldings],
  );

  /**
   * Replace outdated demo ledgers (e.g. NFLX as-traded seed prices / partial adj-heal)
   * with the current continuous-scale seed, keeping the same portfolio id.
   */
  const reseedDemoLedgerIfNeeded = useCallback(
    (portfolioId: string): boolean => {
      const port = portfolios.find((x) => x.id === portfolioId);
      if (!port || !portfolioIsDemo(port)) return false;
      if (demoReseedDoneRef.current.has(portfolioId)) return false;

      const txs = transactionsByPortfolioId[portfolioId] ?? [];
      if (txs.length === 0) return false;
      if (!demoLedgerNeedsReseed(txs)) {
        demoReseedDoneRef.current.add(portfolioId);
        return false;
      }

      demoReseedDoneRef.current.add(portfolioId);
      const seed = buildDemoPortfolioSeed(portfolioId);
      setPortfolioHoldings(portfolioId, seed.holdings);
      setPortfolioTransactions(portfolioId, seed.transactions);
      demoDividendsAppliedRef.current.add(portfolioId);
      // Clear split-sync fingerprint so continuous repair runs on the new ledger.
      stockSplitsFpRef.current.delete(portfolioId);
      runHoldingsQuoteRefresh({ [portfolioId]: seed.holdings });
      void syncStockSplitsForPortfolio(portfolioId, seed.transactions);
      return true;
    },
    [
      portfolios,
      transactionsByPortfolioId,
      setPortfolioHoldings,
      setPortfolioTransactions,
      runHoldingsQuoteRefresh,
      syncStockSplitsForPortfolio,
    ],
  );

  useEffect(() => {
    if (!workspaceHydrated && !portfolioBootstrapFromLocal) return;
    if (!portfolioPathnameAllowsStockSplitsHeal(pathname)) return;
    for (const p of portfolios) {
      if (portfolioIsDemo(p)) {
        if (reseedDemoLedgerIfNeeded(p.id)) continue;
        void ensureDemoDividendsForPortfolio(p.id);
      }
      if (portfolioIsCombined(p) || p.snaptrade) continue;
      void syncStockSplitsForPortfolio(p.id);
    }
  }, [
    workspaceHydrated,
    portfolioBootstrapFromLocal,
    pathname,
    portfolios,
    transactionsByPortfolioId,
    syncStockSplitsForPortfolio,
    ensureDemoDividendsForPortfolio,
    reseedDemoLedgerIfNeeded,
  ]);

  const openTryDemoPortfolio = useCallback(() => {
    userRemovedDemoRef.current = false;
    freeDemoAutoSeedAttemptedRef.current = true;

    const existing = portfolios.find((p) => portfolioIsDemo(p));
    if (existing) {
      setSelectedPortfolioId(existing.id);
      ensureDemoPortfolioGoal(existing.id);
      if (!reseedDemoLedgerIfNeeded(existing.id)) {
        // Seed marks are historic fill prices — always re-mark to market when focusing demo.
        runHoldingsQuoteRefresh({
          [existing.id]: holdingsByPortfolioId[existing.id] ?? [],
        });
        void ensureDemoDividendsForPortfolio(existing.id);
        void syncStockSplitsForPortfolio(existing.id);
      }
      toast.message("Demo portfolio is already in your list.");
      return;
    }

    // Add back the single allowed demo book (keep the current empty portfolio as-is).
    const seed = buildDemoPortfolioSeed();
    setPortfolios((prev) => [...prev.filter((p) => !portfolioIsDemo(p)), seed.portfolio]);
    setPortfolioHoldings(seed.portfolio.id, seed.holdings);
    setPortfolioTransactions(seed.portfolio.id, seed.transactions);
    ensureDemoPortfolioGoal(seed.portfolio.id);
    setSelectedPortfolioId(seed.portfolio.id);
    demoDividendsAppliedRef.current.add(seed.portfolio.id);
    // Holdings are provisionally last-fill (early 2023) until live quotes / split sync land.
    runHoldingsQuoteRefresh({ [seed.portfolio.id]: seed.holdings });
    void syncStockSplitsForPortfolio(seed.portfolio.id, seed.transactions);
    toast.success("Finsepa Demo added");
  }, [
    portfolios,
    holdingsByPortfolioId,
    setSelectedPortfolioId,
    setPortfolioHoldings,
    setPortfolioTransactions,
    runHoldingsQuoteRefresh,
    syncStockSplitsForPortfolio,
    ensureDemoDividendsForPortfolio,
    reseedDemoLedgerIfNeeded,
    ensureDemoPortfolioGoal,
  ]);

  /**
   * Free: seed a Demo sample book on first hydrate (does not count toward the 1 manual slot).
   * If the user deletes Demo, do not force it back — empty-setup offers a Demo tile instead.
   */
  useEffect(() => {
    if (!workspaceHydrated) return;
    if (plan?.isFree !== true) return;
    if (!plan.selectionReady) return;

    const existingDemo = portfolios.find((p) => portfolioIsDemo(p));
    if (existingDemo) {
      freeDemoAutoSeedAttemptedRef.current = true;
      userRemovedDemoRef.current = false;
      reseedDemoLedgerIfNeeded(existingDemo.id);
      ensureDemoPortfolioGoal(existingDemo.id);
      const hasManual = portfolios.some((p) => isManualPortfolioForFreeQuota(p));
      const selected = portfolios.find((p) => p.id === selectedPortfolioId);
      // Free with Demo only — keep Demo selected (don't force off a real manual book).
      if (!hasManual && (!selected || !portfolioIsDemo(selected))) {
        if (selectedPortfolioId !== existingDemo.id) {
          setSelectedPortfolioId(existingDemo.id);
        }
      }
      return;
    }

    if (userRemovedDemoRef.current) return;
    if (freeDemoAutoSeedAttemptedRef.current) return;
    freeDemoAutoSeedAttemptedRef.current = true;

    const seed = buildDemoPortfolioSeed();
    const emptyPlaceholderIds = new Set(
      portfolios
        .filter((p) => {
          if (!isManualPortfolioForFreeQuota(p)) return false;
          const txs = transactionsByPortfolioId[p.id] ?? [];
          const holds = holdingsByPortfolioId[p.id] ?? [];
          return txs.length === 0 && holds.length === 0;
        })
        .map((p) => p.id),
    );

    setPortfolios((prev) => [
      ...prev.filter((p) => !emptyPlaceholderIds.has(p.id)),
      seed.portfolio,
    ]);
    setHoldingsByPortfolioId((prev) => {
      const next = { ...prev };
      for (const id of emptyPlaceholderIds) delete next[id];
      next[seed.portfolio.id] = seed.holdings;
      return next;
    });
    setTransactionsByPortfolioId((prev) => {
      const next = { ...prev };
      for (const id of emptyPlaceholderIds) delete next[id];
      next[seed.portfolio.id] = seed.transactions;
      return next;
    });
    ensureDemoPortfolioGoal(seed.portfolio.id);
    demoDividendsAppliedRef.current.add(seed.portfolio.id);
    setSelectedPortfolioId(seed.portfolio.id);
    runHoldingsQuoteRefresh({ [seed.portfolio.id]: seed.holdings });
    void syncStockSplitsForPortfolio(seed.portfolio.id, seed.transactions);
  }, [
    workspaceHydrated,
    plan?.isFree,
    plan?.selectionReady,
    portfolios,
    selectedPortfolioId,
    holdingsByPortfolioId,
    transactionsByPortfolioId,
    setSelectedPortfolioId,
    runHoldingsQuoteRefresh,
    syncStockSplitsForPortfolio,
    reseedDemoLedgerIfNeeded,
    ensureDemoPortfolioGoal,
  ]);

  const openEditTransaction = useCallback(
    (t: PortfolioTransaction) => {
      const p = portfolios.find((x) => x.id === selectedPortfolioId);
      if (p?.kind === "combined") return;
      if (isSnaptradeBrokerRow(t)) {
        toast.error("This transaction is read-only", {
          description: "Rows imported from your broker are read-only and managed by sync.",
        });
        return;
      }
      setSelectedPortfolioId(t.portfolioId);
      setEditTransaction(t);
    },
    [portfolios, selectedPortfolioId],
  );

  const closeEditTransaction = useCallback(() => {
    setEditTransaction(null);
  }, []);

  const removePortfolioTransactions = useCallback(
    async (portfolioId: string, ids: ReadonlySet<string>) => {
      if (ids.size === 0) return;
      const port = portfolios.find((x) => x.id === portfolioId);
      if (port?.kind === "combined") return;
      const list = transactionsByPortfolioId[portfolioId] ?? [];
      const targeted = list.filter((x) => ids.has(x.id));
      if (targeted.some((x) => isSnaptradeBrokerRow(x))) {
        toast.error("Imported transactions can't be deleted", {
          description: "Broker imports are managed by sync.",
        });
        return;
      }
      const next = list.filter((x) => !ids.has(x.id));
      const validation = validatePortfolioLedgerMutation(portfolioId, next);
      if (!validation.ok) {
        const first = validation.errors[0];
        toast.error("Delete rejected", {
          description: first?.message ?? "Removing this transaction would invalidate a later sell.",
        });
        return;
      }
      setPortfolioTransactions(portfolioId, next);
      setEditTransaction((cur) => (cur && ids.has(cur.id) ? null : cur));
      const rebuilt = replayTradeTransactionsToHoldings(next);
      const quoted = await refreshHoldingMarketPrices(rebuilt);
      setPortfolioHoldings(portfolioId, quoted);
    },
    [portfolios, setPortfolioHoldings, setPortfolioTransactions, transactionsByPortfolioId],
  );

  const removePortfolioTransaction = useCallback(
    async (t: PortfolioTransaction) => {
      const view = portfolios.find((x) => x.id === selectedPortfolioId);
      if (view?.kind === "combined") return;
      await removePortfolioTransactions(t.portfolioId, new Set([t.id]));
    },
    [portfolios, selectedPortfolioId, removePortfolioTransactions],
  );

  const restorePortfolioTransaction = useCallback(
    async (t: PortfolioTransaction) => {
      const view = portfolios.find((x) => x.id === selectedPortfolioId);
      if (view?.kind === "combined") return;
      const pid = t.portfolioId;
      const list = transactionsByPortfolioId[pid] ?? [];
      if (list.some((x) => x.id === t.id)) return;
      const next = [...list, t].sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        return 0;
      });
      setPortfolioTransactions(pid, next);
      const rebuilt = replayTradeTransactionsToHoldings(next);
      const quoted = await refreshHoldingMarketPrices(rebuilt);
      setPortfolioHoldings(pid, quoted);
    },
    [portfolios, selectedPortfolioId, setPortfolioHoldings, setPortfolioTransactions, transactionsByPortfolioId],
  );

  const openEditPortfolio = useCallback(
    (id: string) => {
      if (plan?.isFree && !isFreePortfolioAccessible(id)) {
        const entry = portfolios.find((p) => p.id === id);
        if (entry && portfolioIsCombined(entry)) {
          toastProUpgrade({
            title: "Pro feature",
            description: "Combined portfolios are available on Pro only.",
            onUpgrade: openUpgradePlans,
          });
          return;
        }
        toastProUpgrade({
          title: "Portfolio locked",
          description: "This portfolio is locked on Free. Upgrade to Pro to edit it.",
          onUpgrade: openUpgradePlans,
        });
        return;
      }
      setCreatePortfolioOpen(false);
      setCreateCombinedOpen(false);
      setEditPortfolioId(id);
      setEditPortfolioOpen(true);
    },
    [plan, isFreePortfolioAccessible, portfolios, openUpgradePlans],
  );

  const openDeletePortfolio = useCallback((id: string) => {
    setEditPortfolioOpen(false);
    setEditPortfolioId(null);
    setDeletePortfolioConfirmId(id);
  }, []);

  const openCreatePortfolio = useCallback(() => {
    if (plan?.isFree && !plan.canCreatePortfolio) {
      openUpgradePlans();
      return;
    }
    setEditPortfolioOpen(false);
    setEditPortfolioId(null);
    setCreateCombinedOpen(false);
    setCreatePortfolioOpen(true);
  }, [plan, openUpgradePlans]);

  const openCreateCombinedPortfolio = useCallback(() => {
    if (plan && !plan.canCreateCombinedPortfolio) {
      openUpgradePlans();
      return;
    }
    setEditPortfolioOpen(false);
    setEditPortfolioId(null);
    setCreatePortfolioOpen(false);
    setConnectBrokerageOpen(false);
    setCreateCombinedOpen(true);
  }, [plan, openUpgradePlans]);

  const openConnectBrokerage = useCallback(() => {
    if (plan && !plan.canConnectBrokerage) {
      openUpgradePlans();
      return;
    }
    setEditPortfolioOpen(false);
    setEditPortfolioId(null);
    setCreatePortfolioOpen(false);
    setCreateCombinedOpen(false);
    setConnectBrokerageOpen(true);
  }, [plan, openUpgradePlans]);

  const openSnaptradeSyncModal = useCallback(
    (portfolioId: string) => {
      if (plan && !plan.canConnectBrokerage) {
        toastProUpgrade({
          title: "Pro feature",
          description: "Brokerage sync requires Pro. Upgrade to reconnect and sync.",
          onUpgrade: openUpgradePlans,
        });
        return;
      }
      setSnaptradeSyncPortfolioId(portfolioId);
    },
    [plan, openUpgradePlans],
  );

  const closeSnaptradeSyncModal = useCallback(() => {
    if (snaptradeSyncUpdating) return;
    setSnaptradeSyncPortfolioId(null);
  }, [snaptradeSyncUpdating]);

  type SnapTradeSyncApiResponse = {
    error?: string;
    authorizationId?: string;
    brokerageName?: string | null;
    brokerageSlug?: string | null;
    brokerageLogoUrl?: string | null;
    isRealTimeConnection?: boolean;
    accountIds?: string[];
    transactions?: Omit<PortfolioTransaction, "id" | "portfolioId">[];
    warnings?: Array<{ code?: string; message?: string }>;
    reconciliation?: unknown;
    brokerMarks?: Record<string, number>;
  };

  const applySnapTradeSyncToPortfolio = useCallback(
    async (
      portfolioId: string,
      authorizationId: string,
      data: SnapTradeSyncApiResponse,
      options?: { updateFromYmd?: string | null; existingTransactions?: PortfolioTransaction[] },
    ) => {
      const draftTxs = Array.isArray(data.transactions) ? data.transactions : [];
      // Broker draft rows carry SnapTrade provenance from the server; stamp local ids + portfolio.
      const incoming: PortfolioTransaction[] = draftTxs.map((row) => ({
        ...row,
        id: newTransactionRowId(),
        portfolioId,
      }));

      const updateFrom = options?.updateFromYmd ?? null;
      // Normalize provenance (missing source ⇒ MANUAL) BEFORE the safe merge.
      const existing = normalizeTransactionsProvenance(options?.existingTransactions ?? []);

      // Phase 5B: safe merge. Full history ("first transaction") replaces stale broker rows;
      // incremental Update-from only upserts/adds in-window rows and preserves the rest.
      const { transactions } = mergeSnaptradeSyncSafe({
        existing,
        incoming,
        updateFromYmd: updateFrom,
        replaceMissingBrokerRows: updateFrom == null,
      });

      setPortfolioTransactions(portfolioId, transactions);
      const rebuilt = replayTradeTransactionsToHoldings(transactions);
      // Live EODHD/Tiingo marks win; broker marks only fill gaps (delayed/stale SnapTrade
      // prints were understating open P&L vs the stock page).
      const quoted = await refreshHoldingMarketPrices(rebuilt, data.brokerMarks);
      setPortfolioHoldings(portfolioId, quoted);

      setPortfolios((prev) =>
        prev.map((p) =>
          p.id !== portfolioId ?
            p
          : {
              ...p,
              snaptrade: {
                authorizationId: data.authorizationId ?? authorizationId,
                accountIds: Array.isArray(data.accountIds) ? data.accountIds : (p.snaptrade?.accountIds ?? []),
                brokerageName: data.brokerageName ?? p.snaptrade?.brokerageName ?? null,
                brokerageSlug: data.brokerageSlug ?? p.snaptrade?.brokerageSlug ?? null,
                brokerageLogoUrl: data.brokerageLogoUrl ?? p.snaptrade?.brokerageLogoUrl ?? null,
                isRealTimeConnection:
                  data.isRealTimeConnection === true ?
                    true
                  : data.isRealTimeConnection === false ?
                    false
                  : (p.snaptrade?.isRealTimeConnection ?? false),
                syncedAt: new Date().toISOString(),
                ...(p.snaptrade?.syncSettings ? { syncSettings: p.snaptrade.syncSettings } : {}),
              },
            },
        ),
      );

      return { quoted, transactions, warnings: data.warnings ?? [] };
    },
    [setPortfolioHoldings, setPortfolioTransactions],
  );

  const resyncLinkedPortfolio = useCallback(
    async (
      portfolioId: string,
      options?: { silent?: boolean; updateFromYmd?: string | null; authorizationIdOverride?: string },
    ) => {
      if (plan && !plan.canConnectBrokerage) {
        if (options?.silent !== true) {
          toastProUpgrade({
            title: "Pro feature",
            description: "Brokerage sync requires Pro. Upgrade to reconnect and sync.",
            onUpgrade: openUpgradePlans,
          });
        }
        return;
      }
      const portfolio = portfolios.find((p) => p.id === portfolioId);
      const authorizationId =
        options?.authorizationIdOverride?.trim() ||
        (portfolio?.snaptrade?.offline ? "" : portfolio?.snaptrade?.authorizationId?.trim()) ||
        "";
      if (!portfolio || !authorizationId || authorizationId === "offline") {
        if (options?.silent !== true) {
          toastProUpgrade({
            title: "Pro feature",
            description: "Reconnect this brokerage on Pro to sync again.",
            onUpgrade: openUpgradePlans,
          });
        }
        return;
      }

      const syncSettings = DEFAULT_PORTFOLIO_SNAPTRADE_SYNC_SETTINGS;
      const existingTransactions = transactionsByPortfolioId[portfolioId] ?? [];
      const updateFromYmd =
        options?.updateFromYmd !== undefined ?
          options.updateFromYmd
        : defaultSnaptradeUpdateFromYmd(existingTransactions);
      const silent = options?.silent === true;
      const toastId = silent ? undefined : toast.loading("Syncing brokerage…");
      try {
        const res = await fetch("/api/snaptrade/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ authorizationId, syncSettings, updateFromYmd }),
        });
        const data = (await res.json()) as SnapTradeSyncApiResponse;
        if (!res.ok) {
          throw new Error(data.error ?? "Failed to sync brokerage.");
        }

        const { quoted, transactions, warnings } = await applySnapTradeSyncToPortfolio(
          portfolioId,
          authorizationId,
          data,
          { updateFromYmd, existingTransactions },
        );

        if (!silent) {
          const isRealTime = data.isRealTimeConnection === true;
          const mismatchWarnings = warnings.filter(
            (w) =>
              w.code === "CASH_MISMATCH" ||
              w.code === "POSITION_MISMATCH" ||
              w.code === "CASH_BRIDGE" ||
              w.code === "POSITION_BRIDGE" ||
              w.code === "HISTORY_INCOMPLETE",
          );
          const warningLine =
            mismatchWarnings.length > 0 ?
              mismatchWarnings
                .slice(0, 2)
                .map((w) => w.message)
                .filter(Boolean)
                .join(" ")
            : null;
          toast.success(`"${portfolio.name}" synced from ${data.brokerageName ?? "brokerage"}.`, {
            id: toastId,
            description:
              warningLine ?
                warningLine
              : isRealTime ? "Holdings and cash updated."
              : "Used daily brokerage cache (no extra refresh charge). Data may be up to 24h old.",
          });
        }

        if (portfolio.privacy === "public") {
          void putPublicPortfolioListingRequest({
            portfolioId,
            publish: true,
            displayName: portfolio.name,
            metrics: metricsForPublicListing(quoted, transactions),
          }).then((r) => {
            if (r.ok) dispatchPublicListingsChanged();
          });
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : "Failed to sync brokerage.";
        if (!silent) {
          toast.error(message, { id: toastId });
        }
        throw e;
      }
    },
    [
      applySnapTradeSyncToPortfolio,
      metricsForPublicListing,
      openUpgradePlans,
      plan,
      portfolios,
      transactionsByPortfolioId,
    ],
  );

  const autoSyncInFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const MS_DAY = 24 * 60 * 60 * 1000;
    const now = Date.now();
    if (plan && !plan.canConnectBrokerage) return;

    for (const portfolio of portfolios) {
      if (!portfolioIsLiveBrokerage(portfolio)) continue;
      const authorizationId = portfolio.snaptrade?.authorizationId;
      if (!authorizationId) continue;

      const syncedAtMs = Date.parse(portfolio.snaptrade?.syncedAt ?? "");
      if (!Number.isFinite(syncedAtMs) || now - syncedAtMs < MS_DAY) continue;
      if (autoSyncInFlightRef.current.has(portfolio.id)) continue;

      autoSyncInFlightRef.current.add(portfolio.id);
      void resyncLinkedPortfolio(portfolio.id, { silent: true })
        .catch(() => {
          /* toast shown in resyncLinkedPortfolio */
        })
        .finally(() => {
          autoSyncInFlightRef.current.delete(portfolio.id);
        });
    }
  }, [portfolios, resyncLinkedPortfolio, plan]);

  const planIsFree = plan?.isFree === true;
  const planSelectionReady = plan?.selectionReady === true;

  const freeBrokerageDemoteInFlightRef = useRef(false);
  const freeBrokerageDemoteNotifiedRef = useRef(false);

  // Free: snapshot brokerage portfolios as offline read-only and disconnect SnapTrade (per-connection cost).
  useEffect(() => {
    if (!planIsFree || !planSelectionReady || !workspaceHydrated) return;
    if (freeBrokerageDemoteInFlightRef.current) return;

    const liveAuthIds = new Set<string>();
    for (const p of portfolios) {
      if (!portfolioIsLiveBrokerage(p)) continue;
      const id = p.snaptrade?.authorizationId?.trim();
      if (id && id !== "offline") liveAuthIds.add(id);
    }
    if (liveAuthIds.size === 0) return;

    freeBrokerageDemoteInFlightRef.current = true;
    const offlineAt = new Date().toISOString();

    setPortfolios((prev) =>
      prev.map((p) => {
        if (!portfolioIsLiveBrokerage(p) || !p.snaptrade) return p;
        return {
          ...p,
          snaptrade: {
            ...p.snaptrade,
            // Drop live auth id after disconnect so we never hit SnapTrade with a dead link.
            authorizationId: "offline",
            offline: true,
            offlineAt,
          },
        };
      }),
    );

    void (async () => {
      await Promise.all(
        [...liveAuthIds].map(async (authorizationId) => {
          try {
            await fetch(`/api/snaptrade/connections/${encodeURIComponent(authorizationId)}`, {
              method: "DELETE",
            });
          } catch {
            /* best-effort disconnect */
          }
        }),
      );
      if (!freeBrokerageDemoteNotifiedRef.current) {
        freeBrokerageDemoteNotifiedRef.current = true;
        toast.message("Brokerage connection paused on Free.", {
          description: "Portfolios stay as offline copies. Upgrade to Pro to reconnect and sync.",
        });
      }
      freeBrokerageDemoteInFlightRef.current = false;
    })();
  }, [planIsFree, planSelectionReady, portfolios, workspaceHydrated]);

  const finalizeConnectBrokerage = useCallback(
    async ({ name, privacy, authorizationId, reconnectPortfolioId }: ConnectBrokerageCompletePayload) => {
      const t = name.trim();
      if (!t) return;

      // ── Reconnect / first-link into an existing portfolio (keeps id, name, privacy). ──
      const reconnectTarget = reconnectPortfolioId
        ? portfolios.find((p) => p.id === reconnectPortfolioId)
        : undefined;

      // One live SnapTrade connection per portfolio — never swap in a second brokerage.
      if (reconnectTarget && portfolioIsLiveBrokerage(reconnectTarget)) {
        const existingAuth = reconnectTarget.snaptrade?.authorizationId?.trim() || "";
        const nextAuth = authorizationId.trim();
        if (existingAuth && nextAuth && existingAuth !== nextAuth && existingAuth !== "offline") {
          const broker = reconnectTarget.snaptrade?.brokerageName?.trim() || "a brokerage";
          toast.error("Already connected", {
            description: `This portfolio is already linked to ${broker}. Create a new portfolio to connect another brokerage.`,
          });
          return;
        }
        await resyncLinkedPortfolio(reconnectTarget.id, {
          updateFromYmd: null,
          authorizationIdOverride: authorizationId,
        });
        return;
      }

      if (reconnectTarget?.snaptrade) {
        await resyncLinkedPortfolio(reconnectTarget.id, {
          updateFromYmd: null,
          authorizationIdOverride: authorizationId,
        });
        return;
      }

      const toastId = toast.loading("Syncing brokerage…");
      try {
        const res = await fetch("/api/snaptrade/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            authorizationId,
            syncSettings: DEFAULT_PORTFOLIO_SNAPTRADE_SYNC_SETTINGS,
          }),
        });
        const data = (await res.json()) as SnapTradeSyncApiResponse;
        if (!res.ok) {
          throw new Error(data.error ?? "Failed to sync brokerage.");
        }

        const attachExisting = reconnectTarget && !reconnectTarget.snaptrade;
        const portfolioId = attachExisting ? reconnectTarget.id : newPortfolioId();
        const displayName = attachExisting ? reconnectTarget.name : t;
        const displayPrivacy = attachExisting ? reconnectTarget.privacy : privacy;

        if (attachExisting) {
          setPortfolios((prev) =>
            prev.map((p) =>
              p.id !== portfolioId
                ? p
                : {
                    ...p,
                    snaptrade: {
                      authorizationId: data.authorizationId ?? authorizationId,
                      accountIds: Array.isArray(data.accountIds) ? data.accountIds : [],
                      brokerageName: data.brokerageName ?? null,
                      brokerageSlug: data.brokerageSlug ?? null,
                      brokerageLogoUrl: data.brokerageLogoUrl ?? null,
                      isRealTimeConnection: data.isRealTimeConnection === true,
                      syncedAt: new Date().toISOString(),
                      syncSettings: { ...DEFAULT_PORTFOLIO_SNAPTRADE_SYNC_SETTINGS },
                    },
                  },
            ),
          );
        } else {
          setPortfolios((prev) => [
            ...prev,
            {
              id: portfolioId,
              name: displayName,
              privacy: displayPrivacy,
              snaptrade: {
                authorizationId: data.authorizationId ?? authorizationId,
                accountIds: Array.isArray(data.accountIds) ? data.accountIds : [],
                brokerageName: data.brokerageName ?? null,
                brokerageSlug: data.brokerageSlug ?? null,
                brokerageLogoUrl: data.brokerageLogoUrl ?? null,
                isRealTimeConnection: data.isRealTimeConnection === true,
                syncedAt: new Date().toISOString(),
                syncSettings: { ...DEFAULT_PORTFOLIO_SNAPTRADE_SYNC_SETTINGS },
              },
            },
          ]);
        }

        const { quoted, transactions } = await applySnapTradeSyncToPortfolio(
          portfolioId,
          authorizationId,
          data,
        );
        if (!attachExisting) setSelectedPortfolioId(portfolioId);

        toast.success(
          <span>
            Portfolio{" "}
            <a href={`/home/${portfolioId}`} className="font-semibold underline underline-offset-2">
              &ldquo;{displayName}&rdquo;
            </a>{" "}
            connected
            {data.brokerageName ? ` to ${data.brokerageName}` : ""}.
          </span>,
          { id: toastId },
        );

        if (displayPrivacy === "public") {
          void putPublicPortfolioListingRequest({
            portfolioId,
            publish: true,
            displayName,
            metrics: metricsForPublicListing(quoted, transactions),
          }).then((r) => {
            if (r.ok) dispatchPublicListingsChanged();
          });
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : "Failed to connect brokerage.";
        toast.error(message, { id: toastId });
        throw e;
      }
    },
    [
      applySnapTradeSyncToPortfolio,
      metricsForPublicListing,
      portfolios,
      resyncLinkedPortfolio,
      setSelectedPortfolioId,
    ],
  );

  const {
    portalActive: reconnectPortalActive,
    portalNode: reconnectPortalNode,
    startPortal: startReconnectPortal,
    prefetchPortal: prefetchReconnectPortal,
  } = useSnapTradeConnectPortal({
    onComplete: finalizeConnectBrokerage,
    onClose: () => {
      /* portal owns close; no modal shell for reconnect */
    },
  });

  // SnapTrade login is often 8–20s — warm the link while empty-setup is visible.
  useEffect(() => {
    if (plan && !plan.canConnectBrokerage) return;
    if (!selectedPortfolioId) return;
    const portfolioId = selectedPortfolioId;
    const p = portfolios.find((x) => x.id === portfolioId);
    if (!p || portfolioIsCombined(p) || portfolioIsDemo(p)) return;
    const txs = transactionsByPortfolioId[portfolioId] ?? [];
    if (txs.length > 0) return;
    const t = window.setTimeout(() => {
      void prefetchReconnectPortal();
    }, 300);
    return () => window.clearTimeout(t);
  }, [plan, portfolios, prefetchReconnectPortal, selectedPortfolioId, transactionsByPortfolioId]);

  const openReconnectBrokerage = useCallback(
    (portfolioId: string) => {
      if (plan && !plan.canConnectBrokerage) {
        toastProUpgrade({
          title: "Pro feature",
          description: "Brokerage reconnection is available on Pro only.",
          onUpgrade: openUpgradePlans,
        });
        return;
      }
      const p = portfolios.find((x) => x.id === portfolioId);
      if (!p?.snaptrade) return;
      if (portfolioIsLiveBrokerage(p)) {
        const broker = p.snaptrade.brokerageName?.trim() || "a brokerage";
        toast.error("Already connected", {
          description: `This portfolio is already linked to ${broker}. Create a new portfolio to connect another brokerage.`,
        });
        return;
      }
      void startReconnectPortal({
        name: p.name,
        privacy: p.privacy,
        reconnectPortfolioId: p.id,
      });
    },
    [openUpgradePlans, plan, portfolios, startReconnectPortal],
  );

  const syncOrphanedBrokerageToPortfolio = useCallback(
    async (portfolioId: string, authorizationId: string) => {
      const p = portfolios.find((x) => x.id === portfolioId);
      if (!p) return;
      if (portfolioIsBrokerageOrigin(p)) {
        const broker = p.snaptrade?.brokerageName?.trim() || "a brokerage";
        toast.error("Already connected", {
          description: `This portfolio is already linked to ${broker}. Create a new portfolio to connect another brokerage.`,
        });
        return;
      }
      await finalizeConnectBrokerage({
        name: p.name,
        privacy: p.privacy,
        authorizationId,
        reconnectPortfolioId: portfolioId,
      });
    },
    [finalizeConnectBrokerage, portfolios],
  );

  /** Empty setup: SnapTrade picker for the selected portfolio (skip name/privacy). */
  const openConnectBrokerageToSelected = useCallback(async () => {
    if (plan && !plan.canConnectBrokerage) {
      openUpgradePlans();
      return;
    }
    const p = portfolios.find((x) => x.id === selectedPortfolioId);
    if (!p || portfolioIsCombined(p) || portfolioIsDemo(p)) {
      openConnectBrokerage();
      return;
    }
    if (portfolioIsLiveBrokerage(p)) {
      const broker = p.snaptrade?.brokerageName?.trim() || "a brokerage";
      toast.error("Already connected", {
        description: `This portfolio is already linked to ${broker}. Create a new portfolio to connect another brokerage.`,
      });
      return;
    }
    if (portfolioIsBrokerageOrigin(p) && !portfolioIsOfflineBrokerage(p)) {
      // Defensive: treat any non-offline snaptrade link as occupied.
      const broker = p.snaptrade?.brokerageName?.trim() || "a brokerage";
      toast.error("Already connected", {
        description: `This portfolio is already linked to ${broker}. Create a new portfolio to connect another brokerage.`,
      });
      return;
    }
    if (selectedPortfolioReadOnly && !p.snaptrade?.offline) {
      toast.error("This portfolio is read-only.", {
        description: "Create a new portfolio or unlock editing before connecting a brokerage.",
      });
      return;
    }
    setEditPortfolioOpen(false);
    setEditPortfolioId(null);
    setCreatePortfolioOpen(false);
    setCreateCombinedOpen(false);
    setConnectBrokerageOpen(false);
    void startReconnectPortal({
      name: p.name,
      privacy: p.privacy,
      reconnectPortfolioId: p.id,
    });
  }, [
    openConnectBrokerage,
    openUpgradePlans,
    plan,
    portfolios,
    selectedPortfolioId,
    selectedPortfolioReadOnly,
    startReconnectPortal,
  ]);

  const openNewTransaction = useCallback(() => {
    const p = portfolios.find((x) => x.id === selectedPortfolioId);
    if (p?.kind === "combined") return;
    if (selectedPortfolioReadOnly) {
      if (p?.snaptrade) {
        if (plan?.canConnectBrokerage && selectedPortfolioId) {
          toast.error("Reconnect brokerage", {
            description: "Reconnect this brokerage to edit holdings and cash.",
          });
          openReconnectBrokerage(selectedPortfolioId);
        } else {
          toastProUpgrade({
            title: "Portfolio read-only",
            description:
              "This brokerage portfolio is read-only on Free. Upgrade to Pro to reconnect and edit.",
            onUpgrade: openUpgradePlans,
          });
        }
        return;
      }
      toast.error("Portfolio read-only", {
        description: "This portfolio is read-only.",
      });
      return;
    }
    setNewTransactionPreset(null);
    setNewTransactionOpen(true);
  }, [
    openReconnectBrokerage,
    openUpgradePlans,
    plan?.canConnectBrokerage,
    portfolios,
    selectedPortfolioId,
    selectedPortfolioReadOnly,
  ]);
  const openNewTransactionWithPreset = useCallback(
    (pick: CompanyPick) => {
      const p = portfolios.find((x) => x.id === selectedPortfolioId);
      if (p?.kind === "combined") return;
      if (selectedPortfolioReadOnly) {
        if (p?.snaptrade) {
          if (plan?.canConnectBrokerage && selectedPortfolioId) {
            toast.error("Reconnect brokerage", {
              description: "Reconnect this brokerage to edit holdings and cash.",
            });
            openReconnectBrokerage(selectedPortfolioId);
          } else {
            toastProUpgrade({
              title: "Portfolio read-only",
              description:
                "This brokerage portfolio is read-only on Free. Upgrade to Pro to reconnect and edit.",
              onUpgrade: openUpgradePlans,
            });
          }
          return;
        }
        toast.error("Portfolio read-only", {
        description: "This portfolio is read-only.",
      });
        return;
      }
      setNewTransactionPreset(pick);
      setNewTransactionOpen(true);
    },
    [
      openReconnectBrokerage,
      openUpgradePlans,
      plan?.canConnectBrokerage,
      portfolios,
      selectedPortfolioId,
      selectedPortfolioReadOnly,
    ],
  );
  const closeNewTransaction = useCallback(() => {
    setNewTransactionOpen(false);
    setNewTransactionPreset(null);
  }, []);
  const openAddCash = useCallback(() => {
    const p = portfolios.find((x) => x.id === selectedPortfolioId);
    if (p?.kind === "combined") return;
    if (selectedPortfolioReadOnly) {
      if (p?.snaptrade) {
        if (plan?.canConnectBrokerage && selectedPortfolioId) {
          toast.error("Reconnect brokerage", {
            description: "Reconnect this brokerage to edit holdings and cash.",
          });
          openReconnectBrokerage(selectedPortfolioId);
        } else {
          toastProUpgrade({
            title: "Portfolio read-only",
            description:
              "This brokerage portfolio is read-only on Free. Upgrade to Pro to reconnect and edit.",
            onUpgrade: openUpgradePlans,
          });
        }
        return;
      }
      toast.error("Portfolio read-only", {
        description: "This portfolio is read-only.",
      });
      return;
    }
    setAddCashModalOpen(true);
  }, [
    openReconnectBrokerage,
    openUpgradePlans,
    plan?.canConnectBrokerage,
    portfolios,
    selectedPortfolioId,
    selectedPortfolioReadOnly,
  ]);
  const closeAddCash = useCallback(() => setAddCashModalOpen(false), []);
  const openImportTransactions = useCallback(() => {
    const p = portfolios.find((x) => x.id === selectedPortfolioId);
    if (!p || p.kind === "combined") return;
    if (selectedPortfolioReadOnly) {
      if (p.snaptrade) {
        if (plan?.canConnectBrokerage && selectedPortfolioId) {
          toast.error("Reconnect brokerage", {
            description: "Reconnect this brokerage to edit holdings and cash.",
          });
          openReconnectBrokerage(selectedPortfolioId);
        } else {
          toastProUpgrade({
            title: "Portfolio read-only",
            description:
              "This brokerage portfolio is read-only on Free. Upgrade to Pro to reconnect and edit.",
            onUpgrade: openUpgradePlans,
          });
        }
        return;
      }
      toast.error("Portfolio read-only", {
        description: "This portfolio is read-only.",
      });
      return;
    }
    setImportTransactionsOpen(true);
  }, [
    openReconnectBrokerage,
    openUpgradePlans,
    plan?.canConnectBrokerage,
    portfolios,
    selectedPortfolioId,
    selectedPortfolioReadOnly,
  ]);
  const closeImportTransactions = useCallback(() => setImportTransactionsOpen(false), []);

  const savePortfolioOrder = useCallback((order: readonly string[]) => {
    const rank = new Map(order.map((id, i) => [id, i]));
    setPortfolios((prev) =>
      prev
        .map((p, i) => ({ p, key: rank.get(p.id) ?? order.length + i }))
        .sort((a, b) => a.key - b.key)
        .map(({ p }, sortOrder): PortfolioEntry => ({ ...p, sortOrder })),
    );
  }, []);

  const updatePortfolioPrivacy = useCallback(
    (portfolioId: string, nextPrivacy: PortfolioPrivacy) => {
      const entry = portfolios.find((x) => x.id === portfolioId);
      if (!entry || entry.privacy === nextPrivacy) return;

      if (plan?.isFree && entry.snaptrade) {
        toastProUpgrade({
          title: "Portfolio offline",
          description: "This brokerage portfolio is offline on Free. Upgrade to manage it.",
          onUpgrade: openUpgradePlans,
        });
        return;
      }

      if (nextPrivacy === "public" && plan && !plan.canPublishPublicPortfolio) {
        openUpgradePlans();
        return;
      }

      setPortfolios((prev) =>
        prev.map((p) => (p.id === portfolioId ? { ...p, privacy: nextPrivacy } : p)),
      );

      const holdings = displayHoldingsByPortfolioId[portfolioId] ?? [];
      const txs = displayTransactionsByPortfolioId[portfolioId] ?? [];

      if (nextPrivacy === "public") {
        void putPublicPortfolioListingRequest({
          portfolioId,
          publish: true,
          displayName: entry.name,
          metrics: metricsForPublicListing(holdings, txs),
        }).then((r) => {
          if (r.ok) dispatchPublicListingsChanged();
        });
        toast.success("Portfolio is now public and appears on the Portfolios tab.");
      } else {
        void putPublicPortfolioListingRequest({ portfolioId, publish: false }).then((r) => {
          if (r.ok) dispatchPublicListingsChanged();
        });
        toast.success("Portfolio is now private.");
      }
    },
    [
      portfolios,
      displayHoldingsByPortfolioId,
      displayTransactionsByPortfolioId,
      metricsForPublicListing,
      plan,
      openUpgradePlans,
    ],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (createPortfolioOpen) {
        setCreatePortfolioOpen(false);
      } else if (connectBrokerageOpen) {
        setConnectBrokerageOpen(false);
      } else if (createCombinedOpen) {
        setCreateCombinedOpen(false);
      } else if (editPortfolioOpen) {
        setEditPortfolioOpen(false);
        setEditPortfolioId(null);
      } else if (snaptradeSyncPortfolioId) {
        closeSnaptradeSyncModal();
      } else if (addCashModalOpen) {
        setAddCashModalOpen(false);
      } else if (newTransactionOpen) {
        setNewTransactionOpen(false);
      } else if (editTransaction) {
        setEditTransaction(null);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [addCashModalOpen, closeSnaptradeSyncModal, connectBrokerageOpen, createCombinedOpen, createPortfolioOpen, editPortfolioOpen, editTransaction, newTransactionOpen, snaptradeSyncPortfolioId]);

  useEffect(() => {
    if (!newTransactionOpen) {
      setEditPortfolioOpen(false);
      setCreatePortfolioOpen(false);
      setCreateCombinedOpen(false);
      setEditPortfolioId(null);
    }
  }, [newTransactionOpen]);

  /** Shell / Overview unlock — ledger only; live quotes refresh in the background. */
  const portfolioDisplayReady = workspaceHydrated || portfolioBootstrapFromLocal;
  const portfolioListReady = workspaceHydrated || portfolioBootstrapFromLocal;

  const setOverLimitCounts = plan?.setOverLimitCounts;
  const freePortfolioId = plan?.freeActivePortfolioId ?? null;
  const freePortfolioLocked = plan?.selection.free_portfolio_selection_locked === true;

  useEffect(() => {
    if (!setOverLimitCounts) return;
    const freeActiveId = plan?.freeActivePortfolioId ?? null;
    const freeActiveSlotOccupied =
      freeActiveId != null &&
      portfolios.some(
        (p) =>
          p.id === freeActiveId &&
          !portfolioIsDemo(p) &&
          !portfolioIsCombined(p) &&
          !p.snaptrade,
      );
    setOverLimitCounts({
      realPortfolios: countManualPortfoliosForFreeQuota(portfolios),
      brokeragePortfolios: countBrokeragePortfolios(portfolios),
      freeActiveSlotOccupied,
    });
  }, [portfolios, setOverLimitCounts, plan?.freeActivePortfolioId]);

  // When Free with one manual portfolio, snap free-active lock (manual only). Brokerage offline is viewable.
  useEffect(() => {
    if (!planIsFree || !planSelectionReady) return;
    const manuals = portfolios.filter(
      (p) => !portfolioIsDemo(p) && !portfolioIsCombined(p) && !p.snaptrade,
    );
    if (freePortfolioLocked && freePortfolioId) {
      const locked = portfolios.find((p) => p.id === freePortfolioId);
      // Ignore a stale lock on a brokerage book (Free slot is manual only).
      if (locked && !locked.snaptrade && !portfolioIsDemo(locked) && !portfolioIsCombined(locked)) {
        // Only snap from another manual/inaccessible pick — don't force off offline brokerage.
        const selected = portfolios.find((p) => p.id === selectedPortfolioId);
        if (
          selectedPortfolioId !== freePortfolioId &&
          selected &&
          !portfolioIsDemo(selected) &&
          !selected.snaptrade
        ) {
          setSelectedPortfolioState(freePortfolioId);
          saveLastSelectedPortfolioId(userId, freePortfolioId);
          // Keep `/home/[id]` in sync — state-only snap left URL on the locked book and
          // stuck the page on the loading shell (selectedId ≠ urlId).
          if (typeof window !== "undefined") {
            const urlId = /^\/home\/([^/?#]+)/.exec(window.location.pathname)?.[1];
            if (urlId && urlId !== freePortfolioId) {
              router.replace(`/home/${freePortfolioId}`);
            }
          }
        }
        return;
      }
    }
    if (
      manuals.length === 1 &&
      selectedPortfolioId &&
      portfolioIsCombined(portfolios.find((p) => p.id === selectedPortfolioId) ?? null)
    ) {
      setSelectedPortfolioState(manuals[0]!.id);
    }
  }, [
    planIsFree,
    planSelectionReady,
    freePortfolioLocked,
    freePortfolioId,
    portfolios,
    selectedPortfolioId,
    userId,
    router,
  ]);

  // Unpublish public portfolios when Free plan (after workspace list is trustworthy).
  const unpublishOnFreeRef = useRef(false);
  useEffect(() => {
    if (!planIsFree || !planSelectionReady || !portfolioListReady || unpublishOnFreeRef.current) {
      return;
    }
    const publics = portfolios.filter((p) => p.privacy === "public" && !portfolioIsDemo(p));
    if (publics.length === 0) return;
    unpublishOnFreeRef.current = true;
    setPortfolios((prev) =>
      prev.map((p) => (p.privacy === "public" ? { ...p, privacy: "private" as const } : p)),
    );
    for (const p of publics) {
      void putPublicPortfolioListingRequest({ portfolioId: p.id, publish: false });
    }
    toast.message("Public portfolios were set private on Free.", {
      description: "Upgrade to Pro to publish again.",
    });
  }, [planIsFree, planSelectionReady, portfolioListReady, portfolios]);

  const value = useMemo(
    () => ({
      portfolios,
      selectedPortfolioId,
      setSelectedPortfolioId,
      isFreePortfolioAccessible,
      holdingsByPortfolioId: displayHoldingsByPortfolioId,
      addHolding,
      transactionsByPortfolioId: displayTransactionsByPortfolioId,
      goalByPortfolioId,
      setPortfolioGoal,
      addTransaction,
      openEditPortfolio,
      openDeletePortfolio,
      openCreatePortfolio,
      openCreateCombinedPortfolio,
      openConnectBrokerage,
      openConnectBrokerageToSelected,
      openReconnectBrokerage,
      syncOrphanedBrokerageToPortfolio,
      openTryDemoPortfolio,
      openSnaptradeSyncModal,
      resyncLinkedPortfolio,
      updatePortfolioPrivacy,
      savePortfolioOrder,
      selectedPortfolioReadOnly,
      newTransactionOpen,
      openNewTransaction,
      openNewTransactionWithPreset,
      closeNewTransaction,
      addCashModalOpen,
      openAddCash,
      closeAddCash,
      openImportTransactions,
      editTransaction,
      openEditTransaction,
      closeEditTransaction,
      setPortfolioTransactions,
      setPortfolioHoldings,
      applySymbolMarketPrices,
      ingestPortfolioMarks,
      holdingMarks,
      expectedEquitySessionYmd,
      removePortfolioTransaction,
      removePortfolioTransactions,
      restorePortfolioTransaction,
      portfolioDisplayReady,
      holdingsLiveMarked,
      portfolioListReady,
    }),
    [
      portfolios,
      selectedPortfolioId,
      displayHoldingsByPortfolioId,
      addHolding,
      displayTransactionsByPortfolioId,
      goalByPortfolioId,
      setPortfolioGoal,
      addTransaction,
      setPortfolioTransactions,
      setPortfolioHoldings,
      applySymbolMarketPrices,
      ingestPortfolioMarks,
      holdingMarks,
      expectedEquitySessionYmd,
      removePortfolioTransaction,
      removePortfolioTransactions,
      restorePortfolioTransaction,
      openEditPortfolio,
      openDeletePortfolio,
      openCreatePortfolio,
      openCreateCombinedPortfolio,
      openConnectBrokerage,
      openConnectBrokerageToSelected,
      openReconnectBrokerage,
      syncOrphanedBrokerageToPortfolio,
      openTryDemoPortfolio,
      openSnaptradeSyncModal,
      resyncLinkedPortfolio,
      updatePortfolioPrivacy,
      savePortfolioOrder,
      selectedPortfolioReadOnly,
      newTransactionOpen,
      openNewTransaction,
      openNewTransactionWithPreset,
      closeNewTransaction,
      addCashModalOpen,
      openAddCash,
      closeAddCash,
      openImportTransactions,
      editTransaction,
      openEditTransaction,
      closeEditTransaction,
      portfolioDisplayReady,
      holdingsLiveMarked,
      portfolioListReady,
      setSelectedPortfolioId,
      isFreePortfolioAccessible,
    ],
  );

  return (
    <PortfolioWorkspaceContext.Provider value={value}>
      {children}
      <FreePortfolioPickModal
        open={freePortfolioPickOpen}
        portfolios={portfolios}
        onClose={() => setFreePortfolioPickOpen(false)}
      />
      {newTransactionOpen ? (
        <NewTransactionModal
          open
          presetCompany={newTransactionPreset}
          onClose={closeNewTransaction}
        />
      ) : null}
      <AddCashModal open={addCashModalOpen} onClose={closeAddCash} />
      {importTransactionsOpen ? (
        <ImportTransactionsModal open onClose={closeImportTransactions} />
      ) : null}
      {editTransaction != null ? (
        <EditTransactionModal open transaction={editTransaction} onClose={closeEditTransaction} />
      ) : null}
      {snaptradeSyncPortfolioId ?
        (() => {
          const syncPortfolio = portfolios.find((p) => p.id === snaptradeSyncPortfolioId);
          if (!syncPortfolio?.snaptrade) return null;
          return (
            <PortfolioSnaptradeSyncModal
              open
              portfolioName={syncPortfolio.name}
              transactions={displayTransactionsByPortfolioId[snaptradeSyncPortfolioId] ?? []}
              updating={snaptradeSyncUpdating}
              onClose={closeSnaptradeSyncModal}
              onUpdate={(updateFromYmd) => {
                const id = snaptradeSyncPortfolioId;
                if (!id) return;
                setSnaptradeSyncUpdating(true);
                void resyncLinkedPortfolio(id, { updateFromYmd })
                  .then(() => setSnaptradeSyncPortfolioId(null))
                  .catch(() => {
                    /* toast handled in resync */
                  })
                  .finally(() => setSnaptradeSyncUpdating(false));
              }}
            />
          );
        })()
      : null}
      {editPortfolioOpen && editPortfolioId ? (
        <EditPortfolioModal
          key={editPortfolioId}
          initialName={portfolios.find((p) => p.id === editPortfolioId)?.name ?? ""}
          initialPrivacy={portfolios.find((p) => p.id === editPortfolioId)?.privacy ?? "private"}
          initialAppearance={appearanceValueFromPortfolio(
            portfolios.find((p) => p.id === editPortfolioId),
          )}
          isCombined={portfolios.find((p) => p.id === editPortfolioId)?.kind === "combined"}
          isDemo={portfolioIsDemo(portfolios.find((p) => p.id === editPortfolioId))}
          showAppearance={(() => {
            const editing = portfolios.find((p) => p.id === editPortfolioId);
            return (
              !!editing &&
              !portfolioIsDemo(editing) &&
              !portfolioIsCombined(editing) &&
              !editing.snaptrade
            );
          })()}
          allPortfolios={portfolios}
          initialCombinedFromIds={portfolios.find((p) => p.id === editPortfolioId)?.combinedFrom}
          snaptradeLink={portfolios.find((p) => p.id === editPortfolioId)?.snaptrade ?? null}
          privacyDisabled={
            (displayTransactionsByPortfolioId[editPortfolioId] ?? []).length === 0
          }
          privacyDisabledValues={
            plan && !plan.canPublishPublicPortfolio ? (["public"] as const) : undefined
          }
          onClose={() => {
            setEditPortfolioOpen(false);
            setEditPortfolioId(null);
          }}
          onSave={(name, nextPrivacy, appearance, combinedSourceIds) => {
            const t = name.trim();
            const id = editPortfolioId;
            const editing = portfolios.find((p) => p.id === id);
            const appearanceFields = appearancePersistFields(appearance);
            if (editing?.kind === "combined") {
              if (t.length === 0) return;
              const rawIds = combinedSourceIds ?? [];
              const filteredSourceIds = rawIds.filter((sid) =>
                portfolios.some((x) => x.id === sid && x.kind !== "combined"),
              );
              if (filteredSourceIds.length < 2) return;

              setPortfolios((prev) =>
                prev.map((p) =>
                  p.id === id ?
                    { ...p, name: t, privacy: nextPrivacy, combinedFrom: filteredSourceIds }
                  : p,
                ),
              );

              const listsH = filteredSourceIds.map((sid) => holdingsByPortfolioId[sid] ?? []);
              const mergedH = mergeHoldingsBySymbol(listsH);
              const listsT = filteredSourceIds.map((sid) => transactionsByPortfolioId[sid] ?? []);
              const mergedT = mergeTransactionsSorted(listsT);

              if (nextPrivacy === "public") {
                void putPublicPortfolioListingRequest({
                  portfolioId: id,
                  publish: true,
                  displayName: t,
                  metrics: metricsForPublicListing(mergedH, mergedT),
                }).then((r) => {
                  if (r.ok) dispatchPublicListingsChanged();
                });
              } else {
                void putPublicPortfolioListingRequest({ portfolioId: id, publish: false }).then((r) => {
                  if (r.ok) dispatchPublicListingsChanged();
                });
              }

              toast.success(`Combined portfolio "${t}" updated.`);
              setEditPortfolioOpen(false);
              setEditPortfolioId(null);
              return;
            }

            const holdings = id ? holdingsByPortfolioId[id] ?? [] : [];
            const txs = id ? transactionsByPortfolioId[id] ?? [] : [];

            setPortfolios((prev) => {
              if (!id) return prev;
              if (t.length === 0) {
                const removing = prev.find((p) => p.id === id);
                if (removing && portfolioIsDemo(removing)) {
                  userRemovedDemoRef.current = true;
                  demoDividendsAppliedRef.current.delete(id);
                  demoReseedDoneRef.current.delete(id);
                }
                const next = ensureAtLeastOnePortfolio(prev.filter((p) => p.id !== id));
                setSelectedPortfolioId((sel) => (sel !== id ? sel : next[0]!.id));
                setHoldingsByPortfolioId((h) => {
                  const copy = { ...h };
                  delete copy[id];
                  return copy;
                });
                setTransactionsByPortfolioId((h) => {
                  const copy = { ...h };
                  delete copy[id];
                  return copy;
                });
                return next;
              }
              return prev.map((p) => {
                if (p.id !== id) return p;
                const { accentColor: _a, iconId: _i, ...rest } = p;
                const manualAppearance =
                  !portfolioIsDemo(p) && !portfolioIsCombined(p) && !p.snaptrade;
                // Free can keep an existing Pro appearance, but cannot apply new picks.
                const canEditAppearance = manualAppearance && plan?.isFree !== true;
                const keepExistingAppearance =
                  manualAppearance &&
                  plan?.isFree === true &&
                  (p.accentColor != null || p.iconId != null);
                return {
                  ...rest,
                  name: t,
                  privacy: nextPrivacy,
                  ...(canEditAppearance
                    ? appearanceFields
                    : keepExistingAppearance
                      ? {
                          ...(p.accentColor ? { accentColor: p.accentColor } : {}),
                          ...(p.iconId ? { iconId: p.iconId } : {}),
                        }
                      : {}),
                };
              });
            });

            if (id && t.length > 0) {
              if (nextPrivacy === "public") {
                void putPublicPortfolioListingRequest({
                  portfolioId: id,
                  publish: true,
                  displayName: t,
                  metrics: metricsForPublicListing(holdings, txs),
                }).then((r) => {
                  if (r.ok) dispatchPublicListingsChanged();
                });
              } else {
                void putPublicPortfolioListingRequest({ portfolioId: id, publish: false }).then((r) => {
                  if (r.ok) dispatchPublicListingsChanged();
                });
              }
            } else if (id && t.length === 0) {
              void putPublicPortfolioListingRequest({ portfolioId: id, publish: false }).then((r) => {
                if (r.ok) dispatchPublicListingsChanged();
              });
            }

            if (t.length > 0) {
              toast.success(`Portfolio "${t}" updated.`);
            }

            setEditPortfolioOpen(false);
            setEditPortfolioId(null);
          }}
          onRequestDelete={() => {
            const id = editPortfolioId;
            if (!id) return;
            setDeletePortfolioConfirmId(id);
            setEditPortfolioOpen(false);
            setEditPortfolioId(null);
          }}
        />
      ) : null}
      <DeletePortfolioConfirmModal
        portfolioId={deletePortfolioConfirmId}
        portfolioName={
          deletePortfolioConfirmId ?
            portfolios.find((p) => p.id === deletePortfolioConfirmId)?.name ?? "this portfolio"
          : ""
        }
        onClose={() => setDeletePortfolioConfirmId(null)}
        onConfirmDelete={() => {
          const id = deletePortfolioConfirmId;
          if (!id) return;
          const deleted = portfolios.find((p) => p.id === id);
          if (deleted && deleted.privacy === "public") {
            void putPublicPortfolioListingRequest({ portfolioId: id, publish: false }).then((r) => {
              if (r.ok) dispatchPublicListingsChanged();
            });
          }
          if (deleted && portfolioIsDemo(deleted)) {
            userRemovedDemoRef.current = true;
            demoDividendsAppliedRef.current.delete(id);
            demoReseedDoneRef.current.delete(id);
          }
          setPortfolios((prev) => {
            const without = prev.filter((p) => p.id !== id);
            const pruned = without
              .map((p) => {
                if (p.kind !== "combined" || !p.combinedFrom) return p;
                const nextFrom = p.combinedFrom.filter((x) => x !== id);
                if (nextFrom.length < 2) return null;
                return { ...p, combinedFrom: nextFrom };
              })
              .filter((p): p is PortfolioEntry => p != null);
            const next = ensureAtLeastOnePortfolio(pruned);
            setSelectedPortfolioId((sel) => (sel !== id ? sel : next[0]!.id));
            setHoldingsByPortfolioId((h) => {
              const copy = { ...h };
              delete copy[id];
              return copy;
            });
            setTransactionsByPortfolioId((h) => {
              const copy = { ...h };
              delete copy[id];
              return copy;
            });
            return next;
          });
          if (deleted) {
            toast.success(`Portfolio "${deleted.name}" deleted.`);
          } else {
            toast.success("Portfolio deleted.");
          }
          setDeletePortfolioConfirmId(null);
        }}
      />
      {createPortfolioOpen ? (
        <CreatePortfolioModal
          onClose={() => setCreatePortfolioOpen(false)}
          privacyDisabledValues={
            plan && !plan.canPublishPublicPortfolio ? (["public"] as const) : undefined
          }
          onAdd={(name, appearance, privacy) => {
            const t = name.trim();
            if (t.length === 0) return;
            const id = newPortfolioId();
            const nextPrivacy: PortfolioPrivacy =
              privacy === "public" && plan && !plan.canPublishPublicPortfolio
                ? "private"
                : privacy;
            const freeActiveId = plan?.freeActivePortfolioId ?? null;
            const freeSlotMissing =
              plan?.isFree === true &&
              (freeActiveId == null ||
                !portfolios.some(
                  (p) =>
                    p.id === freeActiveId &&
                    !portfolioIsDemo(p) &&
                    !portfolioIsCombined(p) &&
                    !p.snaptrade,
                ));
            setPortfolios((prev) => [
              ...prev,
              {
                id,
                name: t,
                privacy: nextPrivacy,
                // Free: classic Finsepa tile only — color/icon are Pro.
                ...(plan?.isFree ? {} : appearancePersistFields(appearance)),
              },
            ]);
            // Bypass Free lock gate — this book becomes the Free active slot when needed.
            setSelectedPortfolioState(id);
            saveLastSelectedPortfolioId(userId, id);
            setCreatePortfolioOpen(false);
            router.push(`/home/${id}`);
            toast.success(
              <span>
                Portfolio{" "}
                <a
                  href={`/home/${id}`}
                  className="font-semibold underline underline-offset-2"
                >
                  &ldquo;{t}&rdquo;
                </a>{" "}
                created.
              </span>,
            );
            if (nextPrivacy === "public") {
              void putPublicPortfolioListingRequest({
                portfolioId: id,
                publish: true,
                displayName: t,
                metrics: metricsForPublicListing([], []),
              }).then((r) => {
                if (r.ok) dispatchPublicListingsChanged();
              });
            }
            if (freeSlotMissing && plan) {
              void plan.selectFreePortfolio(id).then((ok) => {
                if (!ok) {
                  toast.error("Could not activate this portfolio on Free. Try again.");
                }
              });
            }
          }}
        />
      ) : null}
      {createCombinedOpen ? (
        <CreateCombinedPortfolioModal
          portfolios={portfolios}
          onClose={() => setCreateCombinedOpen(false)}
          onAdd={(name, sourceIds) => {
            const t = name.trim();
            if (t.length === 0 || sourceIds.length < 2) return;
            const id = newPortfolioId();
            setPortfolios((prev) => [
              ...prev,
              {
                id,
                name: t,
                privacy: "private",
                kind: "combined",
                combinedFrom: [...sourceIds],
              },
            ]);
            setSelectedPortfolioState(id);
            saveLastSelectedPortfolioId(userId, id);
            setCreateCombinedOpen(false);
            router.push(`/home/${id}`);
            toast.success(`Combined portfolio "${t}" created.`, {
              description: `Merges ${sourceIds.length} portfolios`,
            });
          }}
        />
      ) : null}
      <ConnectBrokerageFlow
        open={connectBrokerageOpen}
        onClose={() => setConnectBrokerageOpen(false)}
        onComplete={finalizeConnectBrokerage}
      />
      {reconnectPortalActive ? reconnectPortalNode : null}
    </PortfolioWorkspaceContext.Provider>
  );
}

export { usePortfolioWorkspace } from "@/components/portfolio/portfolio-workspace-context";
