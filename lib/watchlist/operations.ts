import type { SupabaseClient } from "@supabase/supabase-js";

import { DEFAULT_WATCHLIST_DISPLAY_NAME } from "@/lib/watchlist/display-name";
import { collectionNamesMatch } from "@/lib/watchlist/collection-names";
import {
  normalizeWatchlistStorageKey,
  watchlistRemovalCandidateKeys,
} from "@/lib/watchlist/normalize-storage-key";
import {
  emptyWatchlistSectionLayout,
  parseSectionsLayout,
  serializeSectionsLayout,
} from "@/lib/watchlist/sections";
import {
  buildDefaultWatchlistSectionLayout,
  defaultWatchlistSeedTickers,
} from "@/lib/watchlist/default-watchlist-seed";
import type {
  WatchlistCollectionRow,
  WatchlistRow,
  WatchlistServerCollection,
  WatchlistServerSnapshot,
  WatchlistSyncCollectionInput,
  WatchlistUserStateRow,
} from "@/lib/watchlist/types";

const COLLECTIONS_TABLE = "watchlist_collections";
const ITEMS_TABLE = "watchlist";
const STATE_TABLE = "watchlist_user_state";

/** Uppercase trimmed symbol; rejects empty / too long input. */
export function normalizeWatchlistTicker(raw: string): string {
  const t = normalizeWatchlistStorageKey(raw);
  if (!t) {
    throw new WatchlistValidationError("Ticker is required.");
  }
  if (t.length > 32) {
    throw new WatchlistValidationError("Ticker is too long.");
  }
  return t;
}

export class WatchlistValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WatchlistValidationError";
  }
}

/** Free plan: collection already at max assets and ticker is new. */
export class WatchlistPlanLimitError extends Error {
  readonly code = "FREE_WATCHLIST_ASSET_LIMIT";
  constructor(message: string) {
    super(message);
    this.name = "WatchlistPlanLimitError";
  }
}

/** Client sync would wipe saved server tickers or delete populated lists. */
export class WatchlistDestructiveSyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WatchlistDestructiveSyncError";
  }
}

function countIncomingTickers(collections: WatchlistSyncCollectionInput[]): number {
  return collections.reduce((sum, collection) => sum + collection.tickers.length, 0);
}

function normalizeCollectionName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new WatchlistValidationError("Watchlist name is required.");
  }
  if (trimmed.length > 64) {
    throw new WatchlistValidationError("Watchlist name is too long.");
  }
  return trimmed;
}

function pickCanonicalCollection(
  matches: WatchlistCollectionRow[],
  preferredName: string,
): WatchlistCollectionRow {
  return (
    matches.find((collection) => collection.name.toLowerCase() === preferredName.toLowerCase()) ??
    matches.find((collection) => collection.name === DEFAULT_WATCHLIST_DISPLAY_NAME) ??
    matches[0]!
  );
}

function findServerCollectionForSyncInput(
  name: string,
  refreshed: WatchlistCollectionRow[],
  usedServerIds: Set<string>,
): WatchlistCollectionRow | undefined {
  const normalized = name.toLowerCase();
  const exact = refreshed.find(
    (collection) =>
      !usedServerIds.has(collection.id) && collection.name.toLowerCase() === normalized,
  );
  if (exact) return exact;

  return refreshed.find(
    (collection) =>
      !usedServerIds.has(collection.id) && collectionNamesMatch(name, collection.name),
  );
}

async function deleteAliasDuplicateCollections(
  supabase: SupabaseClient,
  userId: string,
  collections: WatchlistSyncCollectionInput[],
  existing: WatchlistCollectionRow[],
): Promise<void> {
  const deleted = new Set<string>();

  for (const input of collections) {
    const name = normalizeCollectionName(input.name);
    const matches = existing.filter((collection) =>
      collectionNamesMatch(name, collection.name),
    );
    if (matches.length <= 1) continue;

    const canonical = pickCanonicalCollection(matches, name);
    for (const collection of matches) {
      if (collection.id === canonical.id || deleted.has(collection.id)) continue;
      await deleteWatchlistCollectionOnServer(supabase, userId, collection.id);
      deleted.add(collection.id);
    }
  }
}

async function listCollectionsForUser(
  supabase: SupabaseClient,
  userId: string,
): Promise<WatchlistCollectionRow[]> {
  const { data, error } = await supabase
    .from(COLLECTIONS_TABLE)
    .select("id,user_id,name,sort_order,created_at,sections_layout")
    .eq("user_id", userId)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) throw new Error(error.message);
  return (data ?? []) as WatchlistCollectionRow[];
}

async function listItemsForUser(supabase: SupabaseClient, userId: string): Promise<WatchlistRow[]> {
  const { data, error } = await supabase
    .from(ITEMS_TABLE)
    .select("id,user_id,collection_id,ticker,sort_order,created_at")
    .eq("user_id", userId)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) throw new Error(error.message);
  return (data ?? []) as WatchlistRow[];
}

async function getUserStateRow(
  supabase: SupabaseClient,
  userId: string,
): Promise<WatchlistUserStateRow | null> {
  const { data, error } = await supabase
    .from(STATE_TABLE)
    .select("user_id,active_collection_id,updated_at")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return data ? (data as WatchlistUserStateRow) : null;
}

async function getUserState(
  supabase: SupabaseClient,
  userId: string,
): Promise<string | null> {
  const row = await getUserStateRow(supabase, userId);
  return row?.active_collection_id ?? null;
}

async function touchWatchlistUserState(
  supabase: SupabaseClient,
  userId: string,
): Promise<void> {
  const row = await getUserStateRow(supabase, userId);
  const { error } = await supabase.from(STATE_TABLE).upsert(
    {
      user_id: userId,
      active_collection_id: row?.active_collection_id ?? null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );
  if (error) throw new Error(error.message);
}

async function setActiveCollectionId(
  supabase: SupabaseClient,
  userId: string,
  collectionId: string,
): Promise<void> {
  const { error } = await supabase.from(STATE_TABLE).upsert(
    {
      user_id: userId,
      active_collection_id: collectionId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );

  if (error) throw new Error(error.message);
}

function buildSnapshot(
  collections: WatchlistCollectionRow[],
  items: WatchlistRow[],
  activeCollectionId: string | null,
): WatchlistServerSnapshot {
  const lists: WatchlistServerCollection[] = collections.map((collection) => {
    const layout = parseSectionsLayout(collection.sections_layout ?? emptyWatchlistSectionLayout());
    return {
      id: collection.id,
      name: collection.name,
      sortOrder: collection.sort_order,
      tickers: items
        .filter((item) => item.collection_id === collection.id)
        .map((item) => item.ticker),
      sections: layout.sections,
      tickerSections: layout.tickerSections,
    };
  });

  const activeId =
    activeCollectionId && collections.some((c) => c.id === activeCollectionId)
      ? activeCollectionId
      : (collections[0]?.id ?? "");

  return { collections: lists, activeCollectionId: activeId, updatedAt: null };
}

export async function ensureDefaultWatchlistCollection(
  supabase: SupabaseClient,
  userId: string,
): Promise<WatchlistCollectionRow> {
  const existing = await listCollectionsForUser(supabase, userId);
  if (existing.length > 0) return existing[0]!;

  const seedLayout = buildDefaultWatchlistSectionLayout();
  const { data, error } = await supabase
    .from(COLLECTIONS_TABLE)
    .insert({
      user_id: userId,
      name: DEFAULT_WATCHLIST_DISPLAY_NAME,
      sort_order: 0,
      sections_layout: serializeSectionsLayout(seedLayout),
    })
    .select("id,user_id,name,sort_order,created_at,sections_layout")
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new Error("Failed to create default watchlist collection.");

  const row = data as WatchlistCollectionRow;
  await seedDefaultWatchlistItems(supabase, userId, row.id);
  await setActiveCollectionId(supabase, userId, row.id);
  return row;
}

async function seedDefaultWatchlistItems(
  supabase: SupabaseClient,
  userId: string,
  collectionId: string,
): Promise<void> {
  const tickers = defaultWatchlistSeedTickers();
  if (tickers.length === 0) return;
  const rows = tickers.map((ticker, sortOrder) => ({
    user_id: userId,
    collection_id: collectionId,
    ticker,
    sort_order: sortOrder,
  }));
  const { error } = await supabase.from(ITEMS_TABLE).upsert(rows, {
    onConflict: "collection_id,ticker",
  });
  if (error) throw new Error(error.message);
}

export async function getWatchlistSnapshot(
  supabase: SupabaseClient,
  userId: string,
): Promise<WatchlistServerSnapshot> {
  let collections = await listCollectionsForUser(supabase, userId);
  if (!collections.length) {
    await ensureDefaultWatchlistCollection(supabase, userId);
    collections = await listCollectionsForUser(supabase, userId);
  }

  const [items, stateRow] = await Promise.all([
    listItemsForUser(supabase, userId),
    getUserStateRow(supabase, userId),
  ]);

  const activeCollectionId = stateRow?.active_collection_id ?? null;
  const snapshot = buildSnapshot(collections, items, activeCollectionId);
  snapshot.updatedAt = stateRow?.updated_at ?? null;
  if (!snapshot.activeCollectionId && snapshot.collections[0]) {
    await setActiveCollectionId(supabase, userId, snapshot.collections[0].id);
    snapshot.activeCollectionId = snapshot.collections[0].id;
  }
  return snapshot;
}

/** Wipe polluted watchlist data for a brand-new account (one-time client recovery). */
export async function resetWatchlistForNewAccount(
  supabase: SupabaseClient,
  userId: string,
): Promise<WatchlistServerSnapshot> {
  const { error: itemsError } = await supabase.from(ITEMS_TABLE).delete().eq("user_id", userId);
  if (itemsError) throw new Error(itemsError.message);

  const collections = await listCollectionsForUser(supabase, userId);
  for (const collection of collections) {
    const { error } = await supabase
      .from(COLLECTIONS_TABLE)
      .delete()
      .eq("id", collection.id)
      .eq("user_id", userId);
    if (error) throw new Error(error.message);
  }

  const defaultCollection = await ensureDefaultWatchlistCollection(supabase, userId);
  const seedLayout = buildDefaultWatchlistSectionLayout();
  const { error: layoutError } = await supabase
    .from(COLLECTIONS_TABLE)
    .update({
      name: DEFAULT_WATCHLIST_DISPLAY_NAME,
      sections_layout: serializeSectionsLayout(seedLayout),
    })
    .eq("id", defaultCollection.id)
    .eq("user_id", userId);
  if (layoutError) throw new Error(layoutError.message);

  await seedDefaultWatchlistItems(supabase, userId, defaultCollection.id);

  await setActiveCollectionId(supabase, userId, defaultCollection.id);
  return getWatchlistSnapshot(supabase, userId);
}

/** @deprecated Use getWatchlistSnapshot. Kept for callers expecting a flat list. */
export async function listWatchlistForUser(
  supabase: SupabaseClient,
  userId: string,
): Promise<WatchlistRow[]> {
  return listItemsForUser(supabase, userId);
}

export async function createWatchlistCollectionOnServer(
  supabase: SupabaseClient,
  userId: string,
  name: string,
  options?: { activate?: boolean },
): Promise<WatchlistCollectionRow> {
  const trimmed = normalizeCollectionName(name);
  const collections = await listCollectionsForUser(supabase, userId);
  const sortOrder = collections.length;

  const { data, error } = await supabase
    .from(COLLECTIONS_TABLE)
    .insert({
      user_id: userId,
      name: trimmed,
      sort_order: sortOrder,
      sections_layout: serializeSectionsLayout(emptyWatchlistSectionLayout()),
    })
    .select("id,user_id,name,sort_order,created_at,sections_layout")
    .maybeSingle();

  if (error) {
    if (error.code === "23505") {
      throw new WatchlistValidationError("A watchlist with this name already exists.");
    }
    throw new Error(error.message);
  }
  if (!data) throw new Error("Failed to create watchlist collection.");

  const row = data as WatchlistCollectionRow;
  if (options?.activate !== false) {
    await setActiveCollectionId(supabase, userId, row.id);
  }
  return row;
}

export async function renameWatchlistCollectionOnServer(
  supabase: SupabaseClient,
  userId: string,
  collectionId: string,
  name: string,
): Promise<WatchlistCollectionRow> {
  const trimmed = normalizeCollectionName(name);

  const { data, error } = await supabase
    .from(COLLECTIONS_TABLE)
    .update({ name: trimmed })
    .eq("id", collectionId)
    .eq("user_id", userId)
    .select("id,user_id,name,sort_order,created_at,sections_layout")
    .maybeSingle();

  if (error) {
    if (error.code === "23505") {
      throw new WatchlistValidationError("A watchlist with this name already exists.");
    }
    throw new Error(error.message);
  }
  if (!data) throw new WatchlistValidationError("Watchlist not found.");
  return data as WatchlistCollectionRow;
}

async function updateCollectionSectionsLayout(
  supabase: SupabaseClient,
  userId: string,
  collectionId: string,
  input: WatchlistSyncCollectionInput,
): Promise<void> {
  await updateWatchlistCollectionSectionsLayoutOnServer(supabase, userId, collectionId, {
    sections: input.sections ?? [],
    tickerSections: input.tickerSections ?? {},
  });
}

/** Updates only `sections_layout` — never adds, removes, or moves ticker rows. */
export async function updateWatchlistCollectionSectionsLayoutOnServer(
  supabase: SupabaseClient,
  userId: string,
  collectionId: string,
  layout: { sections: WatchlistSyncCollectionInput["sections"]; tickerSections: Record<string, string> },
): Promise<void> {
  const collections = await listCollectionsForUser(supabase, userId);
  if (!collections.some((c) => c.id === collectionId)) {
    throw new WatchlistValidationError("Watchlist not found.");
  }

  const items = await listItemsForUser(supabase, userId);
  const collectionTickerKeys = new Set(
    items
      .filter((item) => item.collection_id === collectionId)
      .map((item) => normalizeWatchlistStorageKey(item.ticker)),
  );

  const parsed = parseSectionsLayout({
    sections: layout.sections ?? [],
    tickerSections: layout.tickerSections ?? {},
  });
  const tickerSections: Record<string, string> = {};
  for (const [key, sectionId] of Object.entries(parsed.tickerSections)) {
    const tickerKey = normalizeWatchlistStorageKey(key);
    if (collectionTickerKeys.has(tickerKey)) {
      tickerSections[tickerKey] = sectionId;
    }
  }

  const normalized = { sections: parsed.sections, tickerSections };
  const { error } = await supabase
    .from(COLLECTIONS_TABLE)
    .update({ sections_layout: serializeSectionsLayout(normalized) })
    .eq("id", collectionId)
    .eq("user_id", userId);
  if (error) throw new Error(error.message);
  await touchWatchlistUserState(supabase, userId);
}

/** Updates collection `sort_order` to match `orderedCollectionIds` (tab order). */
export async function reorderWatchlistCollectionsOnServer(
  supabase: SupabaseClient,
  userId: string,
  orderedCollectionIds: string[],
): Promise<void> {
  const collections = await listCollectionsForUser(supabase, userId);
  if (!collections.length) {
    throw new WatchlistValidationError("No watchlists found.");
  }

  const byId = new Map(collections.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const raw of orderedCollectionIds) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!id || seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    ordered.push(id);
  }
  // Append any missing collections so we never orphan rows.
  for (const row of collections) {
    if (!seen.has(row.id)) ordered.push(row.id);
  }

  for (let sortOrder = 0; sortOrder < ordered.length; sortOrder += 1) {
    const id = ordered[sortOrder];
    const row = byId.get(id);
    if (!row || row.sort_order === sortOrder) continue;
    const { error } = await supabase
      .from(COLLECTIONS_TABLE)
      .update({ sort_order: sortOrder })
      .eq("id", id)
      .eq("user_id", userId);
    if (error) throw new Error(error.message);
  }

  await touchWatchlistUserState(supabase, userId);
}

/** Updates `sort_order` for existing rows only — never inserts or deletes watchlist items. */
export async function reorderWatchlistCollectionItemsOnServer(
  supabase: SupabaseClient,
  userId: string,
  collectionId: string,
  orderedTickers: string[],
): Promise<void> {
  const collections = await listCollectionsForUser(supabase, userId);
  if (!collections.some((c) => c.id === collectionId)) {
    throw new WatchlistValidationError("Watchlist not found.");
  }

  const items = await listItemsForUser(supabase, userId);
  const collectionItems = items.filter((item) => item.collection_id === collectionId);
  const existingByTicker = new Map(
    collectionItems.map((item) => [normalizeWatchlistTicker(item.ticker), item]),
  );

  const seen = new Set<string>();
  let sortOrder = 0;
  for (const raw of orderedTickers) {
    let ticker: string;
    try {
      ticker = normalizeWatchlistTicker(raw);
    } catch {
      continue;
    }
    if (seen.has(ticker)) continue;
    seen.add(ticker);

    const row = existingByTicker.get(ticker);
    if (!row) continue;

    if (row.sort_order !== sortOrder) {
      const { error } = await supabase
        .from(ITEMS_TABLE)
        .update({ sort_order: sortOrder })
        .eq("id", row.id)
        .eq("user_id", userId);
      if (error) throw new Error(error.message);
    }
    sortOrder += 1;
  }

  await touchWatchlistUserState(supabase, userId);
}

export async function deleteWatchlistCollectionOnServer(
  supabase: SupabaseClient,
  userId: string,
  collectionId: string,
): Promise<{ deletedId: string; nextActiveId: string }> {
  const collections = await listCollectionsForUser(supabase, userId);
  if (!collections.some((c) => c.id === collectionId)) {
    throw new WatchlistValidationError("Watchlist not found.");
  }

  const remaining = collections.filter((c) => c.id !== collectionId);

  const { error } = await supabase
    .from(COLLECTIONS_TABLE)
    .delete()
    .eq("id", collectionId)
    .eq("user_id", userId);

  if (error) throw new Error(error.message);

  if (!remaining.length) {
    const created = await ensureDefaultWatchlistCollection(supabase, userId);
    return { deletedId: collectionId, nextActiveId: created.id };
  }

  const activeCollectionId = await getUserState(supabase, userId);
  const nextActiveId =
    activeCollectionId && remaining.some((c) => c.id === activeCollectionId)
      ? activeCollectionId
      : remaining[0]!.id;
  await setActiveCollectionId(supabase, userId, nextActiveId);
  return { deletedId: collectionId, nextActiveId };
}

export async function setActiveWatchlistCollectionOnServer(
  supabase: SupabaseClient,
  userId: string,
  collectionId: string,
): Promise<void> {
  const collections = await listCollectionsForUser(supabase, userId);
  if (!collections.some((c) => c.id === collectionId)) {
    throw new WatchlistValidationError("Watchlist not found.");
  }
  await setActiveCollectionId(supabase, userId, collectionId);
}

export async function addWatchlistTicker(
  supabase: SupabaseClient,
  userId: string,
  collectionId: string,
  ticker: string,
  options?: { sortOrder?: number; maxAssets?: number | null },
): Promise<{ row: WatchlistRow; created: boolean }> {
  const collections = await listCollectionsForUser(supabase, userId);
  if (!collections.some((c) => c.id === collectionId)) {
    throw new WatchlistValidationError("Watchlist not found.");
  }

  const { data: existingBefore, error: existingError } = await supabase
    .from(ITEMS_TABLE)
    .select("id")
    .eq("collection_id", collectionId)
    .eq("ticker", ticker)
    .maybeSingle();
  if (existingError) throw new Error(existingError.message);

  const maxAssets = options?.maxAssets;
  if (maxAssets != null && !existingBefore) {
    const { count, error: countError } = await supabase
      .from(ITEMS_TABLE)
      .select("id", { count: "exact", head: true })
      .eq("collection_id", collectionId);
    if (countError) throw new Error(countError.message);
    if ((count ?? 0) >= maxAssets) {
      throw new WatchlistPlanLimitError(
        `Free includes up to ${maxAssets} assets per watchlist. Upgrade to Pro for unlimited assets.`,
      );
    }
  }

  let sortOrder = options?.sortOrder;
  if (sortOrder == null) {
    const { data: lastRow, error: lastError } = await supabase
      .from(ITEMS_TABLE)
      .select("sort_order")
      .eq("collection_id", collectionId)
      .order("sort_order", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lastError) throw new Error(lastError.message);
    sortOrder = (lastRow?.sort_order ?? -1) + 1;
  }

  const { data, error } = await supabase
    .from(ITEMS_TABLE)
    .upsert(
      { user_id: userId, collection_id: collectionId, ticker, sort_order: sortOrder },
      { onConflict: "collection_id,ticker" },
    )
    .select("id,user_id,collection_id,ticker,sort_order,created_at")
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new Error("Upsert failed.");

  await touchWatchlistUserState(supabase, userId);
  return { row: data as WatchlistRow, created: !existingBefore };
}

export async function removeWatchlistTicker(
  supabase: SupabaseClient,
  userId: string,
  ticker: string,
  collectionId?: string,
): Promise<{ removed: boolean }> {
  const candidates = watchlistRemovalCandidateKeys(ticker);

  if (collectionId) {
    for (const candidate of candidates) {
      const { data: deletedRows, error } = await supabase
        .from(ITEMS_TABLE)
        .delete()
        .eq("user_id", userId)
        .eq("collection_id", collectionId)
        .eq("ticker", candidate)
        .select("id");

      if (error) throw new Error(error.message);
      if ((deletedRows?.length ?? 0) > 0) {
        await touchWatchlistUserState(supabase, userId);
        return { removed: true };
      }
    }
    return { removed: false };
  }

  for (const candidate of candidates) {
    const { data: deletedRows, error } = await supabase
      .from(ITEMS_TABLE)
      .delete()
      .eq("user_id", userId)
      .eq("ticker", candidate)
      .select("id");

    if (error) throw new Error(error.message);
    if ((deletedRows?.length ?? 0) > 0) {
      await touchWatchlistUserState(supabase, userId);
      return { removed: true };
    }
  }

  return { removed: false };
}

export async function syncWatchlistFromClient(
  supabase: SupabaseClient,
  userId: string,
  collections: WatchlistSyncCollectionInput[],
  activeName?: string,
  options?: { maxAssetsPerCollection?: number | null },
): Promise<WatchlistServerSnapshot> {
  // Replacement semantics: deletes any server ticker omitted from `collections` payload.
  // Not for login/bootstrap — explicit POST/DELETE/collection endpoints only in normal flows.
  if (!collections.length) {
    return getWatchlistSnapshot(supabase, userId);
  }

  const existing = await listCollectionsForUser(supabase, userId);
  const existingItems = await listItemsForUser(supabase, userId);
  const incomingTickerCount = countIncomingTickers(collections);
  const maxAssets = options?.maxAssetsPerCollection ?? null;

  if (maxAssets != null) {
    for (const input of collections) {
      const desired = [
        ...new Set(
          input.tickers
            .map((t) => {
              try {
                return normalizeWatchlistTicker(t);
              } catch {
                return "";
              }
            })
            .filter(Boolean),
        ),
      ];
      const matched = existing.find((c) => collectionNamesMatch(input.name, c.name));
      const prevCount = matched
        ? existingItems.filter((item) => item.collection_id === matched.id).length
        : 0;
      if (desired.length > maxAssets && desired.length > prevCount) {
        throw new WatchlistPlanLimitError(
          `Free includes up to ${maxAssets} assets per watchlist. Upgrade to Pro for unlimited assets.`,
        );
      }
    }
  }

  if (existingItems.length > 0 && incomingTickerCount === 0) {
    throw new WatchlistDestructiveSyncError(
      "Refusing to replace saved watchlist tickers with an empty client sync.",
    );
  }

  for (const orphan of existing) {
    const hasLocalMatch = collections.some((input) =>
      collectionNamesMatch(input.name, orphan.name),
    );
    if (!hasLocalMatch) {
      const orphanItemCount = existingItems.filter((item) => item.collection_id === orphan.id).length;
      // Keep populated server lists that are missing from a partial client snapshot.
      if (orphanItemCount > 0) continue;
      await deleteWatchlistCollectionOnServer(supabase, userId, orphan.id);
    }
  }

  let refreshed = await listCollectionsForUser(supabase, userId);
  await deleteAliasDuplicateCollections(supabase, userId, collections, refreshed);
  refreshed = await listCollectionsForUser(supabase, userId);
  const resolved: WatchlistCollectionRow[] = [];
  const usedServerIds = new Set<string>();

  for (let i = 0; i < collections.length; i++) {
    const input = collections[i]!;
    const name = normalizeCollectionName(input.name);
    const found = findServerCollectionForSyncInput(name, refreshed, usedServerIds);
    if (found) {
      const desiredName = normalizeCollectionName(input.name);
      let resolvedRow = found;
      if (found.name !== desiredName) {
        const existingTarget = refreshed.find(
          (collection) => collection.name.toLowerCase() === desiredName.toLowerCase(),
        );
        if (existingTarget && existingTarget.id !== found.id) {
          resolvedRow = existingTarget;
        } else {
          try {
            resolvedRow = await renameWatchlistCollectionOnServer(
              supabase,
              userId,
              found.id,
              desiredName,
            );
          } catch (error) {
            if (error instanceof WatchlistValidationError && existingTarget) {
              resolvedRow = existingTarget;
            }
          }
        }
      }
      usedServerIds.add(resolvedRow.id);
      resolved.push(resolvedRow);
      continue;
    }

    let created: WatchlistCollectionRow;
    try {
      created = await createWatchlistCollectionOnServer(supabase, userId, name, { activate: false });
    } catch (error) {
      if (!(error instanceof WatchlistValidationError)) throw error;
      const existing = refreshed.find(
        (collection) => collection.name.toLowerCase() === name.toLowerCase(),
      );
      if (!existing) throw error;
      created = existing;
    }
    usedServerIds.add(created.id);
    resolved.push(created);
  }

  const items = existingItems.length > 0 ? existingItems : await listItemsForUser(supabase, userId);

  for (const collection of resolved) {
    const input = collections.find((entry) =>
      collectionNamesMatch(entry.name, collection.name),
    );
    const desiredOrder = (input?.tickers ?? []).map(normalizeWatchlistTicker);
    const desiredSet = new Set(desiredOrder);

    const current = items.filter((item) => item.collection_id === collection.id);
    for (const item of current) {
      const stored = normalizeWatchlistTicker(item.ticker);
      if (!desiredSet.has(stored)) {
        await supabase.from(ITEMS_TABLE).delete().eq("id", item.id);
      }
    }

    for (let index = 0; index < desiredOrder.length; index++) {
      const ticker = desiredOrder[index]!;
      // Cap already enforced above; do not re-check per upsert (grandfather over-cap lists).
      await addWatchlistTicker(supabase, userId, collection.id, ticker, { sortOrder: index });
    }

    if (input) {
      await updateCollectionSectionsLayout(supabase, userId, collection.id, input);
    }
  }

  const active =
    resolved.find((c) => collectionNamesMatch(c.name, activeName?.trim() ?? "")) ??
    resolved.find((c) => collectionNamesMatch(c.name, DEFAULT_WATCHLIST_DISPLAY_NAME)) ??
    resolved[0];
  if (active) {
    await setActiveCollectionId(supabase, userId, active.id);
  }

  return getWatchlistSnapshot(supabase, userId);
}
