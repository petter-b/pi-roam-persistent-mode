import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePersistentCommand } from "./commands.ts";

await test("bare form uses defaults 5/30", () => {
  assert.deepEqual(parsePersistentCommand("!persist ship it"), {
    action: "start",
    objective: "ship it",
    maxRounds: 5,
    minutes: 30,
  });
});

await test("bracket budget form", () => {
  assert.deepEqual(parsePersistentCommand("!persist [4 15] ship it"), {
    action: "start",
    objective: "ship it",
    maxRounds: 4,
    minutes: 15,
  });
  assert.deepEqual(parsePersistentCommand("!persist [50 180] x"), {
    action: "start",
    objective: "x",
    maxRounds: 50,
    minutes: 180,
  });
  assert.deepEqual(parsePersistentCommand("!persist [1 1] x"), {
    action: "start",
    objective: "x",
    maxRounds: 1,
    minutes: 1,
  });
});

await test("explicit start form, with and without budget", () => {
  assert.deepEqual(parsePersistentCommand("!persist start [4 15] ship it"), {
    action: "start",
    objective: "ship it",
    maxRounds: 4,
    minutes: 15,
  });
  assert.deepEqual(parsePersistentCommand("!persist start ship it"), {
    action: "start",
    objective: "ship it",
    maxRounds: 5,
    minutes: 30,
  });
  // "status" after start is an objective, not a lifecycle command.
  assert.deepEqual(parsePersistentCommand("!persist start status"), {
    action: "start",
    objective: "status",
    maxRounds: 5,
    minutes: 30,
  });
});

await test("exact lifecycle commands", () => {
  for (const action of ["status", "pause", "resume", "stop"] as const)
    assert.deepEqual(parsePersistentCommand(`!persist ${action}`), { action });
});

await test("non-commands return undefined", () => {
  assert.equal(parsePersistentCommand("hello"), undefined);
  assert.equal(parsePersistentCommand(""), undefined);
  assert.equal(parsePersistentCommand("!persistx ship"), undefined);
  assert.equal(parsePersistentCommand("!per ship"), undefined);
  assert.equal(parsePersistentCommand("ship !persist"), undefined);
});

await test("invalid: empty objective", () => {
  assert.deepEqual(parsePersistentCommand("!persist"), {
    action: "invalid",
    reason: "missingObjective",
  });
  assert.deepEqual(parsePersistentCommand("!persist   "), {
    action: "invalid",
    reason: "missingObjective",
  });
  assert.deepEqual(parsePersistentCommand("!persist start"), {
    action: "invalid",
    reason: "missingObjective",
  });
  assert.deepEqual(parsePersistentCommand("!persist [4 15]"), {
    action: "invalid",
    reason: "missingObjective",
  });
  assert.deepEqual(parsePersistentCommand("!persist [4 15]   "), {
    action: "invalid",
    reason: "missingObjective",
  });
});

await test("invalid: malformed budgets", () => {
  for (const input of [
    "!persist [4] ship",
    "!persist [4 15 ship",
    "!persist [4 15]ship",
    "!persist [ 4 15] ship",
    "!persist [4  15] ship",
    "!persist [4 15 ] ship",
    "!persist [] ship",
    "!persist [4 15 20] ship",
    "!persist start [4] ship",
  ])
    assert.deepEqual(
      parsePersistentCommand(input),
      { action: "invalid", reason: "invalidBudget" },
      input,
    );
});

await test("invalid: non-integer or out-of-range budgets", () => {
  for (const input of [
    "!persist [4.5 15] ship",
    "!persist [4 15.5] ship",
    "!persist [-1 15] ship",
    "!persist [4 -5] ship",
    "!persist [x 15] ship",
    "!persist [4 y] ship",
    "!persist [1e1 15] ship",
    "!persist [0 15] ship",
    "!persist [51 15] ship",
    "!persist [4 0] ship",
    "!persist [4 181] ship",
  ])
    assert.deepEqual(
      parsePersistentCommand(input),
      { action: "invalid", reason: "invalidBudget" },
      input,
    );
});

await test("objective is trimmed", () => {
  assert.deepEqual(parsePersistentCommand("!persist   ship it  "), {
    action: "start",
    objective: "ship it",
    maxRounds: 5,
    minutes: 30,
  });
});

await test("legacy multiline command keeps its objective", () => {
  assert.deepEqual(parsePersistentCommand("!persist\nfirst\nsecond"), {
    action: "start",
    objective: "first\nsecond",
    maxRounds: 5,
    minutes: 30,
  });
});

await test("multiline start honors explicit budgets and rejects invalid ones", () => {
  for (const whitespace of ["\n", "\r\n", "\t", "\u00a0"]) {
    const prefix = `!persist start${whitespace}`;
    assert.deepEqual(parsePersistentCommand(prefix + "[1 1] ship"), {
      action: "start",
      objective: "ship",
      maxRounds: 1,
      minutes: 1,
    });
    assert.deepEqual(parsePersistentCommand(prefix + "[0 1] ship"), {
      action: "invalid",
      reason: "invalidBudget",
    });
  }
});

await test("an explicit start preserves the verb and stop with trailing words remains a legacy objective", () => {
  for (const [text, objective] of [
    ["!persist start start the server", "start the server"],
    ["!persist stop now", "stop now"],
  ] as const)
    assert.deepEqual(parsePersistentCommand(text), {
      action: "start",
      objective,
      maxRounds: 5,
      minutes: 30,
    });
});

await test("only repeated bangs before a standalone persist token are near misses", () => {
  for (const text of ["!!persist", " !!persist resume", "!!!persist\nship"])
    assert.deepEqual(parsePersistentCommand(text), {
      action: "invalid",
      reason: "extraBangs",
    });
  for (const text of ["!!persistent", "Explain !!persist", "!!other"])
    assert.equal(parsePersistentCommand(text), undefined);
});
