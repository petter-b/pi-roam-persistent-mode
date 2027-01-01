import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatStatusSnapshot,
  readStatusCard,
  type SnapshotRun,
} from "./status-card.ts";

const baseRun: SnapshotRun = {
  status: "active",
  objective: "ship it",
  round: 2,
  maxRounds: 4,
  started: Date.parse("2026-01-01T23:30:00Z"),
  deadline: Date.parse("2026-01-02T00:00:00Z"),
  progress: "Built",
  note: "Verified",
  completedRounds: 1,
};

await test("cards round-trip formatted snapshots and show progress while active or note otherwise", () => {
  const activeCard = readStatusCard(formatStatusSnapshot(baseRun));
  assert.equal(activeCard?.kind, "run");
  assert.equal(activeCard.status, "active");
  assert.equal(activeCard.round, 2);
  assert.equal(activeCard.maxRounds, 4);
  assert.equal(activeCard.detail, "Built");
  for (const status of ["paused", "done", "stopped"] as const) {
    const card = readStatusCard(formatStatusSnapshot({ ...baseRun, status }));
    assert.equal(card?.kind, "run");
    assert.equal(card.detail, "Verified");
  }
});

await test("empty state and malformed snapshots fall back to the default transcript", () => {
  const valid = {
    ...baseRun,
    started: "2026-01-01T23:30:00.000Z",
    deadline: "2026-01-02T00:00:00.000Z",
  };
  for (const value of [
    formatStatusSnapshot(undefined),
    "null",
    "{}",
    JSON.stringify({ ...valid, round: 6 }),
    JSON.stringify({ ...valid, deadline: "bad" }),
  ])
    assert.equal(readStatusCard(value), undefined);
});

await test("snapshot excludes private checkpoint fields and keeps the original wire format", () => {
  const run = {
    ...baseRun,
    previous: "not public",
    failed: false,
    failures: 2,
    repetitions: 1,
  };
  const parsed: unknown = JSON.parse(formatStatusSnapshot(run));
  assert.deepEqual(parsed, {
    ...baseRun,
    started: "2026-01-01T23:30:00.000Z",
    deadline: "2026-01-02T00:00:00.000Z",
  });
});
