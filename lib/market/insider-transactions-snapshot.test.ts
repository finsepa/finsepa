import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  insiderSnapshotIsFresh,
  insiderSnapshotIsServable,
  insiderSnapshotWindowIsCurrent,
} from "./insider-snapshot-freshness.ts";

describe("insiderSnapshotIsServable", () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");

  it("rejects a frozen empty window from weeks ago", () => {
    assert.equal(
      insiderSnapshotIsServable(
        {
          updatedAt: "2026-11-01T18:00:00.000Z",
          payload: { windowTo: "2026-11-01" },
        },
        now,
      ),
      false,
    );
  });

  it("accepts a fresh snap with a current windowTo", () => {
    assert.equal(insiderSnapshotIsFresh("2026-12-16T08:00:00.000Z", now), true);
    assert.equal(insiderSnapshotWindowIsCurrent("2026-12-16", now), true);
    assert.equal(
      insiderSnapshotIsServable(
        {
          updatedAt: "2026-12-16T08:00:00.000Z",
          payload: { windowTo: "2026-12-16" },
        },
        now,
      ),
      true,
    );
  });

  it("rejects fresh write time with a lagging windowTo", () => {
    assert.equal(
      insiderSnapshotIsServable(
        {
          updatedAt: "2026-12-16T08:00:00.000Z",
          payload: { windowTo: "2026-11-01" },
        },
        now,
      ),
      false,
    );
  });
});
