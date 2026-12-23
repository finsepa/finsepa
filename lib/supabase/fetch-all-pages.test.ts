/**
 *   npx tsx --test lib/supabase/fetch-all-pages.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { fetchAllPages } from "./fetch-all-pages";

const page = (rows: number[], calls: [number, number][]) => (from: number, to: number) => {
  calls.push([from, to]);
  return Promise.resolve({ data: rows.slice(from, to + 1), error: null });
};

test("reads past the 1000-row cap, page by page", async () => {
  const rows = Array.from({ length: 2_345 }, (_, i) => i);
  const calls: [number, number][] = [];
  assert.deepEqual(await fetchAllPages(page(rows, calls)), rows);
  assert.deepEqual(calls, [[0, 999], [1000, 1999], [2000, 2999]]);
});

test("exact multiple of the page size ends on the empty page; empty table is one call", async () => {
  const calls: [number, number][] = [];
  assert.equal((await fetchAllPages(page(Array.from({ length: 2_000 }, (_, i) => i), calls))).length, 2_000);
  assert.equal(calls.length, 3);
  const none: [number, number][] = [];
  assert.deepEqual(await fetchAllPages(page([], none)), []);
  assert.equal(none.length, 1);
});

test("an error on any page throws (never a silently partial list)", async () => {
  let n = 0;
  await assert.rejects(
    fetchAllPages(() => Promise.resolve(n++ === 0 ? { data: Array(1000).fill(0), error: null } : { data: null, error: { message: "boom" } })),
    /boom/,
  );
});
