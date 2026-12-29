import { formatStatusSnapshot } from "./status-card.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  executeAction,
  handleRunEnd,
  prepareRequest,
  recordToolFailure,
  settleTurn,
  type PersistentState,
} from "./persistent-state.ts";

const fresh = (): PersistentState => ({});
const request = (
  s: PersistentState,
  input = 1,
  now = 0,
  text: string | undefined = "!persist [3 30] ship it",
  boot = "boot1",
  task = input,
) => prepareRequest(s, { input, boot, task, text, now });

const settle = (
  s: PersistentState,
  task: number,
  text: string,
  now: number,
  opts: { boot?: string; input?: number; stopReason?: string } = {},
) => {
  const input = opts.input ?? s.input ?? 1;
  const boot = opts.boot ?? "boot1";
  prepareRequest(s, { input, boot, task, text: undefined, now });
  return settleTurn(s, {
    boot,
    input,
    task,
    stopReason: opts.stopReason ?? "stop",
    text,
    now,
  });
};

test("start: bracket budget, round 1, deadline from now, returns prompt", () => {
  const s = fresh();
  const prompt = request(s);
  assert.match(prompt ?? "", /Persistent mode:/);
  assert.equal(s.run?.objective, "ship it");
  assert.equal(s.run?.status, "active");
  assert.equal(s.run?.round, 1);
  assert.equal(s.run?.maxRounds, 3);
  assert.equal(s.run?.deadline, 30 * 60_000);
  assert.equal(s.run?.progress, "");
});

test("start: defaults 5 rounds / 30 minutes; invalid input starts nothing", () => {
  const s = fresh();
  request(s, 1, 1000, "!persist ship it");
  assert.equal(s.run?.maxRounds, 5);
  assert.equal(s.run?.deadline, 1000 + 30 * 60_000);
  const bad = fresh();
  assert.match(request(bad, 1, 0, "!persist [0 30] ship it") ?? "", /Usage:/);
  assert.match(request(bad, 2, 0, "!persist") ?? "", /Usage:/);
  assert.equal(bad.run, undefined);
});

test("duplicate inputId with same boot is a no-op", () => {
  const s = fresh();
  request(s, 7, 0);
  const before = { ...s.run };
  request(s, 7, 5000, "!persist [9 99] other", "boot1", 7);
  assert.deepEqual({ ...s.run }, before);
});

test("same inputId with a new boot pauses and returns restart notice", () => {
  const s = fresh();
  request(s, 7, 0);
  const prompt = request(s, 7, 5000, "!persist [3 30] ship it", "boot2", 8);
  assert.equal(s.run?.status, "paused");
  assert.equal(s.run?.round, 1);
  assert.match(prompt ?? "", /Worker restarted/);
});

test("undefined text is an interruption: pauses the active run", () => {
  const s = fresh();
  request(s);
  prepareRequest(s, {
    input: 2,
    boot: "boot1",
    task: 2,
    text: undefined,
    now: 1000,
  });
  assert.equal(s.run?.status, "paused");
  assert.equal(s.run?.round, 1);
  assert.equal(
    prepareRequest(fresh(), {
      input: 2,
      boot: "boot1",
      task: 2,
      text: undefined,
      now: 1000,
    }),
    undefined,
  );
});

test("a new person command replaces an active run", () => {
  const s = fresh();
  request(s, 1, 0);
  settle(s, 1, "did one\nCONTINUE: next", 1000);
  assert.equal(s.run?.round, 2);
  request(s, 2, 2000, "!persist [2 10] different goal");
  assert.equal(s.run?.objective, "different goal");
  assert.equal(s.run?.round, 1);
  assert.equal(s.run?.maxRounds, 2);
  assert.equal(s.run?.deadline, 2000 + 10 * 60_000);
});

test("pause then resume preserves round and absolute deadline", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [3 30] ship it");
  settle(s, 1, "did one\nCONTINUE: next", 60_000);
  request(s, 2, 120_000, "!persist pause");
  assert.equal(s.run?.status, "paused");
  request(s, 3, 240_000, "!persist resume");
  assert.equal(s.run?.status, "active");
  assert.equal(s.run?.round, 2);
  assert.equal(s.run?.deadline, 30 * 60_000);
});

test("resume with exhausted budget does not resume", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [3 30] ship it");
  request(s, 2, 1000, "!persist pause");
  const prompt = request(s, 3, 30 * 60_000, "!persist resume");
  assert.equal(s.run?.status, "paused");
  assert.match(prompt ?? "", /Budget exhausted/);
});

test("stop via input is terminal; a later start replaces it", () => {
  const s = fresh();
  request(s);
  request(s, 2, 1000, "!persist stop");
  assert.equal(s.run?.status, "stopped");
  request(s, 3, 2000, "!persist [1 5] fresh");
  assert.equal(s.run?.status, "active");
  assert.equal(s.run?.objective, "fresh");
});

test("executeAction: progress records progress, blank note ignored, fences boot/input/notice", () => {
  const s = fresh();
  request(s);
  executeAction(s, {
    boot: "boot1",
    input: 1,
    action: "progress",
    note: "wrote tests",
  });
  assert.equal(s.run?.progress, "wrote tests");
  assert.equal(s.run?.status, "active");
  executeAction(s, {
    boot: "boot1",
    input: 1,
    action: "progress",
    note: "   ",
  });
  assert.equal(s.run?.progress, "wrote tests");
  assert.equal(
    executeAction(s, {
      boot: "boot2",
      input: 1,
      action: "finish",
      note: "stale boot",
    }),
    "No active persistent run for this input.",
  );
  assert.equal(s.run?.status, "active");
});

test("executeAction: finish/pause/stop set terminal or paused status", () => {
  for (const [action, status] of [
    ["finish", "done"],
    ["pause", "paused"],
    ["stop", "stopped"],
  ] as const) {
    const s = fresh();
    request(s);
    const out = executeAction(s, {
      boot: "boot1",
      input: 1,
      action,
      note: "reason",
    });
    assert.equal(s.run?.status, status, action);
    assert.equal(out, formatStatusSnapshot(s.run));
  }
});

test("executeAction is rejected with no run or a non-active run", () => {
  const empty = fresh();
  assert.equal(
    executeAction(empty, {
      boot: "boot1",
      input: 1,
      action: "progress",
      note: "x",
    }),
    "No active persistent run for this input.",
  );
  for (const action of ["progress", "finish", "pause", "stop"] as const) {
    const s = fresh();
    request(s);
    executeAction(s, { boot: "boot1", input: 1, action: "finish", note: "ok" });
    assert.equal(
      executeAction(s, { boot: "boot1", input: 1, action, note: "late" }),
      "No active persistent run for this input.",
      action,
    );
    assert.equal(s.run?.status, "done", action);
  }
});

test("settleTurn advances within budget and returns continuation; same taskId is idempotent", () => {
  const s = fresh();
  request(s);
  const cont = settle(s, 1, "did one\nCONTINUE: next", 1000);
  assert.match(cont ?? "", /Round 2\/3/);
  assert.equal(s.run?.round, 2);
  const checkpoint = structuredClone(s);
  assert.equal(
    settleTurn(s, {
      boot: "boot1",
      input: 1,
      task: 1,
      stopReason: "stop",
      text: "did one",
      now: 2000,
    }),
    cont,
  );
  assert.deepEqual(s, checkpoint);
  assert.equal(s.run?.round, 2);
  const cont2 = settle(s, 2, "did two\nCONTINUE: next", 3000);
  assert.match(cont2 ?? "", /Round 3\/3/);
  assert.equal(s.run?.round, 3);
});

test("settleTurn at round limit or deadline pauses instead of continuing", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [1 30] ship it");
  assert.equal(settle(s, 1, "did it\nCONTINUE: more", 1000), undefined);
  assert.equal(s.run?.status, "paused");
  assert.equal(s.run?.round, 1);
  const t = fresh();
  request(t);
  assert.equal(settle(t, 1, "did it\nCONTINUE: more", 30 * 60_000), undefined);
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
    request(s);
    assert.equal(settle(s, 1, text, 1000), undefined);
    assert.equal(s.run?.status, status, text);
    assert.equal(s.run?.round, 1, text);
  }
  const s = fresh();
  request(s);
  settle(s, 1, "DONE: shipped\nCONTINUE: more", 1000);
  assert.equal(s.run?.status, "done");
});

test("three consecutive identical answers pause the run", () => {
  const s = fresh();
  request(s);
  settle(s, 1, "same\nCONTINUE: again", 1000);
  settle(s, 2, "same\nCONTINUE: again", 2000);
  assert.equal(s.run?.status, "active");
  settle(s, 3, "same\nCONTINUE: again", 3000);
  assert.equal(s.run?.status, "paused");
});

test("a different answer resets the identical-answer streak", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [5 30] ship it");
  settle(s, 1, "same\nCONTINUE: again", 1000);
  settle(s, 2, "same\nCONTINUE: again", 2000);
  settle(s, 3, "different\nCONTINUE: again", 3000);
  settle(s, 4, "different\nCONTINUE: again", 4000);
  assert.equal(s.run?.status, "active");
});

test("three failed rounds pause via tool errors or error prefixes", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [8 30] task");
  for (let i = 1; i <= 3; i++) settle(s, i, `ERROR: problem ${i}`, i);
  assert.equal(s.run?.status, "paused");
  assert.match(s.run!.note, /failed/);

  const t = fresh();
  request(t, 1, 0, "!persist [8 30] task");
  for (let i = 1; i <= 3; i++) {
    prepareRequest(t, {
      input: 1,
      boot: "boot1",
      task: i,
      text: undefined,
      now: i,
    });
    recordToolFailure(t, i);
    settleTurn(t, {
      boot: "boot1",
      input: 1,
      task: i,
      stopReason: "stop",
      text: `try ${i}`,
      now: i,
    });
  }
  assert.equal(t.run?.status, "paused");
  assert.equal(t.run?.pauseReason, "failure");
});

test("paused final answers consume a round, but a note cannot decide the budget", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [2 5] test");
  settle(s, 1, "PAUSE: budget exhausted", 1);
  request(s, 2, 2, "!persist resume");
  assert.equal(s.run?.status, "active");
  assert.equal(s.run?.round, 2);
  assert.equal(s.run?.note, "");
  settle(s, 2, "PAUSE: waiting", 3);
  request(s, 3, 4, "!persist resume");
  assert.equal(s.run?.status, "paused");
});

for (const answer of ["ERROR: issue", "same"])
  test(`guardrail at cap cannot grant another round: ${answer}`, () => {
    const s = fresh();
    request(s);
    for (let i = 1; i <= 3; i++) settle(s, i, answer, i);
    request(s, 2, 4, "!persist resume");
    assert.equal(s.run?.status, "paused");
  });

test("stop clears a previous pause reason", () => {
  const s = fresh();
  request(s);
  request(s, 2, 1, "!persist pause");
  request(s, 3, 2, "!persist stop");
  assert.equal(s.run?.status, "stopped");
  assert.equal(s.run?.pauseReason, undefined);
});

test("handleRunEnd preserves queued status/pause/resume and interrupts otherwise", () => {
  for (const cmd of ["!persist status", "!persist pause", "!persist resume"]) {
    const s = fresh();
    request(s);
    handleRunEnd(s, {
      task: 1,
      kind: "answered",
      nextInput: 2,
      nextText: cmd,
    });
    assert.equal(s.run?.status, "active", cmd);
  }
  const s = fresh();
  request(s);
  handleRunEnd(s, {
    task: 1,
    kind: "unanswered",
    reason: "aborted",
    nextInput: undefined,
    nextText: undefined,
  });
  assert.equal(s.run?.status, "paused");
  assert.equal(s.run?.note, "Run ended: aborted");
});

test("stale input, boot or task cannot settle a new generation", () => {
  const s = fresh();
  request(s);
  const current = {
    boot: "boot1",
    input: 1,
    task: 1,
    now: 5,
    text: "DONE: stale",
    stopReason: "stop",
  };
  const before = structuredClone(s);
  for (const stale of [
    { input: 2 },
    { input: undefined },
    { boot: "other" },
    { task: 2 },
  ]) {
    assert.equal(settleTurn(s, { ...current, ...stale }), undefined);
    assert.deepEqual(s, before);
  }
});
test("stale tools cannot finish a replaced objective", () => {
  const s = fresh();
  request(s);
  request(s, 2, 1, "!persist new");
  const before = structuredClone(s);
  executeAction(s, {
    boot: "boot1",
    input: 1,
    action: "finish",
    note: "old result",
  });
  assert.deepEqual(s, before);
});
test("a non-stop generation does not authorize another round", () => {
  const s = fresh();
  request(s);
  assert.equal(
    settle(s, 1, "unfinished", 1, { stopReason: "length" }),
    undefined,
  );
  assert.equal(s.run?.pauseReason, "interrupted");
  assert.equal(s.run?.completedRounds, 0);
});
test("a late final answer cannot change a paused checkpoint", () => {
  const s = fresh();
  request(s);
  request(s, 2, 1, "!persist pause");
  const before = structuredClone(s);
  assert.equal(settle(s, 2, "DONE: late", 2), undefined);
  assert.deepEqual(s, before);
});
test("start refuses a nonfinite clock before granting a budget", () => {
  const s = fresh();
  assert.throws(() => request(s, 1, NaN), /finite/);
  assert.equal(s.run, undefined);
});

test("settling without a persistent run leaves the document empty", () => {
  const s = fresh();
  assert.equal(
    settleTurn(s, {
      boot: "boot1",
      input: 1,
      task: 1,
      stopReason: "stop",
      text: "ordinary reply",
      now: 1,
    }),
    undefined,
  );
  assert.deepEqual(s, {});
});

test("legacy report checkpoints stay read-only regardless of saved wording", () => {
  const s = fresh();
  request(s);
  s.notice = "untrusted wording";
  const prompt = request(s);
  assert.match(prompt ?? "", /status only/);
  assert.doesNotMatch(prompt ?? "", /untrusted wording/);
  assert.match(
    executeAction(s, {
      boot: "boot1",
      input: 1,
      action: "finish",
      note: "not allowed",
    }),
    /No active/,
  );
  assert.equal(s.run?.status, "active");
});

test("redundant resume reports active state without consuming work or resetting guardrails", () => {
  const s = fresh();
  request(s);
  settle(s, 1, "ERROR: failed", 1);
  const checkpoint = structuredClone(s.run);
  assert.match(request(s, 2, 2, "!persist resume") ?? "", /already active/i);
  assert.match(settle(s, 2, "STOP: report only", 3) ?? "", /Round 2\/3/);
  assert.deepEqual(s.run, checkpoint);
});

for (const [marker, status] of [
  ["DONE:", "paused"],
  ["PAUSE:", "paused"],
  ["STOP:", "stopped"],
] as const)
  test(`bare ${marker} leaves the run ${status}`, () => {
    const s = fresh();
    request(s);
    assert.equal(settle(s, 1, marker, 1), undefined);
    assert.equal(s.run?.status, status);
    assert.equal(s.run?.note, "Missing evidence or reason.");
    assert.equal(s.run?.completedRounds, 1);
  });
for (const [kind, answers, reason] of [
  ["empty", ["", "  ", "\n"], "failure"],
  ["FAILED prefix", ["FAILED: a", "failed: b", "Failed: c"], "failure"],
  ["whitespace", ["x y", "x\t y", "  x\n y "], "repetition"],
  [
    "2000-character prefix",
    ["a", "b", "c"].map((suffix) => "x".repeat(2000) + suffix),
    "repetition",
  ],
] as const)
  test(`guardrail pauses after three answers: ${kind}`, () => {
    const s = fresh();
    request(s, 1, 0, "!persist [4 5] test");
    for (const [i, text] of answers.entries()) {
      assert.equal(s.run?.status, "active");
      settle(s, i + 1, text, i + 1);
    }
    assert.equal(s.run?.pauseReason, reason);
    assert.equal(s.run?.completedRounds, 3);
  });

test("legacy report mode fences tool and settlement callbacks before request preparation", () => {
  const s = fresh();
  request(s);
  s.notice = "legacy report";
  const before = structuredClone(s.run);
  recordToolFailure(s, 1);
  assert.equal(s.run?.failed, false);
  assert.match(
    executeAction(s, {
      boot: "boot1",
      input: 1,
      action: "finish",
      note: "unexpected",
    }),
    /No active/,
  );
  assert.match(
    settleTurn(s, {
      boot: "boot1",
      input: 1,
      task: 1,
      now: 2,
      text: "DONE: report",
      stopReason: "stop",
    }) ?? "",
    /Round 1\/3/,
  );
  assert.deepEqual(s.run, before);
  assert.equal(s.notice, undefined);
});

test("expired resume preserves interruption and records the attempt, not the retry", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [10 1] ship");
  request(s, 2, 1, "question");
  const paused = structuredClone(s.run);
  for (const now of [60000, 70000]) {
    const prompt = request(s, 3, now, "!persist resume")!;
    assert.match(prompt, /deadline expired/);
    assert.match(prompt, /"attemptedAt":"1970-01-01T00:01:00.000Z"/);
    assert.match(prompt, /"remainingMs":0/);
    assert.deepEqual(s.run, paused);
  }
  assert.match(request(s, 4, 80000, "!persist status")!, /deadline expired/);
  assert.doesNotMatch(request(s, 5, 80001, "!persist new")!, /lastResume/);
});

test("resume distinguishes round cap from time and confirms success", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [1 1] ship");
  request(s, 2, 1, "!persist pause");
  assert.match(request(s, 3, 2, "!persist resume")!, /"outcome":"resumed"/);
  settle(s, 3, "PAUSE: blocked", 3);
  const denied = request(s, 4, 4, "!persist resume")!;
  assert.match(denied, /round limit reached/);
  assert.match(denied, /"remainingMs":59996/);
});

test("extra bangs ask for confirmation without authorizing the embedded work", () => {
  const s = fresh();
  request(s);
  const prompt = request(s, 2, 10, "!!persist [10 30] publish")!;
  assert.match(prompt, /no persistent run started/i);
  assert.match(prompt, /confirm/i);
  assert.equal(s.run?.status, "paused");
  assert.equal(s.run?.completedRounds, 0);
  assert.equal(s.run?.objective, "ship it");
  assert.equal(settle(s, 2, "DONE: no", 20), undefined);
});

for (const [command, advice] of [
  ["!!!persist ship", /one !/],
  ["!persist [4] ship", /1–50 rounds.*1–180/],
  ["!persist [51 1] ship", /1–50 rounds.*1–180/],
  ["!persist start", /missing objective/i],
  ["!persist start [4 15]", /missing objective/i],
] as const)
  test(`specific report only: ${command}`, () => {
    const s = fresh();
    const prompt = request(s, 1, 0, command)!;
    assert.match(prompt, advice);
    assert.match(prompt, /No persistent run started/);
    assert.match(prompt, /confirm/);
    if (!command.startsWith("!!")) assert.doesNotMatch(prompt, /one !/);
    assert.equal(s.run, undefined);
    assert.equal(settle(s, 1, "DONE: no", 10), undefined);
  });

test("resume without an objective reports only the attempt", () => {
  const s = fresh();
  const prompt = request(s, 1, 42, "!persist resume")!;
  assert.match(prompt, /No persistent objective/);
  assert.doesNotMatch(prompt, /completedRounds|deadline/);
  assert.equal(s.run, undefined);
  assert.deepEqual(s.lastResume, {
    attemptedAt: new Date(42).toISOString(),
    outcome: "no objective",
  });
});

for (const [answer, outcome] of [
  ["DONE: verified", "done"],
  ["STOP: halt", "stopped"],
] as const)
  test(`resume reports ${outcome} without reopening the run`, () => {
    const s = fresh();
    request(s);
    settle(s, 1, answer, 1);
    const saved = structuredClone(s.run);
    request(s, 2, 2, "!persist resume");
    assert.equal(s.lastResume?.outcome, outcome);
    assert.deepEqual(s.run, saved);
  });

test("deadline takes precedence when both limits are exhausted", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [1 1] ship");
  settle(s, 1, "PAUSE: waiting", 1);
  request(s, 2, 60000, "!persist resume");
  assert.equal(s.run?.completedRounds, 1);
  assert.equal(s.lastResume?.outcome, "deadline expired");
  assert.equal(s.run?.status, "paused");
});
