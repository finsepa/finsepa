"use client";

import { useMemo, type ReactNode } from "react";

import {
  PortfolioWorkspaceContext,
  type PortfolioWorkspaceContextValue,
} from "@/components/portfolio/portfolio-workspace-context";
import type { PortfolioHolding, PortfolioTransaction } from "@/components/portfolio/portfolio-types";

export const PUBLIC_PORTFOLIO_VIEW_ID = "public-portfolio-view";

const noop = () => {};
const noopAsync = async () => {};
const NO_MARKS: PortfolioWorkspaceContextValue["holdingMarks"] = Object.freeze({});

export function PublicPortfolioViewProvider({
  portfolioName,
  holdings,
  transactions,
  children,
}: {
  portfolioName: string;
  holdings: PortfolioHolding[];
  transactions: PortfolioTransaction[];
  children: ReactNode;
}) {
  const normalizedTx = useMemo(
    () =>
      transactions.map((t) => ({
        ...t,
        portfolioId: PUBLIC_PORTFOLIO_VIEW_ID,
      })),
    [transactions],
  );

  const value = useMemo((): PortfolioWorkspaceContextValue => {
    const pid = PUBLIC_PORTFOLIO_VIEW_ID;
    return {
      portfolios: [{ id: pid, name: portfolioName, privacy: "public" }],
      selectedPortfolioId: pid,
      setSelectedPortfolioId: noop as PortfolioWorkspaceContextValue["setSelectedPortfolioId"],
      isFreePortfolioAccessible: () => true,
      holdingsByPortfolioId: { [pid]: holdings },
      addHolding: noop,
      transactionsByPortfolioId: { [pid]: normalizedTx },
      goalByPortfolioId: {},
      setPortfolioGoal: noop,
      addTransaction: noop,
      openEditPortfolio: noop,
      openDeletePortfolio: noop,
      openCreatePortfolio: noop,
      openCreateCombinedPortfolio: noop,
      openConnectBrokerage: noop,
      openConnectBrokerageToSelected: noop,
      openReconnectBrokerage: noop,
      syncOrphanedBrokerageToPortfolio: noopAsync,
      openTryDemoPortfolio: noop,
      openSnaptradeSyncModal: noop,
      resyncLinkedPortfolio: async () => {},
      updatePortfolioPrivacy: noop,
      savePortfolioOrder: noop,
      selectedPortfolioReadOnly: true,
      newTransactionOpen: false,
      openNewTransaction: noop,
      openNewTransactionWithPreset: noop,
      closeNewTransaction: noop,
      addCashModalOpen: false,
      openAddCash: noop,
      closeAddCash: noop,
      openImportTransactions: noop,
      editTransaction: null,
      openEditTransaction: noop,
      closeEditTransaction: noop,
      setPortfolioTransactions: () => false,
      setPortfolioHoldings: noop,
      applySymbolMarketPrices: noop,
      ingestPortfolioMarks: noop,
      holdingMarks: NO_MARKS,
      expectedEquitySessionYmd: "",
      removePortfolioTransaction: noopAsync,
      removePortfolioTransactions: noopAsync,
      restorePortfolioTransaction: noopAsync,
      portfolioDisplayReady: true,
      holdingsLiveMarked: true,
      portfolioListReady: true,
    };
  }, [holdings, normalizedTx, portfolioName]);

  return (
    <PortfolioWorkspaceContext.Provider value={value}>{children}</PortfolioWorkspaceContext.Provider>
  );
}
