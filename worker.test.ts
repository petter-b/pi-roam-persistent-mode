import assert from "node:assert/strict";
import { test } from "node:test";
import {
  inputDraft,
  type InputAuthor,
} from "@earendil-works/pi-roam/v1/harness";
import {
  ROOT_CONVERSATION_ID,
  UserEntry,
  type EntryRecord,
  type GenerationHooks,
} from "@earendil-works/pi-roam/v1/worker";
import { persistentExtension, readPersistentRun } from "./worker.ts";

function input(text: string, kind = "person"): EntryRecord {
  const draft = inputDraft(
    {
      kind,
      person: "test",
      name: "test",
      plugin: "test",
    } as unknown as InputAuthor,
    text,
    [],
  );
  return {
    ...draft.entry,
    model: [{ role: "user", content: draft.content, timestamp: 1000 }],
  } as unknown as EntryRecord;
}

const command = input("!persist [2 1] verify build");
test("only a direct person command authorizes continuation", () => {
  assert.equal(readPersistentRun([input("!persist goal")])?.maxRounds, 5);
  for (const blocked of [
    input("!persist goal", "plugin"),
    input("change topic"),
    input("!persist [0 5] goal"),
    input("!persist [2] goal"),
    input("!persist   "),
  ]) {
    assert.equal(readPersistentRun([blocked, command]), undefined);
  }
});

test("worker prompts, continues once, and respects stop markers, time and conversation scope", async () => {
  const hooks = persistentExtension.hooks![0].handlers as GenerationHooks;
  const entries = [command];
  let now = 1001;
  const api = {
    conversationId: ROOT_CONVERSATION_ID,
    now: () => now,
    entries: async () => ({ items: entries }),
  } as unknown as Parameters<GenerationHooks["onYield"]>[1];
  const ctx = {} as Parameters<GenerationHooks["onYield"]>[2];
  const request = await hooks.beforeRequest(
    { messages: command.model! },
    api,
    ctx,
  );
  assert.match(JSON.stringify(request), /round 1\/2/);
  const answer = (text: string) =>
    ({ stopReason: "stop", content: [{ type: "text", text }] }) as Parameters<
      GenerationHooks["onYield"]
    >[0];
  for (const text of [
    "DONE: tests passed",
    "PAUSE: question\nCONTINUE: test",
    "CONTINUE:",
    "ordinary reply",
  ]) {
    assert.equal(await hooks.onYield(answer(text), api, ctx), undefined);
  }
  const more = answer("Built.\nCONTINUE: test");
  assert.equal(
    await hooks.onYield(
      more,
      { ...api, conversationId: 99 as typeof ROOT_CONVERSATION_ID },
      ctx,
    ),
    undefined,
  );
  now = 61000;
  assert.equal(await hooks.onYield(more, api, ctx), undefined);
  now = 2000;
  const result = await hooks.onYield(more, api, ctx);
  assert.ok(result?.kind === "continue");
  entries.unshift({
    kind: UserEntry.kind,
    model: [{ role: "user", content: result.continue, timestamp: now }],
  } as unknown as EntryRecord);
  assert.equal(readPersistentRun(entries)?.round, 2);
  assert.equal(await hooks.onYield(more, api, ctx), undefined);
});
