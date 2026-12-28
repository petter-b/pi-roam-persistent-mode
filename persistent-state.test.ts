import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyAction,
  applyInput,
  settleRound,
  type PersistentState,
} from "./persistent-state.ts";

const fresh = (): PersistentState => ({});
const start = (
  s: PersistentState,
  id = 1,
  now = 0,
  text = "!persist [3 30] ship it",
) => applyInput(s, id, "boot1", text, now);

test("start: bracket budget, round 1, deadline from now", () => {
  const s = fresh();
  start(s);
  assert.equal(s.run?.objective, "ship it");
  assert.equal(s.run?.status, "active");
  assert.equal(s.run?.round, 1);
  assert.equal(s.run?.maxRounds, 3);
  assert.equal(s.run?.deadline, 30 * 60_000);
  assert.equal(s.run?.progress, "");
});

test("start: defaults 5 rounds / 30 minutes; invalid input starts nothing", () => {
  const s = fresh();
  applyInput(s, 1, "boot1", "!persist ship it", 1000);
  assert.equal(s.run?.maxRounds, 5);
  assert.equal(s.run?.deadline, 1000 + 30 * 60_000);
  const bad = fresh();
  applyInput(bad, 1, "boot1", "!persist [0 30] ship it", 0);
  applyInput(bad, 2, "boot1", "!persist", 0);
  assert.equal(bad.run, undefined);
});

test("duplicate inputId with same boot is a no-op", () => {
  const s = fresh();
  start(s, 7, 0);
  const before = { ...s.run };
  applyInput(s, 7, "boot1", "!persist [9 99] other", 5000);
  assert.deepEqual({ ...s.run }, before);
});

test("same inputId with a new boot pauses (restart)", () => {
  const s = fresh();
  start(s, 7, 0);
  applyInput(s, 7, "boot2", "!persist [3 30] ship it", 5000);
  assert.equal(s.run?.status, "paused");
  assert.equal(s.run?.round, 1);
});

test("undefined text is an interruption: pauses the active run", () => {
  const s = fresh();
  start(s);
  applyInput(s, 2, "boot1", undefined, 1000);
  assert.equal(s.run?.status, "paused");
  assert.equal(s.run?.round, 1);
  applyInput(fresh(), 2, "boot1", undefined, 1000); // no run: no throw
});

test("a new person command replaces an active run", () => {
  const s = fresh();
  start(s, 1, 0);
  settleRound(s, 1, "did one\nCONTINUE: next", 1000);
  assert.equal(s.run?.round, 2);
  applyInput(s, 2, "boot1", "!persist [2 10] different goal", 2000);
  assert.equal(s.run?.objective, "different goal");
  assert.equal(s.run?.round, 1);
  assert.equal(s.run?.maxRounds, 2);
  assert.equal(s.run?.deadline, 2000 + 10 * 60_000);
});

test("pause then resume preserves round and absolute deadline", () => {
  const s = fresh();
  start(s, 1, 0, "!persist [3 30] ship it");
  settleRound(s, 1, "did one\nCONTINUE: next", 60_000);
  applyInput(s, 2, "boot1", "!persist pause", 120_000);
  assert.equal(s.run?.status, "paused");
  applyInput(s, 3, "boot1", "!persist resume", 240_000); // 2 min paused
  assert.equal(s.run?.status, "active");
  assert.equal(s.run?.round, 2);
  assert.equal(s.run?.deadline, 30 * 60_000);
});

test("resume with exhausted budget does not resume", () => {
  const s = fresh();
  start(s, 1, 0, "!persist [3 30] ship it");
  applyInput(s, 2, "boot1", "!persist pause", 1000);
  applyInput(s, 3, "boot1", "!persist resume", 30 * 60_000); // at deadline
  assert.equal(s.run?.status, "paused");
});

test("stop via input is terminal; a later start replaces it", () => {
  const s = fresh();
  start(s);
  applyInput(s, 2, "boot1", "!persist stop", 1000);
  assert.equal(s.run?.status, "stopped");
  applyInput(s, 3, "boot1", "!persist [1 5] fresh", 2000);
  assert.equal(s.run?.status, "active");
  assert.equal(s.run?.objective, "fresh");
});

test("applyAction: progress records progress, blank note ignored", () => {
  const s = fresh();
  start(s);
  applyAction(s, "progress", "wrote tests");
  assert.equal(s.run?.progress, "wrote tests");
  assert.equal(s.run?.status, "active");
  applyAction(s, "progress", "   ");
  assert.equal(s.run?.progress, "wrote tests");
});

test("applyAction: finish/pause/stop set terminal or paused status", () => {
  for (const [action, status] of [
    ["finish", "done"],
    ["pause", "paused"],
    ["stop", "stopped"],
  ] as const) {
    const s = fresh();
    start(s);
    applyAction(s, action, "reason");
    assert.equal(s.run?.status, status, action);
  }
});

test("applyAction is a no-op with no run or a non-active run", () => {
  const empty = fresh();
  applyAction(empty, "progress", "x");
  assert.equal(empty.run, undefined);
  for (const action of ["progress", "finish", "pause", "stop"] as const) {
    const s = fresh();
    start(s);
    applyAction(s, "finish", "done");
    applyAction(s, action, "late");
    assert.equal(s.run?.status, "done", action);
  }
});

test("settleRound advances on CONTINUE within budget; same taskId is idempotent", () => {
  const s = fresh();
  start(s);
  settleRound(s, 1, "did one\nCONTINUE: next", 1000);
  assert.equal(s.run?.round, 2);
  settleRound(s, 1, "did one\nCONTINUE: next", 2000); // duplicate delivery
  assert.equal(s.run?.round, 2);
  settleRound(s, 2, "did two\nCONTINUE: next", 3000);
  assert.equal(s.run?.round, 3);
});

test("settleRound at round limit or deadline pauses instead of advancing", () => {
  const s = fresh();
  start(s, 1, 0, "!persist [1 30] ship it");
  settleRound(s, 1, "did it\nCONTINUE: more", 1000);
  assert.equal(s.run?.status, "paused");
  assert.equal(s.run?.round, 1);
  const t = fresh();
  start(t);
  settleRound(t, 1, "did it\nCONTINUE: more", 30 * 60_000); // at deadline
  assert.equal(t.run?.status, "paused");
});

test("legacy terminal markers in a final answer end the run", () => {
  const cases: Array<[string, string]> = [
    ["DONE: tests passed", "done"],
    ["STOP: blocked by API", "stopped"],
    ["PAUSE: need a decision", "paused"],
  ];
  for (const [text, status] of cases) {
    const s = fresh();
    start(s);
    settleRound(s, 1, text, 1000);
    assert.equal(s.run?.status, status, text);
    assert.equal(s.run?.round, 1, text);
  }
  const s = fresh(); // terminal marker wins over CONTINUE
  start(s);
  settleRound(s, 1, "DONE: shipped\nCONTINUE: more", 1000);
  assert.equal(s.run?.status, "done");
});

test("three consecutive identical answers pause the run", () => {
  const s = fresh();
  start(s);
  settleRound(s, 1, "same\nCONTINUE: again", 1000);
  settleRound(s, 2, "same\nCONTINUE: again", 2000);
  assert.equal(s.run?.status, "active");
  settleRound(s, 3, "same\nCONTINUE: again", 3000);
  assert.equal(s.run?.status, "paused");
});

test("a different answer resets the identical-answer streak", () => {
  const s = fresh();
  start(s, 1, 0, "!persist [5 30] ship it");
  settleRound(s, 1, "same\nCONTINUE: again", 1000);
  settleRound(s, 2, "same\nCONTINUE: again", 2000);
  settleRound(s, 3, "different\nCONTINUE: again", 3000);
  settleRound(s, 4, "different\nCONTINUE: again", 4000);
  assert.equal(s.run?.status, "active");
});

test("settleRound is a no-op with no run or a paused run", () => {
  const empty = fresh();
  settleRound(empty, 1, "x\nCONTINUE: y", 1000);
  assert.equal(empty.run, undefined);
  const s = fresh();
  start(s);
  applyAction(s, "pause", "hold");
  settleRound(s, 1, "x\nCONTINUE: y", 1000);
  assert.equal(s.run?.status, "paused");
  assert.equal(s.run?.round, 1);
});

test("three failed rounds pause even when diagnostics differ", () => {
  const s = fresh();
  start(s, 1, 0, "!persist [8 30] task");
  for (let i = 1; i <= 3; i++) settleRound(s, i, `ERROR: problem ${i}`, i);
  assert.equal(s.run?.status, "paused");
  assert.match(s.run!.note, /failed/);
});

test("paused final answers consume a round, but a note cannot decide the budget", () => {
  const s = fresh();
  start(s, 1, 0, "!persist [2 5] test");
  settleRound(s, 1, "PAUSE: budget exhausted", 1);
  applyInput(s, 2, "boot1", "!persist resume", 2);
  assert.equal(s.run?.status, "active");
  assert.equal(s.run?.round, 2);
  assert.equal(s.run?.note, "");
  settleRound(s, 2, "PAUSE: waiting", 3);
  applyInput(s, 3, "boot1", "!persist resume", 4);
  assert.equal(s.run?.status, "paused");
});
for (const answer of ["ERROR: issue", "same"])
  test(`guardrail at cap cannot grant another round: ${answer}`, () => {
    const s = fresh();
    start(s);
    for (let i = 1; i <= 3; i++) settleRound(s, i, answer, i);
    applyInput(s, 2, "boot1", "!persist resume", 4);
    assert.equal(s.run?.status, "paused");
  });

test("stop clears a previous pause reason", () => {
  const s = fresh();
  start(s);
  applyInput(s, 2, "boot1", "!persist pause", 1);
  applyInput(s, 3, "boot1", "!persist stop", 2);
  assert.equal(s.run?.status, "stopped");
  assert.equal(s.run?.pauseReason, undefined);
});
