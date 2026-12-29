import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage as reply,
  fauxProvider,
  fauxToolCall,
  type FauxResponseStep,
} from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import {
  inputDraft,
  type InputAuthor,
} from "@earendil-works/pi-roam/v1/harness";
import { createPersistentExtension, PersistentDoc } from "./worker.ts";

const person = { kind: "person", person: "test", name: "test" } as InputAuthor;
function call(action: string, note?: string) {
  return reply(fauxToolCall(`persistent_${action}`, note ? { note } : {}), {
    stopReason: "toolUse",
  });
}
async function session(
  t: TestContext,
  responses: FauxResponseStep[],
  directory?: string,
) {
  const faux = fauxProvider();
  faux.setResponses(responses);
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(createPersistentExtension(() => harness));
  const harness = await Harness.open(
    directory
      ? await openNodeJsonlStorage(directory, ctx)
      : new MemoryStorage(),
    { models, registry },
    ctx,
  );
  if (!directory) t.after(() => harness.close(ctx));
  const root = await harness.root(ctx, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
  });
  const submit = (text: string, author = person) =>
    root.submit(inputDraft(author, text, []), ctx);
  const send = async (text: string, author = person) => {
    const result = await (await submit(text, author)).wait(ctx);
    assert.equal(result.status, "done", JSON.stringify(result));
    return (await harness.snapshot(PersistentDoc, root.id, ctx))?.run;
  };
  return { send, submit, faux, root, harness, registry };
}

test("automatic rounds use native continuation and honor legacy completion", async (t) => {
  const { send, faux, root } = await session(t, [
    reply("First pass done."),
    reply("DONE: verified"),
  ]);
  const run = await send("!persist [2 5] objective");
  assert.equal(run?.round, 2);
  assert.equal(run?.status, "done");
  assert.equal(faux.state.callCount, 2);
  const { items } = await root.entries({}, 128, undefined, ctx);
  assert.match(JSON.stringify(items), /<persistent_round>/);
});
test("tools preserve progress across pause, status and resume", async (t) => {
  const { send, root } = await session(t, [
    call("progress", "built"),
    call("pause", "which target?"),
    reply("Waiting."),
    call("status"),
    reply("Paused."),
    call("finish", "tests passed"),
    reply("All done."),
  ]);
  const paused = await send("!persist start build");
  assert.equal(paused?.progress, "built");
  assert.equal(paused?.status, "paused");
  assert.deepEqual(await send("!persist status"), paused);
  const done = await send("!persist resume");
  assert.equal(done?.status, "done");
  assert.equal(done?.note, "tests passed");
  const { items } = await root.entries({}, 64, undefined, ctx);
  const results = items
    .flatMap((e) => e.model ?? [])
    .filter((m) => m.role === "toolResult");
  assert.equal(results.length, 4);
  assert.ok(results.every((m) => !m.isError));
});
test("stop is terminal, even after explicit resume", async (t) => {
  const { send } = await session(t, [
    call("stop", "unsafe"),
    reply("Stopped."),
    reply("Cannot resume."),
  ]);
  assert.equal((await send("!persist task"))?.status, "stopped");
  assert.equal((await send("!persist resume"))?.status, "stopped");
});
test("round cap pauses and status cannot reset the budget", async (t) => {
  const { send } = await session(t, [
    reply("more"),
    reply("more still"),
    reply("paused"),
    reply("paused"),
  ]);
  const run = await send("!persist [2 1] work");
  assert.equal(run?.note, "budget exhausted");
  assert.deepEqual(await send("!persist status"), run);
  assert.deepEqual(await send("!persist resume"), run);
});
test("a queued person message wins over automatic continuation", async (t) => {
  const { submit, send, faux } = await session(t, [
    async () => {
      await submit("!persist pause");
      return reply("working");
    },
    reply("Paused."),
    reply("Status."),
  ]);
  await send("!persist task");
  const status = await send("!persist status");
  assert.equal(status?.status, "paused");
  assert.equal(status?.pauseReason, "user");
  assert.equal(status?.note, "Paused by user.");
  assert.ok(faux.state.callCount <= 3);
});
test("non-person inputs cannot start a run", async (t) => {
  const nonPersonAuthors = [
    { kind: "agent", session: "other", name: "other" },
    { kind: "plugin", plugin: "test", name: "test" },
    {
      kind: "subagent",
      conversation: "child",
      name: "child",
      outcome: "answered",
    },
    { kind: "conversation", conversation: "other", name: "other" },
  ] as unknown as InputAuthor[];
  const { send, faux } = await session(
    t,
    nonPersonAuthors.map(() => reply("CONTINUE: more")),
  );
  for (const author of nonPersonAuthors)
    assert.equal(await send("!persist work", author), undefined);
  assert.equal(faux.state.callCount, nonPersonAuthors.length);
});

test("a worker reload fences an in-flight objective until a fresh resume", async (t) => {
  const { send, harness, registry, faux } = await session(t, [
    () => {
      registry.install(createPersistentExtension(() => harness));
      return call("progress", "checkpoint");
    },
    reply("Reloaded."),
    reply("DONE: resumed"),
  ]);
  const paused = await send("!persist task");
  assert.equal(paused?.status, "paused");
  assert.match(paused!.note, /restart/i);
  assert.equal(faux.state.callCount, 2);
  assert.equal((await send("!persist resume"))?.status, "done");
});
test("three tool-error rounds pause despite changing final answers", async (t) => {
  const responses = [1, 2, 3].flatMap((n) => [
    reply(fauxToolCall("unavailable_tool", {}), { stopReason: "toolUse" }),
    reply(`Try ${n}`),
  ]);
  const { send } = await session(t, responses);
  const paused = await send("!persist task");
  assert.equal(paused?.status, "paused");
  assert.match(paused!.note, /failed/);
});
test("a fresh conversation gets neither authority nor previous objective", async (t) => {
  const { root, harness, send } = await session(t, [
    reply("PAUSE: waiting"),
    reply("CONTINUE: more"),
  ]);
  await send("!persist task");
  const child = await harness.createConversation(
    {
      ownership: { kind: "ownerless" },
      agent: { model: { provider: "faux", modelId: "faux-1" } },
    },
    ctx,
  );
  const sub = await child.submit(
    inputDraft(person, "!persist another", []),
    ctx,
  );
  assert.equal((await sub.wait(ctx)).status, "done");
  assert.equal(await harness.snapshot(PersistentDoc, child.id, ctx), undefined);
  assert.equal(
    (await harness.snapshot(PersistentDoc, root.id, ctx))?.run?.objective,
    "task",
  );
});

test("native Stop pauses the durable run", { timeout: 3000 }, async (t) => {
  const started = Promise.withResolvers<void>();
  const { submit, root, harness } = await session(t, [
    async (_, options) => {
      started.resolve();
      await new Promise<void>((resolve) =>
        options?.signal?.addEventListener("abort", () => resolve(), {
          once: true,
        }),
      );
      return reply("Cancelled.");
    },
  ]);
  const pending = await submit("!persist work");
  await started.promise;
  await root.abort(ctx);
  assert.equal((await pending.wait(ctx)).status, "unanswered");
  await harness.commit(() => {}, ctx);
  const state = await harness.snapshot(PersistentDoc, root.id, ctx);
  assert.equal(state?.run?.status, "paused");
});

test("a cold reopen preserves progress and pauses a previously active checkpoint", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "persistent-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = await session(
    t,
    [call("progress", "built"), reply("PAUSE: waiting")],
    dir,
  );
  try {
    await first.send("!persist build");
    // Model a crash after a durable write but before a run-end notification.
    await first.harness.commit(async (tx) => {
      const state = await tx.doc(PersistentDoc, first.root.id);
      state.run!.status = "active";
    }, ctx);
  } finally {
    await first.harness.close(ctx);
  }
  const second = await session(
    t,
    [reply("Paused."), reply("DONE: tests passed")],
    dir,
  );
  try {
    const snapshot = await second.send("!persist status");
    assert.equal(snapshot?.progress, "built");
    assert.equal(snapshot?.status, "paused");
    assert.match(snapshot!.note, /restart/i);
    assert.equal((await second.send("!persist resume"))?.status, "done");
  } finally {
    await second.harness.close(ctx);
  }
});

test("tool pause on the only round leaves no round to resume", async (t) => {
  const { send } = await session(t, [
    call("pause", "waiting"),
    reply("Waiting"),
    reply("DONE: extra"),
  ]);
  await send("!persist [1 5] work");
  assert.equal((await send("!persist resume"))?.status, "paused");
});

test("queued status observes without spending the pending round", async (t) => {
  let report!: Promise<unknown>;
  const { submit, send, faux, root, harness } = await session(t, [
    async () => {
      report = (await submit("!persist status")).wait(ctx);
      return reply("working");
    },
    call("finish", "not authorized during status"),
    reply("Reported"),
    reply("DONE: verified"),
  ]);
  await send("!persist [2 5] work");
  await report;
  const run = (await harness.snapshot(PersistentDoc, root.id, ctx))?.run;
  assert.equal(run?.note, "verified");
  assert.equal(run?.completedRounds, 2);
  assert.equal(faux.state.callCount, 4);
});
for (const finish of [true, false])
  test(`expiry during a tool permits settlement but no continuation (finish=${finish})`, async (t) => {
    const { send, harness, root, faux } = await session(t, [
      async () => {
        await harness.commit(async (tx) => {
          (await tx.doc(PersistentDoc, root.id)).run!.deadline = Date.now() - 1;
        }, ctx);
        return call("progress", "ready");
      },
      finish ? call("finish", "verified") : reply("more"),
      reply("Finished"),
    ]);
    const run = await send("!persist [3 1] work");
    assert.equal(run?.note, finish ? "verified" : "budget exhausted");
    assert.equal(run?.completedRounds, 1);
    assert.equal(faux.state.callCount, finish ? 3 : 2);
  });

test("tool errors during queued status do not poison the next work round", async (t) => {
  let report!: Promise<unknown>;
  const { submit, send, root, harness } = await session(t, [
    reply("ERROR: first"),
    async () => {
      report = (await submit("!persist status")).wait(ctx);
      return reply("ERROR: second");
    },
    reply(fauxToolCall("unavailable_tool", {}), { stopReason: "toolUse" }),
    reply("Status"),
    reply("healthy"),
    reply("DONE: verified"),
  ]);
  await send("!persist [4 5] work");
  await report;
  const run = (await harness.snapshot(PersistentDoc, root.id, ctx))?.run;
  assert.equal(run?.note, "verified");
  assert.equal(run?.completedRounds, 4);
});

test("queued resume on an active run cannot reset a failure streak", async (t) => {
  let resumed!: Promise<unknown>;
  const { submit, send, root, harness } = await session(t, [
    reply("ERROR: first"),
    async () => {
      resumed = (await submit("!persist resume")).wait(ctx);
      return reply("ERROR: second");
    },
    call("finish", "must not complete during report"),
    reply("DONE: already active"),
    reply("ERROR: third"),
    reply("DONE: unexpected"),
  ]);
  await send("!persist [4 5] work");
  await resumed;
  const run = (await harness.snapshot(PersistentDoc, root.id, ctx))?.run;
  assert.equal(run?.pauseReason, "failure");
  assert.equal(run?.completedRounds, 3);
});
