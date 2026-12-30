import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareRequest, type PersistentState } from "./persistent-state.ts";
import { observeHistory, readHistory } from "./run-history.ts";

function legacy(): PersistentState {
  const state: PersistentState = {};
  prepareRequest(state, {
    boot: "boot",
    input: 1,
    task: 1,
    text: "!persist secret🚀",
    now: 0,
  });
  delete state.history;
  return state;
}

test("legacy adoption omits content and rejects stale resume metadata", () => {
  const state = legacy();
  assert.equal(readHistory(state), undefined);
  const history = observeHistory(state, 10);
  history.record("checkpoint", 1);
  history.save();
  assert.equal(readHistory(state)?.current.partial, true);
  assert.doesNotMatch(JSON.stringify(state.history), /secret|🚀/);
  state.lastResume = {
    attemptedAt: new Date(1).toISOString(),
    outcome: "already active",
  };
  assert.equal(readHistory(state), undefined);
  observeHistory(state, 11).save();
  assert.deepEqual(readHistory(state)?.current.events, []);
  delete state.lastResume;
  assert.equal(readHistory(state), undefined);
});

test("bounded eviction protects pause and resume, preserves commit order and deduplicates retained tasks", () => {
  const state = legacy();
  const history = observeHistory(state, 10);
  history.rotate();
  history.record("paused:person");
  state.lastResume = {
    attemptedAt: new Date(10).toISOString(),
    outcome: "resumed",
  };
  history.record("resume:resumed");
  for (let id = 1; id <= 1000; id++) history.record("checkpoint", id);
  history.record("checkpoint", 999);
  history.save();
  const run = readHistory(state)!.current;
  assert.equal(run.partial, true);
  assert.equal(run.events.length, 24);
  assert.deepEqual(
    run.events.slice(0, 2).map((e) => e.code),
    ["paused:person", "resume:resumed"],
  );
  assert.equal(run.events.at(-1)?.toolTask, 1000);
  assert.ok(Buffer.byteLength(JSON.stringify(run)) <= 6144);
});

test("invalid history cannot enter the projection", () => {
  const state = legacy();
  const history = observeHistory(state, 1);
  history.record("checkpoint", 1);
  history.save();
  const valid = structuredClone(state.history!);
  for (const event of [
    { code: "secret" },
    { extra: "secret" },
    { round: -1 },
    { at: 1e20 },
    { toolTask: "secret" },
    { code: "finished:tool" },
  ]) {
    state.history = structuredClone(valid);
    Object.assign(state.history.current.events[0], event);
    assert.equal(readHistory(state), undefined);
  }
  Object.assign(state, { history: { schema: 2, current: valid.current } });
  assert.equal(readHistory(state), undefined);
});
