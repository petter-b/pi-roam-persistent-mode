import assert from "node:assert/strict";
import { test } from "node:test";
import {
  inputDraft,
  type InputAuthor,
} from "@earendil-works/pi-roam/v1/harness";
import { type EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { personCommand } from "./worker.ts";

function input(text: string, kind = "person"): EntryRecord {
  const draft = inputDraft(
    {
      kind,
      person: "test",
      name: "test",
      plugin: "test",
      session: "test",
      conversation: "test",
      outcome: "answered",
    } as unknown as InputAuthor,
    text,
    [],
  );
  return {
    ...draft.entry,
    model: [{ role: "user", content: draft.content, timestamp: 1000 }],
  } as unknown as EntryRecord;
}

test("only human input text can be a command", () => {
  assert.equal(personCommand(input("!persist task")), "!persist task");
  for (const kind of ["agent", "plugin", "subagent", "conversation"])
    assert.equal(personCommand(input("!persist task", kind)), undefined);
  assert.equal(personCommand(undefined), undefined);
});
