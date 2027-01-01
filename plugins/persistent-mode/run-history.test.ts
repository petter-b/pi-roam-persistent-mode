import assert from "node:assert/strict";
import { test } from "node:test";
import {
  executeAction,
  settleTurn,
  prepareRequest,
  type PersistentState,
} from "./persistent-state.ts";
import {
  formatHistory,
  observeHistory,
  readHistory,
  type HistoryEvent,
  type RunHistory,
} from "./run-history.ts";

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

function requireHistory(state: PersistentState): RunHistory {
  const history = state.history;
  assert.ok(history);
  return history;
}

function requireReadHistory(state: PersistentState): RunHistory {
  const history = readHistory(state);
  assert.ok(history);
  return history;
}

function requireEvent(
  events: readonly HistoryEvent[],
  index: number,
): HistoryEvent {
  const event = index < 0 ? events.at(index) : events[index];
  assert.ok(event);
  return event;
}

await test("legacy adoption omits content and rejects stale resume metadata", () => {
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
  assert.equal(readHistory(state), undefined);
  executeAction(state, {
    boot: "boot",
    input: 1,
    action: "progress",
    note: "next",
    now: 12,
  });
  assert.deepEqual(
    readHistory(state)?.current.events.map((e) => e.at),
    [12],
  );
  delete state.lastResume;
  assert.equal(readHistory(state), undefined);
});

await test("bounded eviction protects pause and resume, preserves commit order and deduplicates retained tasks", () => {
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
  const run = requireReadHistory(state).current;
  assert.equal(run.partial, true);
  assert.equal(run.events.length, 24);
  assert.deepEqual(
    run.events.slice(0, 2).map((e) => e.code),
    ["paused:person", "resume:resumed"],
  );
  assert.equal(run.events.at(-1)?.toolTask, 1000);
  assert.ok(Buffer.byteLength(JSON.stringify(run)) <= 6144);
});

await test("invalid history cannot enter the projection", () => {
  const state = legacy();
  const history = observeHistory(state, 1);
  history.record("checkpoint", 1);
  history.save();
  const valid = structuredClone(requireHistory(state));
  for (const event of [
    { code: "secret" },
    { extra: "secret" },
    { round: -1 },
    { at: 1e20 },
    { toolTask: "secret" },
    { code: "finished:tool" },
  ]) {
    state.history = structuredClone(valid);
    Object.assign(requireEvent(state.history.current.events, 0), event);
    assert.equal(readHistory(state), undefined);
  }
  Object.assign(state, { history: { schema: 2, current: valid.current } });
  assert.equal(readHistory(state), undefined);
});

await test("history reads never mutate state and clearly mark unavailable, partial and replaced records", () => {
  const s = legacy();
  assert.match(formatHistory({}), /No recorded history/);
  assert.match(formatHistory(s), /unavailable/);
  prepareRequest(s, {
    input: 2,
    task: 2,
    now: 2,
    boot: "boot",
    text: "!persist pause",
  });
  prepareRequest(s, {
    input: 3,
    task: 3,
    now: 2000000,
    boot: "boot",
    text: "!persist resume",
  });
  prepareRequest(s, {
    input: 4,
    task: 4,
    now: 2000010,
    boot: "boot",
    text: "!persist secret",
  });
  const before = structuredClone(s);
  assert.match(
    formatHistory(s),
    /Current.*complete history.*Previous.*partial history.*Paused by person.*Resume denied: deadline expired/s,
  );
  assert.deepEqual(s, before);
  Object.assign(requireEvent(requireHistory(s).current.events, 0), {
    code: "secret",
  });
  assert.match(formatHistory(s), /unavailable/);
  assert.doesNotMatch(formatHistory(s), /secret/);
});

await test("saturated histories protect original pause, latest denial and finish through eviction", () => {
  const state: PersistentState = {};
  let input = 0;
  const boot = "boot";
  const command = (text: string) =>
    prepareRequest(state, {
      boot,
      input: ++input,
      task: input,
      text: "!persist " + text,
      now: 20000 - input,
    });
  for (const action of ["pause", "finish"] as const) {
    command("[1 5] " + "🚀".repeat(4000));
    for (let i = 0; i < 1000; i++)
      executeAction(state, {
        boot,
        input,
        action: "progress",
        note: "密".repeat(4000),
        now: 5000,
        toolTask: Number.MAX_SAFE_INTEGER - i,
      });
    executeAction(state, { boot, input, action, note: "secret", now: 5000 });
    for (let i = 0; i < 1000; i++) command("resume");
  }
  const history = requireReadHistory(state);
  const previous = history.previous;
  assert.ok(previous);
  for (const run of [history.current, previous]) {
    assert.equal(run.events.length, 24);
    assert.equal(run.partial, true);
    assert.ok(Buffer.byteLength(JSON.stringify(run)) <= 6144);
  }
  assert.equal(previous.events[0]?.code, "paused:tool");
  assert.equal(previous.events.at(-1)?.code, "resume:round limit reached");
  assert.equal(history.current.events[0]?.code, "finished:tool");
  assert.ok(Buffer.byteLength(JSON.stringify(history)) <= 12544);
  assert.doesNotMatch(JSON.stringify(history), /密|🚀|secret/);
  assert.match(formatHistory(state), /partial history/);
});

function runSaturatedCheckpointSteps(
  s: PersistentState,
  req: { boot: string; input: number; now: number },
  nextTask: () => number,
  sample: () => void,
) {
  for (let i = 0; i < 30; i++) {
    const task = nextTask();
    executeAction(s, {
      ...req,
      action: "progress",
      toolTask: Number.MAX_SAFE_INTEGER - (task - 1),
      note: `${"密".repeat(3999)}${String(i)}`,
    });
    sample();
    prepareRequest(s, { ...req, task, text: undefined });
    sample();
  }
}

function runBaselineCheckpointSteps(
  s: PersistentState,
  req: { boot: string; input: number; now: number },
  nextTask: () => number,
  sample: () => void,
) {
  executeAction(s, { ...req, action: "progress", toolTask: 2, note: "built" });
  sample();
  const firstTurn = nextTask();
  prepareRequest(s, { ...req, task: firstTurn, text: undefined });
  sample();
  settleTurn(s, { ...req, task: firstTurn, stopReason: "stop", text: "built" });
  sample();
  prepareRequest(s, { ...req, task: nextTask(), text: undefined });
  sample();
  executeAction(s, { ...req, action: "finish", note: "tests passed" });
  sample();
}

function measureCheckpointOverhead(saturated: boolean) {
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const s: PersistentState = {};
  let baseline = 0;
  let total = 0;
  let peak = 0;
  let writes = 0;
  let task = 0;
  const sample = () => {
    const { history, ...without } = s;
    assert.ok(history);
    baseline += size(without);
    total += size(s);
    writes++;
    peak = Math.max(peak, size(s) - size(without));
  };
  const inputs = saturated ? 2 : 1;
  for (let input = 1; input <= inputs; input++) {
    const now = saturated ? 8_000_000_000_000_000 : 1_800_000_000_000;
    const req = { boot: "boot", input, now };
    prepareRequest(s, {
      ...req,
      task: ++task,
      text: "!persist [50 5] verify build",
    });
    sample();
    if (saturated) runSaturatedCheckpointSteps(s, req, () => ++task, sample);
    else runBaselineCheckpointSteps(s, req, () => ++task, sample);
  }
  const finalHistory = requireHistory(s);
  return {
    saturated,
    writes,
    baseline,
    total,
    peak,
    final: size(s),
    current: size(finalHistory.current),
    history: size(finalHistory),
  };
}

await test("checkpoint overhead compares the same whole-value writes with history omitted", (t) => {
  for (const saturated of [false, true]) {
    const summary = measureCheckpointOverhead(saturated);
    assert.ok(summary.peak <= 12555);
    t.diagnostic(JSON.stringify(summary));
  }
});

await test("contradictory terminal receipts and missing start records cannot claim complete coverage", () => {
  const state: PersistentState = {};
  prepareRequest(state, {
    input: 1,
    boot: "boot",
    task: 1,
    text: "!persist work",
    now: 0,
  });
  const events = requireHistory(state).current.events;
  events.push({ ...requireEvent(events, 0), code: "finished:tool" });
  assert.equal(readHistory(state), undefined);
  events.length = 0;
  assert.equal(readHistory(state), undefined);
});

await test("no-op preparation and rejected actions leave unavailable history untouched until a receipt", () => {
  for (const shape of ["absent", "inconsistent", "future"] as const) {
    const state = legacy();
    if (shape === "inconsistent") {
      executeAction(state, {
        boot: "boot",
        input: 1,
        action: "progress",
        note: "first",
        now: 2,
      });
      requireHistory(state).current.deadline++;
    }
    if (shape === "future") Object.assign(state, { history: { schema: 2 } });
    const before = structuredClone(state.history);
    prepareRequest(state, {
      boot: "boot",
      input: 1,
      task: 2,
      text: undefined,
      now: 3,
    });
    assert.deepEqual(state.history, before, shape);
    executeAction(state, {
      boot: "boot",
      input: 1,
      action: "finish",
      note: " ",
      now: 4,
    });
    assert.deepEqual(state.history, before, shape);
    assert.match(formatHistory(state), /unavailable/);
    executeAction(state, {
      boot: "boot",
      input: 1,
      action: "progress",
      note: "second",
      now: 5,
    });
    assert.equal(readHistory(state)?.current.partial, true);
    assert.deepEqual(
      readHistory(state)?.current.events.map((e) => e.at),
      [5],
    );
  }
});

await test("status and ordinary preparation do not discard orphaned history or adopt a legacy paused run", () => {
  const orphan: PersistentState = {};
  Object.assign(orphan, { history: { schema: 2 } });
  prepareRequest(orphan, {
    boot: "boot",
    input: 1,
    task: 1,
    text: "ordinary",
    now: 1,
  });
  assert.deepEqual(orphan.history, { schema: 2 });
  const paused = legacy();
  prepareRequest(paused, {
    boot: "boot",
    input: 2,
    task: 2,
    text: "!persist pause",
    now: 2,
  });
  delete paused.history;
  prepareRequest(paused, {
    boot: "boot",
    input: 3,
    task: 3,
    text: "!persist status",
    now: 3,
  });
  assert.equal(paused.history, undefined);
});

await test("a blank action alone does not adopt a history", () => {
  const state = legacy();
  executeAction(state, {
    boot: "boot",
    input: 1,
    action: "pause",
    note: " ",
    now: 1,
  });
  assert.equal(state.history, undefined);
});

for (const counters of [{ round: 2 }, { completedRounds: 1 }])
  await test(
    "reject events ahead of the run header: " + JSON.stringify(counters),
    () => {
      const state = legacy();
      const history = observeHistory(state, 1);
      history.rotate();
      history.record("workPrepared:person");
      history.record("checkpoint", 1);
      history.save();
      Object.assign(
        requireEvent(requireHistory(state).current.events, -1),
        counters,
      );
      assert.match(formatHistory(state), /unavailable/);
      assert.equal(readHistory(state), undefined);
    },
  );

await test("reject regressing counters and complete timelines that lose the latest decision", () => {
  const s: PersistentState = {};
  const req = { boot: "boot", input: 1, task: 1, now: 1 };
  prepareRequest(s, { ...req, text: "!persist task" });
  settleTurn(s, { ...req, text: "working", stopReason: "stop" });
  prepareRequest(s, { ...req, task: 2, text: undefined });
  const events = requireHistory(s).current.events;
  events.splice(2, 0, { ...requireEvent(events, 0), code: "checkpoint" });
  assert.equal(readHistory(s), undefined);
  events.splice(1);
  assert.equal(readHistory(s), undefined);
});

await test("a complete paused history needs a matching pause after the last successful resume", () => {
  const s: PersistentState = {};
  for (const [i, command] of ["task", "pause", "resume", "pause"].entries()) {
    prepareRequest(s, {
      boot: "boot",
      input: i + 1,
      task: i + 1,
      text: "!persist " + command,
      now: i,
    });
  }
  assert.equal(readHistory(s)?.current.partial, false);
  const events = requireHistory(s).current.events;
  requireEvent(events, -1).code = "interrupted:new input";
  assert.equal(readHistory(s), undefined);
  events.pop();
  assert.equal(readHistory(s), undefined);
});

await test("a missing pause cannot claim complete coverage, but partial legacy coverage is valid", () => {
  const s: PersistentState = {};
  prepareRequest(s, {
    boot: "boot",
    input: 1,
    task: 1,
    text: "!persist task",
    now: 1,
  });
  prepareRequest(s, {
    boot: "boot",
    input: 2,
    task: 2,
    text: "!persist pause",
    now: 2,
  });
  requireHistory(s).current.events.pop();
  assert.match(formatHistory(s), /unavailable/);
  requireHistory(s).current.partial = true;
  assert.match(formatHistory(s), /partial history/);
});

await test("malformed authoritative lastResume is not equivalent to an absent attempt", () => {
  const s: PersistentState = {};
  prepareRequest(s, {
    boot: "boot",
    input: 1,
    task: 1,
    text: "!persist task",
    now: 1,
  });
  assert.ok(readHistory(s));
  for (const lastResume of [{}, null, []]) {
    Object.assign(s, { lastResume });
    assert.equal(readHistory(s), undefined);
    assert.match(formatHistory(s), /unavailable/);
  }
});

const firstRequest = {
  boot: "boot",
  input: 1,
  task: 1,
  now: 1,
  text: "!persist task",
};

function startedRun(): PersistentState {
  const state: PersistentState = {};
  prepareRequest(state, firstRequest);
  return state;
}

for (const action of ["finish", "stop"] as const)
  await test(
    "complete history rejects work after " +
      action +
      " but permits denied resumes",
    () => {
      const state = startedRun();
      executeAction(state, { ...firstRequest, action, note: "verified" });
      prepareRequest(state, {
        ...firstRequest,
        input: 2,
        task: 2,
        now: 2,
        text: "!persist resume",
      });
      assert.equal(readHistory(state)?.current.partial, false);
      const events = requireHistory(state).current.events;
      events.push({ ...requireEvent(events, -1), code: "checkpoint" });
      assert.equal(readHistory(state), undefined);
    },
  );

await test("an active history cannot end with an unresolved pause", () => {
  const state = startedRun();
  const events = requireHistory(state).current.events;
  events.push({ ...requireEvent(events, 0), code: "paused:person" });
  assert.equal(readHistory(state), undefined);
});

await test("automatic preparation needs adjacent request evidence unless history is partial", () => {
  const state = startedRun();
  settleTurn(state, { ...firstRequest, stopReason: "stop", text: "more" });
  prepareRequest(state, { ...firstRequest, task: 2, text: undefined });
  const run = requireHistory(state).current;
  assert.equal(run.events.at(-1)?.code, "workPrepared:automatic");
  run.events.splice(1, 1);
  assert.equal(readHistory(state), undefined);
  run.partial = true;
  assert.ok(readHistory(state));
});

await test("a request cannot target a round beyond the header even before another receipt", () => {
  const state = startedRun();
  executeAction(state, { ...firstRequest, action: "finish", note: "done" });
  const events = requireHistory(state).current.events;
  events.splice(1, 0, {
    ...requireEvent(events, 1),
    code: "continueRequested",
  });
  assert.equal(readHistory(state), undefined);
});

await test("malformed authoritative resume metadata omits optional history without blocking settlement", () => {
  for (const lastResume of [null, false, 0, "", {}, []]) {
    const state = startedRun();
    Object.assign(state, { lastResume });
    executeAction(state, {
      ...firstRequest,
      action: "progress",
      note: "built",
    });
    assert.equal(state.run?.progress, "built");
    assert.equal(state.history, undefined);
    settleTurn(state, {
      ...firstRequest,
      stopReason: "stop",
      text: "DONE: verified",
    });
    assert.equal(state.run.status, "done");
    assert.equal(state.run.completedRounds, 1);
    assert.equal(state.history, undefined);
    assert.equal(state.lastResume, lastResume);
    prepareRequest(state, {
      ...firstRequest,
      input: 2,
      task: 2,
      text: "!persist replacement",
    });
    assert.equal(readHistory(state)?.current.partial, false);
    assert.equal(readHistory(state)?.previous, undefined);
  }
});
