/** Dual-column stock header during US pre-market / after-hours / overnight. */
export type StockExtendedHoursSession = "pre" | "post" | "overnight";

export type StockExtendedHoursHeader = {
  session: StockExtendedHoursSession;
  closePrice: number;
  closeChangeAbs: number | null;
  closeChangePct: number | null;
  closeTimestampLabel: string;
  extendedPrice: number;
  extendedChangeAbs: number;
  extendedChangePct: number;
  /** Unix seconds — last extended-hours trade time from the provider. */
  extendedTimeUnix: number;
  extendedTimestampLabel: string;
  /**
   * False when the "extended" print is just the cash close (Tiingo IEX freeze).
   * Left column still shows close P/L; hide the secondary column so we never paint $0.00 EH.
   * Optional for older API payloads — UI falls back to price≠close.
   */
  hasLiveExtendedPrint?: boolean;
};
