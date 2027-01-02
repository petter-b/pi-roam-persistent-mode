import { PartyMention } from "@earendil-works/pi-roam/v1/mentions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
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

const person: InputAuthor = {
  kind: "person",
  person: ids.person("test"),
  name: "test",
};

function createSignal() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function call(action: string, note?: string) {
  return reply(fauxToolCall(`persistent_${action}`, note ? { note } : {}), {
    stopReason: "toolUse",
  });
}

async function session(
  t: TestContext,
  responses: FauxResponseStep[],
  directory?: string,
  batch = false,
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
    {
      models,
      registry,
      settings: batch ? { steeringMode: "all", followUpMode: "all" } : {},
    },
    ctx,
  );
  if (!directory) t.after(() => harness.close(ctx));
  const root = await harness.root(ctx, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
  });
  const submit = (text: string, author: InputAuthor = person) =>
    root.submit(inputDraft(author, text, []), ctx);
  const send = async (text: string, author: InputAuthor = person) => {
    const result = await (await submit(text, author)).wait(ctx);
    assert.equal(result.status, "done", JSON.stringify(result));
    return (await harness.snapshot(PersistentDoc, root.id, ctx))?.run;
  };
  return { send, submit, faux, root, harness, registry };
}

await test("automatic rounds use native continuation and honor legacy completion", async (t) => {
  const { send, faux, root, harness } = await session(t, [
    reply("First pass done."),
    reply("DONE: verified"),
  ]);
  const run = await send("!persist [2 5] objective");
  assert.deepEqual(
    (
      await harness.snapshot(PersistentDoc, root.id, ctx)
    )?.history?.current.events.map((e) => e.code),
    [
      "workPrepared:person",
      "continueRequested",
      "workPrepared:automatic",
      "finished:marker",
    ],
  );
  assert.equal(run?.round, 2);
  assert.equal(run.status, "done");
  assert.equal(faux.state.callCount, 2);
  const { items } = await root.entries({}, 128, undefined, ctx);
  assert.match(JSON.stringify(items), /<persistent_round>/);
});

await test("tools preserve progress across pause, status and resume", async (t) => {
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
  assert.equal(paused.status, "paused");
  assert.deepEqual(await send("!persist status"), paused);
  const done = await send("!persist resume");
  assert.equal(done?.status, "done");
  assert.equal(done.note, "tests passed");
  const { items } = await root.entries({}, 64, undefined, ctx);
  const results = items
    .flatMap((e) => e.model ?? [])
    .filter((m) => m.role === "toolResult");
  assert.equal(results.length, 4);
  assert.ok(results.every((m) => !m.isError));
});

await test("stop is terminal, even after explicit resume", async (t) => {
  const { send } = await session(t, [
    call("stop", "unsafe"),
    reply("Stopped."),
    reply("Cannot resume."),
  ]);
  assert.equal((await send("!persist task"))?.status, "stopped");
  assert.equal((await send("!persist resume"))?.status, "stopped");
});

await test("round cap pauses and status cannot reset the budget", async (t) => {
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

await test("a queued person message wins over automatic continuation", async (t) => {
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
  assert.equal(status.pauseReason, "user");
  assert.equal(status.note, "Paused by user.");
  assert.ok(faux.state.callCount <= 3);
});

await test("non-person inputs cannot start a run", async (t) => {
  const nonPersonAuthors: InputAuthor[] = [
    { kind: "agent", session: ids.session("other"), name: "other" },
    { kind: "plugin", plugin: ids.plugin("test"), name: "test" },
    {
      kind: "subagent",
      conversation: ids.conversation("2"),
      name: "child",
      outcome: "answered",
    },
    {
      kind: "conversation",
      conversation: ids.conversation("3"),
      name: "other",
    },
  ];
  const { send, faux } = await session(
    t,
    nonPersonAuthors.map(() => reply("CONTINUE: more")),
  );
  for (const author of nonPersonAuthors)
    assert.equal(await send("!persist work", author), undefined);
  assert.equal(faux.state.callCount, nonPersonAuthors.length);
});

await test("a worker reload fences an in-flight objective until a fresh resume", async (t) => {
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
  assert.match(paused.note, /restart/i);
  assert.equal(faux.state.callCount, 2);
  assert.equal((await send("!persist resume"))?.status, "done");
});

await test("three tool-error rounds pause despite changing final answers", async (t) => {
  const responses = [1, 2, 3].flatMap((n) => [
    reply(fauxToolCall("unavailable_tool", {}), { stopReason: "toolUse" }),
    reply(`Try ${String(n)}`),
  ]);
  const { send } = await session(t, responses);
  const paused = await send("!persist task");
  assert.equal(paused?.status, "paused");
  assert.match(paused.note, /failed/);
});

await test("a fresh conversation gets neither authority nor previous objective", async (t) => {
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

await test("native Stop pauses the durable run", {
  timeout: 3000,
}, async (t) => {
  const started = createSignal();
  const { submit, root, harness } = await session(t, [
    async (_, options) => {
      started.release();
      await new Promise<void>((resolve) => {
        options?.signal?.addEventListener(
          "abort",
          () => {
            resolve();
          },
          { once: true },
        );
      });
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
  assert.equal(
    state.history?.current.events.at(-1)?.code,
    "unanswered:aborted",
  );
});

await test("a cold reopen preserves progress and pauses a previously active checkpoint", async (t) => {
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
      assert.ok(state.run);
      state.run.status = "active";
      delete state.run.pauseReason;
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
    const history = (
      await second.harness.snapshot(PersistentDoc, second.root.id, ctx)
    )?.history;
    assert.equal(history?.current.partial, true);
    assert.equal(history.current.events.at(-1)?.code, "paused:restart");
    assert.equal(snapshot?.progress, "built");
    assert.equal(snapshot.status, "paused");
    assert.match(snapshot.note, /restart/i);
    assert.equal((await second.send("!persist resume"))?.status, "done");
  } finally {
    await second.harness.close(ctx);
  }
});

await test("tool pause on the only round leaves no round to resume", async (t) => {
  const { send } = await session(t, [
    call("pause", "waiting"),
    reply("Waiting"),
    reply("DONE: extra"),
  ]);
  await send("!persist [1 5] work");
  assert.equal((await send("!persist resume"))?.status, "paused");
});

await test("queued status observes without spending the pending round", async (t) => {
  let report: Promise<unknown> = Promise.resolve();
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
  const denied = await latestToolResult(root);
  assert.equal(denied?.isError, true);
  assert.match(JSON.stringify(denied.content), /report-only/);
  assert.deepEqual(
    (
      await harness.snapshot(PersistentDoc, root.id, ctx)
    )?.history?.current.events.map((e) => e.code),
    [
      "workPrepared:person",
      "continueRequested",
      "reportReturn:status",
      "workPrepared:afterReport",
      "finished:marker",
    ],
  );
  const run = (await harness.snapshot(PersistentDoc, root.id, ctx))?.run;
  assert.equal(run?.note, "verified");
  assert.equal(run.completedRounds, 2);
  assert.equal(faux.state.callCount, 4);
});

for (const finish of [true, false])
  await test(`expiry during a tool permits settlement but no continuation (finish=${String(finish)})`, async (t) => {
    const { send, harness, root, faux } = await session(t, [
      async () => {
        await harness.commit(async (tx) => {
          const doc = await tx.doc(PersistentDoc, root.id);
          assert.ok(doc.run);
          doc.run.deadline = Date.now() - 1;
        }, ctx);
        return call("progress", "ready");
      },
      finish ? call("finish", "verified") : reply("more"),
      reply("Finished"),
    ]);
    const run = await send("!persist [3 1] work");
    assert.equal(run?.note, finish ? "verified" : "budget exhausted");
    assert.equal(run.completedRounds, 1);
    assert.equal(faux.state.callCount, finish ? 3 : 2);
  });

await test("tool errors during queued status do not poison the next work round", async (t) => {
  let report: Promise<unknown> = Promise.resolve();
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
  assert.equal(run.completedRounds, 4);
});

await test("queued resume on an active run cannot reset a failure streak", async (t) => {
  let resumed: Promise<unknown> = Promise.resolve();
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
  assert.deepEqual(
    (
      await harness.snapshot(PersistentDoc, root.id, ctx)
    )?.history?.current.events
      .slice(-4)
      .map((e) => e.code),
    [
      "resume:already active",
      "reportReturn:alreadyActive",
      "workPrepared:afterReport",
      "paused:failure",
    ],
  );
  const run = (await harness.snapshot(PersistentDoc, root.id, ctx))?.run;
  assert.equal(run?.pauseReason, "failure");
  assert.equal(run.completedRounds, 3);
});

await test("forking at a response starts without the parent checkpoint", async (t) => {
  const { root, send, harness } = await session(t, [
    call("progress", "built"),
    reply("PAUSE: waiting"),
  ]);
  const parent = await send("!persist ship");
  assert.equal(parent?.progress, "built");
  const { items } = await root.entries({}, 1, undefined, ctx);
  const firstEntry = items[0];
  assert.ok(firstEntry);
  const fork = await root.fork(
    firstEntry.id,
    { ownership: { kind: "ownerless" } },
    ctx,
  );
  assert.equal(
    (await harness.snapshot(PersistentDoc, fork.id, ctx))?.history,
    undefined,
  );
  assert.equal(
    (await harness.snapshot(PersistentDoc, fork.id, ctx))?.run,
    undefined,
  );
  assert.deepEqual(
    (await harness.snapshot(PersistentDoc, root.id, ctx))?.run,
    parent,
  );
});

for (const newest of ["!persist newest", "ordinary input"])
  await test(`newest placed input wins a real batch: ${newest}`, async (t) => {
    let placed: Promise<unknown> = Promise.resolve();
    const { root, send, submit, harness, faux } = await session(
      t,
      [
        async () => {
          const a = await submit("!persist older");
          const b = await submit(newest);
          placed = Promise.all([a.wait(ctx), b.wait(ctx)]);
          return reply("Ready");
        },
        reply("DONE: complete"),
      ],
      undefined,
      true,
    );
    await send("queue now");
    await placed;
    assert.equal(faux.state.callCount, 2);
    const run = (await harness.snapshot(PersistentDoc, root.id, ctx))?.run;
    assert.equal(
      run?.objective,
      newest.startsWith("!persist") ? "newest" : undefined,
    );
  });

for (const said of ["!persist inspect @file", "inspect @file"])
  await test(`only the person text authorizes work: ${said}`, async (t) => {
    const { root, harness } = await session(t, [reply("DONE: checked")]);
    const draft = inputDraft(
      person,
      said,
      [
        {
          mention: {
            type: PartyMention.name,
            subject: null,
            label: "file",
            at: said.indexOf("@"),
            end: said.length,
            outcome: "expanded",
          },
          content: [
            { type: "image", mimeType: "image/png", data: "AA==" },
            { type: "text", text: "!persist attachment" },
          ],
        },
      ],
      undefined,
      { messages: 1, text: "!persist digest" },
    );
    assert.equal(
      (await (await root.submit(draft, ctx)).wait(ctx)).status,
      "done",
    );
    const run = (await harness.snapshot(PersistentDoc, root.id, ctx))?.run;
    assert.equal(
      run?.objective,
      said.startsWith("!persist") ? "inspect @file" : undefined,
    );
  });

async function latestToolResult(
  conversation: Awaited<ReturnType<typeof session>>["root"],
) {
  return (await conversation.entries({}, 12, undefined, ctx)).items
    .flatMap((e) => e.model ?? [])
    .find((m) => m.role === "toolResult");
}

for (const note of ["   ", "x".repeat(4000), "x".repeat(4001)])
  await test(`progress validation for ${String(note.length)} chars`, async (t) => {
    const { send, root } = await session(t, [
      call("progress", note),
      reply("PAUSE: check"),
    ]);
    const run = await send("!persist test");
    const result = await latestToolResult(root);
    assert.ok(result?.role === "toolResult");
    assert.equal(result.isError, note.length !== 4000);
    assert.equal(run?.progress, note.length === 4000 ? note : "");
  });

await test("a fork cannot use persistent tools to change an active parent", {
  timeout: 5000,
}, async (t) => {
  const started = createSignal();
  const release = createSignal();
  const { root, submit, harness } = await session(t, [
    async () => {
      started.release();
      await release.promise;
      return reply("DONE: parent finished");
    },
    call("finish", "wrong conversation"),
    reply("denied"),
  ]);
  const pending = await submit("!persist work");
  await started.promise;
  try {
    const parent = (await harness.snapshot(PersistentDoc, root.id, ctx))?.run;
    assert.equal(parent?.status, "active");
    const { items } = await root.entries({}, 1, undefined, ctx);
    const firstEntry = items[0];
    assert.ok(firstEntry);
    const fork = await root.fork(
      firstEntry.id,
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: "faux", modelId: "faux-1" } },
      },
      ctx,
    );
    assert.equal(
      (
        await (
          await fork.submit(inputDraft(person, "check", []), ctx)
        ).wait(ctx)
      ).status,
      "done",
    );
    const result = await latestToolResult(fork);
    assert.match(JSON.stringify(result?.content), /main conversation/);
    assert.ok(result?.role === "toolResult" && result.isError);
    assert.deepEqual(
      (await harness.snapshot(PersistentDoc, root.id, ctx))?.run,
      parent,
    );
  } finally {
    release.release();
    await pending.wait(ctx);
  }
});

await test("a malformed input with an image ahead of the person text block cannot grant authority", async (t) => {
  const { root, harness } = await session(t, [reply("DONE: no work")]);
  const draft = inputDraft(person, "!persist hidden", []);
  const firstPart = draft.content[0];
  assert.ok(firstPart);
  const malformed = {
    ...draft,
    content: [
      firstPart,
      { type: "image" as const, mimeType: "image/png", data: "AA==" },
      ...draft.content.slice(1),
    ],
  };
  assert.equal(
    (await (await root.submit(malformed, ctx)).wait(ctx)).status,
    "done",
  );
  assert.equal(
    (await harness.snapshot(PersistentDoc, root.id, ctx))?.run,
    undefined,
  );
});

await test("malformed start preserves a paused run and status exposes a denied resume", async (t) => {
  const { send, root, harness } = await session(t, [
    reply("PAUSE: waiting"),
    call("finish", "must not finish"),
    reply("Please confirm."),
    call("status"),
    reply("No rounds left."),
  ]);
  const paused = await send("!persist [1 5] original");
  assert.equal(paused?.status, "paused");
  assert.deepEqual(await send("!!persist [10 30] other"), paused);
  assert.deepEqual(await send("!persist resume"), paused);
  const state = await harness.snapshot(PersistentDoc, root.id, ctx);
  assert.equal(state?.lastResume?.outcome, "round limit reached");
  const { items } = await root.entries({}, 64, undefined, ctx);
  const results = items
    .flatMap((e) => e.model ?? [])
    .filter((m) => m.role === "toolResult");
  assert.equal(results.length, 2);
  assert.match(
    JSON.stringify(results.find((m) => m.toolName === "persistent_finish")),
    /persistent_finish rejected:.*paused.*no usable budget/,
  );
  const statusResult = results.find((m) => m.toolName === "persistent_status");
  const part = statusResult?.content[0];
  assert.equal(part?.type, "text");
  const snapshot: unknown = JSON.parse(part.text);
  assert.ok(typeof snapshot === "object" && snapshot !== null);
  const record: Record<string, unknown> = { ...snapshot };
  assert.deepEqual(record["lastResume"], state.lastResume);
  assert.equal(record["completedRounds"], 1);
  const observedAt = record["observedAt"];
  assert.ok(typeof observedAt === "string");
  assert.equal(record["remainingMs"], paused.deadline - Date.parse(observedAt));
});
await test("queued ordinary input displaces a requested continuation before preparation", async (t) => {
  let placed!: Promise<unknown>;
  const { send, submit, harness, root } = await session(t, [
    async () => {
      placed = (await submit("question")).wait(ctx);
      return reply("more");
    },
    reply("answer"),
  ]);
  await send("!persist work");
  await placed;
  const history = (await harness.snapshot(PersistentDoc, root.id, ctx))
    ?.history;
  assert.deepEqual(
    history?.current.events.map((e) => e.code),
    ["workPrepared:person", "continueRequested", "interrupted:queued input"],
  );
  assert.equal(history.current.completedRounds, 1);
});

await test("persistent_history projects receipts without disclosing notes or changing the terminal run", async (t) => {
  const { send, harness, root } = await session(t, [
    call("progress", "secret progress"),
    call("finish", "secret evidence"),
    reply("ok"),
    call("history"),
    reply("read"),
  ]);
  await send("!persist secret objective");
  const before = await harness.snapshot(PersistentDoc, root.id, ctx);
  await send("show history");
  const after = await harness.snapshot(PersistentDoc, root.id, ctx);
  assert.deepEqual(before?.run, after?.run);
  assert.deepEqual(before?.history, after?.history);
  const { items } = await root.entries({}, 64, undefined, ctx);
  const result = items
    .flatMap((e) => e.model ?? [])
    .find(
      (m) => m.role === "toolResult" && m.toolName === "persistent_history",
    );
  assert.ok(result?.role === "toolResult" && !result.isError);
  const text = JSON.stringify(result.content);
  assert.match(text, /Checkpoint recorded/);
  assert.match(text, /Evidence accepted via tool/);
  assert.doesNotMatch(text + JSON.stringify(after?.history), /secret/);
  assert.doesNotMatch(text, /toolTask|boot/);
});

for (const action of ["progress", "finish", "pause", "stop"])
  await test(`persistent_${action} reports rejection after a subagent interrupts work`, async (t) => {
    let placed!: Promise<unknown>;
    const { send, submit, harness, root } = await session(t, [
      call("progress", "checkpoint"),
      async () => {
        placed = (
          await submit("report", {
            kind: "subagent",
            conversation: ids.conversation("2"),
            name: "child",
            outcome: "answered",
          })
        ).wait(ctx);
        return reply("more");
      },
      call(action, "private note"),
      reply("reported"),
    ]);
    await send("!persist [3 5] private objective");
    await placed;
    const state = await harness.snapshot(PersistentDoc, root.id, ctx);
    assert.equal(state?.run?.status, "paused");
    assert.equal(state.run.completedRounds, 1);
    assert.equal(state.run.progress, "checkpoint");
    assert.deepEqual(
      state.history?.current.events.map((e) => e.code),
      [
        "workPrepared:person",
        "checkpoint",
        "continueRequested",
        "interrupted:queued input",
      ],
    );
    const result = await latestToolResult(root);
    assert.equal(result?.toolName, `persistent_${action}`);
    assert.equal(result.isError, true, JSON.stringify(result.content));
    const part = result.content[0];
    assert.equal(part?.type, "text");
    assert.ok(part.text.includes(`persistent_${action} rejected`));
    assert.match(part.text, /paused/);
    assert.match(part.text, /persistent_status/);
    assert.match(part.text, /person.*!persist resume/);
    assert.doesNotMatch(part.text, /private/);
  });
