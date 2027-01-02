import { formatStatusSnapshot } from "./status-card.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  executeAction,
  handleRunEnd,
  prepareRequest,
  recordToolFailure,
  settleTurn,
  type PersistentRun,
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

function currentRun(s: PersistentState): PersistentRun {
  assert.ok(s.run);
  return s.run;
}

function requirePrompt(prompt: string | undefined): string {
  assert.ok(prompt !== undefined);
  return prompt;
}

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

await test("start: bracket budget, round 1, deadline from now, returns prompt", () => {
  const s = fresh();
  const prompt = request(s);
  assert.match(prompt ?? "", /Persistent mode:/);
  const run = currentRun(s);
  assert.equal(run.objective, "ship it");
  assert.equal(run.status, "active");
  assert.equal(run.round, 1);
  assert.equal(run.maxRounds, 3);
  assert.equal(run.deadline, 30 * 60_000);
  assert.equal(run.progress, "");
});

await test("start: defaults 5 rounds / 30 minutes; invalid input starts nothing", () => {
  const s = fresh();
  request(s, 1, 1000, "!persist ship it");
  const run = currentRun(s);
  assert.equal(run.maxRounds, 5);
  assert.equal(run.deadline, 1000 + 30 * 60_000);
  const bad = fresh();
  assert.match(request(bad, 1, 0, "!persist [0 30] ship it") ?? "", /Usage:/);
  assert.match(request(bad, 2, 0, "!persist") ?? "", /Usage:/);
  assert.equal(bad.run, undefined);
});

await test("duplicate inputId with same boot is a no-op", () => {
  const s = fresh();
  request(s, 7, 0);
  const before = { ...s.run };
  request(s, 7, 5000, "!persist [9 99] other", "boot1", 7);
  assert.deepEqual({ ...s.run }, before);
});

await test("same inputId with a new boot pauses and returns restart notice", () => {
  const s = fresh();
  request(s, 7, 0);
  const prompt = request(s, 7, 5000, "!persist [3 30] ship it", "boot2", 8);
  const run = currentRun(s);
  assert.equal(run.status, "paused");
  assert.equal(run.round, 1);
  assert.match(prompt ?? "", /Worker restarted/);
});

await test("undefined text is an interruption: pauses the active run", () => {
  const s = fresh();
  request(s);
  prepareRequest(s, {
    input: 2,
    boot: "boot1",
    task: 2,
    text: undefined,
    now: 1000,
  });
  const run = currentRun(s);
  assert.equal(run.status, "paused");
  assert.equal(run.round, 1);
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

await test("a new person command replaces an active run", () => {
  const s = fresh();
  request(s, 1, 0);
  settle(s, 1, "did one\nCONTINUE: next", 1000);
  assert.equal(currentRun(s).round, 2);
  request(s, 2, 2000, "!persist [2 10] different goal");
  const replaced = currentRun(s);
  assert.equal(replaced.objective, "different goal");
  assert.equal(replaced.round, 1);
  assert.equal(replaced.maxRounds, 2);
  assert.equal(replaced.deadline, 2000 + 10 * 60_000);
});

await test("pause then resume preserves round and absolute deadline", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [3 30] ship it");
  settle(s, 1, "did one\nCONTINUE: next", 60_000);
  request(s, 2, 120_000, "!persist pause");
  assert.equal(currentRun(s).status, "paused");
  request(s, 3, 240_000, "!persist resume");
  const resumed = currentRun(s);
  assert.equal(resumed.status, "active");
  assert.equal(resumed.round, 2);
  assert.equal(resumed.deadline, 30 * 60_000);
});

await test("resume with exhausted budget does not resume", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [3 30] ship it");
  request(s, 2, 1000, "!persist pause");
  const prompt = request(s, 3, 30 * 60_000, "!persist resume");
  assert.equal(currentRun(s).status, "paused");
  assert.match(prompt ?? "", /Budget exhausted/);
});

await test("stop via input is terminal; a later start replaces it", () => {
  const s = fresh();
  request(s);
  request(s, 2, 1000, "!persist stop");
  assert.equal(currentRun(s).status, "stopped");
  request(s, 3, 2000, "!persist [1 5] fresh");
  const replaced = currentRun(s);
  assert.equal(replaced.status, "active");
  assert.equal(replaced.objective, "fresh");
});

await test("executeAction: progress records progress, blank note rejected, fences boot/input/notice", () => {
  const s = fresh();
  request(s);
  executeAction(s, {
    boot: "boot1",
    input: 1,
    action: "progress",
    note: "wrote tests",
  });
  assert.equal(currentRun(s).progress, "wrote tests");
  assert.equal(currentRun(s).status, "active");
  assert.deepEqual(
    executeAction(s, {
      boot: "boot1",
      input: 1,
      action: "progress",
      note: "   ",
    }),
    { ok: false, reason: "blank" },
  );
  assert.equal(currentRun(s).progress, "wrote tests");
  assert.deepEqual(
    executeAction(s, {
      boot: "boot2",
      input: 1,
      action: "finish",
      note: "stale boot",
    }),
    { ok: false, reason: "stale" },
  );
  assert.equal(currentRun(s).status, "active");
});

await test("executeAction: finish/pause/stop set terminal or paused status", () => {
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
      now: 1,
      note: "reason",
    });
    assert.equal(currentRun(s).status, status, action);
    assert.deepEqual(out, {
      ok: true,
      snapshot: formatStatusSnapshot(s.run, 1),
    });
  }
});

await test("executeAction is rejected with no run or a non-active run", () => {
  const empty = fresh();
  assert.deepEqual(
    executeAction(empty, {
      boot: "boot1",
      input: 1,
      action: "progress",
      note: "x",
    }),
    { ok: false, reason: "missing" },
  );
  for (const action of ["progress", "finish", "pause", "stop"] as const) {
    const s = fresh();
    request(s);
    executeAction(s, { boot: "boot1", input: 1, action: "finish", note: "ok" });
    assert.deepEqual(
      executeAction(s, { boot: "boot1", input: 1, action, note: "late" }),
      { ok: false, reason: "done" },
      action,
    );
    assert.equal(currentRun(s).status, "done", action);
  }
});

await test("settleTurn advances within budget and returns continuation; same taskId is idempotent", () => {
  const s = fresh();
  request(s);
  const cont = settle(s, 1, "did one\nCONTINUE: next", 1000);
  assert.match(cont ?? "", /Round 2\/3/);
  assert.equal(currentRun(s).round, 2);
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
  assert.equal(currentRun(s).round, 2);
  const cont2 = settle(s, 2, "did two\nCONTINUE: next", 3000);
  assert.match(cont2 ?? "", /Round 3\/3/);
  assert.equal(currentRun(s).round, 3);
});

await test("settleTurn at round limit or deadline pauses instead of continuing", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [1 30] ship it");
  assert.equal(settle(s, 1, "did it\nCONTINUE: more", 1000), undefined);
  assert.equal(currentRun(s).status, "paused");
  assert.equal(currentRun(s).round, 1);
  const t = fresh();
  request(t);
  assert.equal(settle(t, 1, "did it\nCONTINUE: more", 30 * 60_000), undefined);
  assert.equal(currentRun(t).status, "paused");
});

await test("legacy terminal markers in a final answer end the run", () => {
  const cases: Array<[string, string]> = [
    ["DONE: tests passed", "done"],
    ["STOP: blocked by API", "stopped"],
    ["PAUSE: need a decision", "paused"],
  ];
  for (const [text, status] of cases) {
    const s = fresh();
    request(s);
    assert.equal(settle(s, 1, text, 1000), undefined);
    assert.equal(currentRun(s).status, status, text);
    assert.equal(currentRun(s).round, 1, text);
  }
  const s = fresh();
  request(s);
  settle(s, 1, "DONE: shipped\nCONTINUE: more", 1000);
  assert.equal(currentRun(s).status, "done");
});

await test("three consecutive identical answers pause the run", () => {
  const s = fresh();
  request(s);
  settle(s, 1, "same\nCONTINUE: again", 1000);
  settle(s, 2, "same\nCONTINUE: again", 2000);
  assert.equal(currentRun(s).status, "active");
  settle(s, 3, "same\nCONTINUE: again", 3000);
  assert.equal(currentRun(s).status, "paused");
});

await test("a different answer resets the identical-answer streak", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [5 30] ship it");
  settle(s, 1, "same\nCONTINUE: again", 1000);
  settle(s, 2, "same\nCONTINUE: again", 2000);
  settle(s, 3, "different\nCONTINUE: again", 3000);
  settle(s, 4, "different\nCONTINUE: again", 4000);
  assert.equal(currentRun(s).status, "active");
});

await test("three failed rounds pause via tool errors or error prefixes", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [8 30] task");
  for (let i = 1; i <= 3; i++) settle(s, i, `ERROR: problem ${String(i)}`, i);
  assert.equal(currentRun(s).status, "paused");
  assert.match(currentRun(s).note, /failed/);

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
      text: `try ${String(i)}`,
      now: i,
    });
  }
  assert.equal(currentRun(t).status, "paused");
  assert.equal(currentRun(t).pauseReason, "failure");
});

await test("paused final answers consume a round, but a note cannot decide the budget", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [2 5] test");
  settle(s, 1, "PAUSE: budget exhausted", 1);
  request(s, 2, 2, "!persist resume");
  assert.equal(currentRun(s).status, "active");
  assert.equal(currentRun(s).round, 2);
  assert.equal(currentRun(s).note, "");
  settle(s, 2, "PAUSE: waiting", 3);
  request(s, 3, 4, "!persist resume");
  assert.equal(currentRun(s).status, "paused");
});

for (const answer of ["ERROR: issue", "same"])
  await test(`guardrail at cap cannot grant another round: ${answer}`, () => {
    const s = fresh();
    request(s);
    for (let i = 1; i <= 3; i++) settle(s, i, answer, i);
    request(s, 2, 4, "!persist resume");
    assert.equal(currentRun(s).status, "paused");
  });

await test("stop clears a previous pause reason", () => {
  const s = fresh();
  request(s);
  request(s, 2, 1, "!persist pause");
  request(s, 3, 2, "!persist stop");
  assert.equal(currentRun(s).status, "stopped");
  assert.equal(currentRun(s).pauseReason, undefined);
});

await test("handleRunEnd preserves queued status/pause/resume and interrupts otherwise", () => {
  for (const cmd of ["!persist status", "!persist pause", "!persist resume"]) {
    const s = fresh();
    request(s);
    handleRunEnd(s, {
      task: 1,
      kind: "answered",
      nextInput: 2,
      nextText: cmd,
    });
    assert.equal(currentRun(s).status, "active", cmd);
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
  assert.equal(currentRun(s).status, "paused");
  assert.equal(currentRun(s).note, "Run ended: aborted");
});

await test("stale input, boot or task cannot settle a new generation", () => {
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

await test("stale tools cannot finish a replaced objective", () => {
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

await test("a non-stop generation does not authorize another round", () => {
  const s = fresh();
  request(s);
  assert.equal(
    settle(s, 1, "unfinished", 1, { stopReason: "length" }),
    undefined,
  );
  assert.equal(currentRun(s).pauseReason, "interrupted");
  assert.equal(currentRun(s).completedRounds, 0);
});

await test("a late final answer cannot change a paused checkpoint", () => {
  const s = fresh();
  request(s);
  request(s, 2, 1, "!persist pause");
  const before = structuredClone(s);
  assert.equal(settle(s, 2, "DONE: late", 2), undefined);
  assert.deepEqual(s, before);
});

await test("start refuses a nonfinite clock before granting a budget", () => {
  const s = fresh();
  assert.throws(() => request(s, 1, NaN), /finite/);
  assert.equal(s.run, undefined);
});

await test("settling without a persistent run leaves the document empty", () => {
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

await test("legacy report checkpoints stay read-only regardless of saved wording", () => {
  const s = fresh();
  request(s);
  s.notice = "untrusted wording";
  const prompt = request(s);
  assert.match(prompt ?? "", /status only/);
  assert.doesNotMatch(prompt ?? "", /untrusted wording/);
  assert.deepEqual(
    executeAction(s, {
      boot: "boot1",
      input: 1,
      action: "finish",
      note: "not allowed",
    }),
    { ok: false, reason: "report" },
  );
  assert.equal(currentRun(s).status, "active");
});

await test("redundant resume reports active state without consuming work or resetting guardrails", () => {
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
  await test(`bare ${marker} leaves the run ${status}`, () => {
    const s = fresh();
    request(s);
    assert.equal(settle(s, 1, marker, 1), undefined);
    assert.equal(currentRun(s).status, status);
    assert.equal(currentRun(s).note, "Missing evidence or reason.");
    assert.equal(currentRun(s).completedRounds, 1);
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
  await test(`guardrail pauses after three answers: ${kind}`, () => {
    const s = fresh();
    request(s, 1, 0, "!persist [4 5] test");
    for (const [i, text] of answers.entries()) {
      assert.equal(currentRun(s).status, "active");
      settle(s, i + 1, text, i + 1);
    }
    assert.equal(currentRun(s).pauseReason, reason);
    assert.equal(currentRun(s).completedRounds, 3);
  });

await test("legacy report mode fences tool and settlement callbacks before request preparation", () => {
  const s = fresh();
  request(s);
  s.notice = "legacy report";
  const before = structuredClone(s.run);
  recordToolFailure(s, 1);
  assert.equal(currentRun(s).failed, false);
  assert.deepEqual(
    executeAction(s, {
      boot: "boot1",
      input: 1,
      action: "finish",
      note: "unexpected",
    }),
    { ok: false, reason: "report" },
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

await test("expired resume preserves interruption and records the attempt, not the retry", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [10 1] ship");
  request(s, 2, 1, "question");
  const paused = structuredClone(s.run);
  for (const now of [60000, 70000]) {
    const prompt = requirePrompt(request(s, 3, now, "!persist resume"));
    assert.match(prompt, /deadline expired/);
    assert.match(prompt, /"attemptedAt":"1970-01-01T00:01:00.000Z"/);
    assert.match(prompt, /"remainingMs":0/);
    assert.deepEqual(s.run, paused);
  }
  assert.match(
    requirePrompt(request(s, 4, 80000, "!persist status")),
    /deadline expired/,
  );
  assert.doesNotMatch(
    requirePrompt(request(s, 5, 80001, "!persist new")),
    /lastResume/,
  );
});

await test("resume distinguishes round cap from time and confirms success", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [1 1] ship");
  request(s, 2, 1, "!persist pause");
  assert.match(
    requirePrompt(request(s, 3, 2, "!persist resume")),
    /"outcome":"resumed"/,
  );
  settle(s, 3, "PAUSE: blocked", 3);
  const denied = requirePrompt(request(s, 4, 4, "!persist resume"));
  assert.match(denied, /round limit reached/);
  assert.match(denied, /"remainingMs":59996/);
});

await test("extra bangs ask for confirmation without authorizing the embedded work", () => {
  const s = fresh();
  request(s);
  const prompt = requirePrompt(request(s, 2, 10, "!!persist [10 30] publish"));
  assert.match(prompt, /no persistent run started/i);
  assert.match(prompt, /confirm/i);
  const run = currentRun(s);
  assert.equal(run.status, "paused");
  assert.equal(run.completedRounds, 0);
  assert.equal(run.objective, "ship it");
  assert.equal(settle(s, 2, "DONE: no", 20), undefined);
});

for (const [command, advice] of [
  ["!!!persist ship", /one !/],
  ["!persist [4] ship", /1–50 rounds.*1–180/],
  ["!persist [51 1] ship", /1–50 rounds.*1–180/],
  ["!persist start", /missing objective/i],
  ["!persist start [4 15]", /missing objective/i],
] as const)
  await test(`specific report only: ${command}`, () => {
    const s = fresh();
    const prompt = requirePrompt(request(s, 1, 0, command));
    assert.match(prompt, advice);
    assert.match(prompt, /No persistent run started/);
    assert.match(prompt, /confirm/);
    if (!command.startsWith("!!")) assert.doesNotMatch(prompt, /one !/);
    assert.equal(s.run, undefined);
    assert.equal(settle(s, 1, "DONE: no", 10), undefined);
  });

await test("resume without an objective reports only the attempt", () => {
  const s = fresh();
  const prompt = requirePrompt(request(s, 1, 42, "!persist resume"));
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
  await test(`resume reports ${outcome} without reopening the run`, () => {
    const s = fresh();
    request(s);
    settle(s, 1, answer, 1);
    const saved = structuredClone(s.run);
    request(s, 2, 2, "!persist resume");
    assert.equal(s.lastResume?.outcome, outcome);
    assert.deepEqual(s.run, saved);
  });

await test("deadline takes precedence when both limits are exhausted", () => {
  const s = fresh();
  request(s, 1, 0, "!persist [1 1] ship");
  settle(s, 1, "PAUSE: waiting", 1);
  request(s, 2, 60000, "!persist resume");
  const run = currentRun(s);
  assert.equal(run.completedRounds, 1);
  assert.equal(s.lastResume?.outcome, "deadline expired");
  assert.equal(run.status, "paused");
});

function codes(s: PersistentState) {
  return currentHistory(s)?.current.events.map((e) => e.code);
}

function currentHistory(s: PersistentState) {
  return s.history;
}

function requireCurrentHistory(s: PersistentState) {
  const history = currentHistory(s);
  assert.ok(history);
  return history;
}

await test("history separates requested, prepared and completed work, with one receipt per tool task", () => {
  const s = fresh();
  request(s);
  settle(s, 1, "secret reply", 10);
  assert.deepEqual(codes(s), ["workPrepared:person", "continueRequested"]);
  assert.equal(currentHistory(s)?.current.completedRounds, 1);
  request(s, 1, 11, undefined, "boot1", 2);
  for (const toolTask of [4, 4, 5])
    executeAction(s, {
      boot: "boot1",
      input: 1,
      now: 12,
      toolTask,
      action: "progress",
      note: "secret note",
    });
  settle(s, 3, "DONE: secret proof", 13);
  assert.deepEqual(codes(s), [
    "workPrepared:person",
    "continueRequested",
    "workPrepared:automatic",
    "checkpoint",
    "checkpoint",
    "finished:marker",
  ]);
  assert.equal(currentHistory(s)?.current.completedRounds, 2);
  assert.doesNotMatch(JSON.stringify(currentHistory(s)), /secret|ship it/);
});

await test("history records interrupted attempt, denied resume and replacement without renewing authority", () => {
  const s = fresh();
  request(s);
  for (let i = 0; i < 2; i++)
    handleRunEnd(s, {
      task: 1,
      kind: "unanswered",
      reason: "aborted",
      now: 5,
    });
  request(s, 2, 1800000, "!persist resume");
  assert.deepEqual(codes(s), [
    "workPrepared:person",
    "unanswered:aborted",
    "resume:deadline expired",
  ]);
  request(s, 3, 1800001, "!persist second");
  assert.equal(currentHistory(s)?.previous?.pauseReason, "interrupted");
  assert.equal(currentHistory(s)?.previous?.completedRounds, 0);
  request(s, 4, 1800002, "!persist third");
  assert.equal(currentHistory(s)?.previous?.started, 1800001);
  assert.equal(currentHistory(s)?.current.started, 1800002);
});

await test("human transitions and boot fence preserve same-time ordering", () => {
  const s = fresh();
  request(s);
  request(s, 2, 1, "!persist pause");
  request(s, 3, 2, "!persist resume");
  request(s, 4, 3, "!persist resume", "boot2");
  request(s, 5, 4, "!persist stop", "boot2");
  assert.deepEqual(codes(s), [
    "workPrepared:person",
    "paused:person",
    "resume:resumed",
    "workPrepared:resume",
    "paused:restart",
    "resume:resumed",
    "workPrepared:resume",
    "stopped:person",
  ]);
});

await test("recovered callback before prepare adopts partial history and filters runtime reasons", () => {
  const cases = [
    {
      req: {
        task: 1,
        kind: "answered" as const,
        cut: "faulted",
        nextInput: undefined,
        nextText: undefined,
        now: 5,
      },
      expected: "answered cut:faulted",
    },
    {
      req: {
        task: 1,
        kind: "answered" as const,
        cut: "secret",
        nextInput: undefined,
        nextText: undefined,
        now: 5,
      },
      expected: "answered cut:unknown",
    },
    {
      req: {
        task: 1,
        kind: "unanswered" as const,
        reason: "secret",
        now: 5,
      },
      expected: "unanswered:unknown",
    },
  ];
  for (const { req, expected } of cases) {
    const s = fresh();
    request(s);
    delete s.history;
    handleRunEnd(s, req);
    assert.equal(currentHistory(s)?.current.partial, true);
    assert.deepEqual(codes(s), [expected]);
    assert.doesNotMatch(JSON.stringify(currentHistory(s)), /secret/);
  }
});

await test("history records guard precedence and budget exhaustion after charging", () => {
  for (const [text, expected] of [
    ["FAILED: reason", "paused:failure"],
    ["same", "paused:repetition"],
    ["", "budget:round limit reached"],
  ] as const) {
    const s = fresh();
    request(s);
    for (let i = 1; i <= 3; i++) settle(s, i, text || String(i), i);
    assert.equal(codes(s)?.at(-1), expected);
    assert.equal(currentHistory(s)?.current.completedRounds, 3);
  }
});

await test("queued command retains an answered cut without inventing a pause or duplicating callbacks", () => {
  const s = fresh();
  request(s);
  settle(s, 1, "more", 2);
  for (let i = 0; i < 2; i++)
    handleRunEnd(s, {
      task: 1,
      kind: "answered",
      nextInput: 2,
      nextText: "!persist status",
      cut: "restart_limit",
      now: 3,
    });
  assert.equal(currentRun(s).status, "active");
  assert.deepEqual(codes(s), [
    "workPrepared:person",
    "continueRequested",
    "deferred cut:restart_limit",
  ]);
});

await test("history with a mismatched request never attributes work automatically", () => {
  const s = fresh();
  request(s);
  settle(s, 1, "more", 2);
  const last = requireCurrentHistory(s).current.events.at(-1);
  assert.ok(last);
  last.round = 2;
  request(s, 1, 3, undefined, "boot1", 2);
  assert.equal(codes(s)?.at(-1), "workPrepared:unknown");
  assert.equal(currentRun(s).roundStarted, true);
});

for (const mismatch of [{ round: 1 }, { completedRounds: 0 }])
  await test(
    "report return needs matching counters: " + JSON.stringify(mismatch),
    () => {
      const s = fresh();
      request(s);
      settle(s, 1, "working", 1);
      request(s, 2, 2, "!persist status");
      settle(s, 2, "reported", 3);
      const history = requireCurrentHistory(s);
      const report = history.current.events.at(-1);
      assert.ok(report);
      assert.equal(report.code, "reportReturn:status");
      // A partial history can retain only the report receipt.
      history.current.partial = true;
      history.current.events = [{ ...report, ...mismatch }];
      request(s, 2, 4, undefined, "boot1", 3);
      assert.equal(codes(s)?.at(-1), "workPrepared:unknown");
      assert.equal(currentRun(s).roundStarted, true);
      assert.equal(currentRun(s).completedRounds, 1);
    },
  );

await test("stale or absent input cannot change the run or its history", () => {
  const s = fresh();
  request(s);
  const before = structuredClone(s);
  for (const input of [undefined, 2]) {
    assert.deepEqual(
      executeAction(s, { boot: "boot1", input, action: "stop", note: "late" }),
      { ok: false, reason: "stale" },
    );
    assert.deepEqual(s, before);
  }
});
