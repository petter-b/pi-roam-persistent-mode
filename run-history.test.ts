import assert from "node:assert/strict";
import { test } from "node:test";
import {
  executeAction,
  settleTurn,
  prepareRequest,
  type PersistentState,
} from "./persistent-state.ts";
import { formatHistory, observeHistory, readHistory } from "./run-history.ts";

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

test("history reads never mutate state and clearly mark unavailable, partial and replaced records", () => {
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
  Object.assign(s.history!.current.events[0], { code: "secret" });
  assert.match(formatHistory(s), /unavailable/);
  assert.doesNotMatch(formatHistory(s), /secret/);
});
test("saturated histories protect original pause, latest denial and finish through eviction", () => {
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
  const history = readHistory(state)!;
  for (const run of [history.current, history.previous!]) {
    assert.equal(run.events.length, 24);
    assert.equal(run.partial, true);
    assert.ok(Buffer.byteLength(JSON.stringify(run)) <= 6144);
  }
  assert.equal(history.previous?.events[0].code, "paused:tool");
  assert.equal(
    history.previous?.events.at(-1)?.code,
    "resume:round limit reached",
  );
  assert.equal(history.current.events[0].code, "finished:tool");
  assert.ok(Buffer.byteLength(JSON.stringify(history)) <= 12544);
  assert.doesNotMatch(JSON.stringify(history), /密|🚀|secret/);
  assert.match(formatHistory(state), /partial history/);
});

test("checkpoint overhead compares the same whole-value writes with history omitted", (t) => {
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  for (const saturated of [false, true]) {
    const s: PersistentState = {};
    let baseline = 0,
      total = 0,
      peak = 0,
      writes = 0;
    function sample() {
      const { history, ...without } = s;
      assert.ok(history);
      baseline += size(without);
      total += size(s);
      writes++;
      peak = Math.max(peak, size(s) - size(without));
    }
    let task = 0;
    for (let input = 1; input <= (saturated ? 2 : 1); input++) {
      const now = saturated ? 8000000000000000 : 1800000000000;
      const req = { boot: "boot", input, now };
      prepareRequest(s, {
        ...req,
        task: ++task,
        text: "!persist [50 5] verify build",
      });
      sample();
      if (saturated) {
        for (let i = 0; i < 30; i++) {
          executeAction(s, {
            ...req,
            action: "progress",
            toolTask: Number.MAX_SAFE_INTEGER - task,
            note: "密".repeat(3999) + i,
          });
          sample();
          prepareRequest(s, { ...req, task: ++task, text: undefined });
          sample();
        }
      } else {
        executeAction(s, {
          ...req,
          action: "progress",
          toolTask: 2,
          note: "built",
        });
        sample();
        prepareRequest(s, { ...req, task: ++task, text: undefined });
        sample();
        settleTurn(s, { ...req, task, stopReason: "stop", text: "built" });
        sample();
        prepareRequest(s, { ...req, task: ++task, text: undefined });
        sample();
        executeAction(s, { ...req, action: "finish", note: "tests passed" });
        sample();
      }
    }
    assert.ok(peak <= 12555);
    t.diagnostic(
      JSON.stringify({
        saturated,
        writes,
        baseline,
        total,
        peak,
        final: size(s),
        current: size(s.history!.current),
        history: size(s.history),
      }),
    );
  }
});

test("contradictory terminal receipts and missing start records cannot claim complete coverage", () => {
  const state: PersistentState = {};
  prepareRequest(state, {
    input: 1,
    boot: "boot",
    task: 1,
    text: "!persist work",
    now: 0,
  });
  const events = state.history!.current.events;
  events.push({ ...events[0], code: "finished:tool" });
  assert.equal(readHistory(state), undefined);
  events.length = 0;
  assert.equal(readHistory(state), undefined);
});
test("no-op preparation and rejected actions leave unavailable history untouched until a receipt", () => {
  for (const shape of ["absent", "inconsistent", "future"]) {
    const state = legacy();
    if (shape === "inconsistent") {
      executeAction(state, {
        boot: "boot",
        input: 1,
        action: "progress",
        note: "first",
        now: 2,
      });
      state.history!.current.deadline++;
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
test("status and ordinary preparation do not discard orphaned history or adopt a legacy paused run", () => {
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
test("a blank action alone does not adopt a history", () => {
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
  test(
    "reject events ahead of the run header: " + JSON.stringify(counters),
    () => {
      const state = legacy();
      const history = observeHistory(state, 1);
      history.rotate();
      history.record("workPrepared:person");
      history.record("checkpoint", 1);
      history.save();
      Object.assign(state.history!.current.events.at(-1)!, counters);
      assert.match(formatHistory(state), /unavailable/);
      assert.equal(readHistory(state), undefined);
    },
  );
test("reject regressing counters and complete timelines that lose the latest decision", () => {
  const s: PersistentState = {};
  const req = { boot: "boot", input: 1, task: 1, now: 1 };
  prepareRequest(s, { ...req, text: "!persist task" });
  settleTurn(s, { ...req, text: "working", stopReason: "stop" });
  prepareRequest(s, { ...req, task: 2, text: undefined });
  const events = s.history!.current.events;
  events.splice(2, 0, { ...events[0], code: "checkpoint" });
  assert.equal(readHistory(s), undefined);
  events.splice(1);
  assert.equal(readHistory(s), undefined);
});
test("a complete paused history needs a matching pause after the last successful resume", () => {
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
  const events = s.history!.current.events;
  events.at(-1)!.code = "interrupted:new input";
  assert.equal(readHistory(s), undefined);
  events.pop();
  assert.equal(readHistory(s), undefined);
});
test("a missing pause cannot claim complete coverage, but partial legacy coverage is valid", () => {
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
  s.history!.current.events.pop();
  assert.match(formatHistory(s), /unavailable/);
  s.history!.current.partial = true;
  assert.match(formatHistory(s), /partial history/);
});
test("malformed authoritative lastResume is not equivalent to an absent attempt", () => {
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
  test(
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
      const events = state.history!.current.events;
      events.push({ ...events.at(-1)!, code: "checkpoint" });
      assert.equal(readHistory(state), undefined);
    },
  );
test("an active history cannot end with an unresolved pause", () => {
  const state = startedRun();
  const events = state.history!.current.events;
  events.push({ ...events[0], code: "paused:person" });
  assert.equal(readHistory(state), undefined);
});
test("automatic preparation needs adjacent request evidence unless history is partial", () => {
  const state = startedRun();
  settleTurn(state, { ...firstRequest, stopReason: "stop", text: "more" });
  prepareRequest(state, { ...firstRequest, task: 2, text: undefined });
  const run = state.history!.current;
  assert.equal(run.events.at(-1)?.code, "workPrepared:automatic");
  run.events.splice(1, 1);
  assert.equal(readHistory(state), undefined);
  run.partial = true;
  assert.ok(readHistory(state));
});
test("a request cannot target a round beyond the header even before another receipt", () => {
  const state = startedRun();
  executeAction(state, { ...firstRequest, action: "finish", note: "done" });
  const events = state.history!.current.events;
  events.splice(1, 0, { ...events[1], code: "continueRequested" });
  assert.equal(readHistory(state), undefined);
});
test("malformed authoritative resume metadata omits optional history without blocking settlement", () => {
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
    assert.equal(state.run?.status, "done");
    assert.equal(state.run?.completedRounds, 1);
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
