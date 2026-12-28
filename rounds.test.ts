import assert from "node:assert/strict";
import { test } from "node:test";
import { advance, start } from "./rounds.ts";

test("start trims objective, starts at round 1, sets deadline", () => {
  assert.deepEqual(start("  ship it  ", 3, 30, 1_000), {
    objective: "ship it",
    status: "active",
    round: 1,
    maxRounds: 3,
    deadline: 1_000 + 30 * 60_000,
    note: "",
  });
});

test("start validates objective, maxRounds 1..50, minutes 1..180", () => {
  assert.throws(() => start("  ", 1, 1, 0), /objective/);
  assert.throws(() => start("x", 0, 1, 0), /maxRounds/);
  assert.throws(() => start("x", 51, 1, 0), /maxRounds/);
  assert.throws(() => start("x", 1.5, 1, 0), /maxRounds/);
  assert.throws(() => start("x", 1, 0, 0), /minutes/);
  assert.throws(() => start("x", 1, 181, 0), /minutes/);
  assert.equal(start("x", 50, 180, 0).maxRounds, 50);
});

test("advance increments within budget", () => {
  const run = start("x", 3, 30, 0);
  assert.equal(advance(run, 60_000).round, 2);
  assert.equal(advance(advance(run, 60_000), 120_000).round, 3);
});

test("advance pauses at deadline or round limit, without mutating input", () => {
  const run = start("x", 2, 10, 0);
  const atDeadline = advance(run, run.deadline);
  assert.equal(atDeadline.status, "paused");
  assert.equal(run.status, "active");
  assert.equal(advance({ ...run, round: 2 }, 1).status, "paused");
});

test("advance leaves non-active runs unchanged", () => {
  const done = { ...start("x", 3, 30, 0), status: "done" as const };
  assert.deepEqual(advance(done, 60_000), done);
});
