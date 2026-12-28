import { test } from "node:test";
import assert from "node:assert/strict";
import { readStatusCard } from "./status-card.ts";
const snapshot = {
  status: "active",
  round: 2,
  maxRounds: 4,
  deadline: "2026-01-02T00:00:00Z",
  progress: "Built",
  note: "Verified",
};
test("cards show progress while active and a reason or evidence otherwise", () => {
  assert.equal(readStatusCard(JSON.stringify(snapshot))?.detail, "Built");
  for (const status of ["paused", "done", "stopped"])
    assert.equal(
      readStatusCard(JSON.stringify({ ...snapshot, status }))?.detail,
      "Verified",
    );
});
test("plain output and malformed snapshots fall back to the default transcript", () => {
  for (const value of [
    "No persistent objective.",
    "null",
    "{}",
    JSON.stringify({ ...snapshot, round: 6 }),
    JSON.stringify({ ...snapshot, deadline: "bad" }),
  ])
    assert.equal(readStatusCard(value), undefined);
});
