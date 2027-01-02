import { formatHistory } from "./run-history.ts";
import { formatStatusSnapshot } from "./status-card.ts";
import { contribute, defineFacet, obj, str } from "@earendil-works/pi-roam/v1";
import {
  defineDoc,
  defineExtension,
  GenerationTask,
  hook,
  LiveDoc,
  ROOT_CONVERSATION_ID as root,
  uuidv7,
  type EntryRecord,
  type Harness,
  type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import {
  INPUT_ENTRY,
  inputAuthor,
  saidParts,
} from "@earendil-works/pi-roam/v1/harness";
import {
  defineTool,
  HarnessPlugins,
  SessionHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
  executeAction,
  MAX_PERSISTENT_NOTE_LENGTH,
  handleRunEnd,
  prepareRequest,
  recordToolFailure,
  settleTurn,
  type ActionRejection,
  type PersistentState,
} from "./persistent-state.ts";
import {
  persistentActions,
  persistentActionTools,
  persistentHistoryTool,
  persistentStatusTool,
  persistentPlugin,
} from "./plugin.ts";

/** A fork never inherits the authority to keep working. */
export const PersistentDoc = defineDoc<PersistentState>({
  kind: persistentPlugin.id("run"),
  scope: "conversation",
  version: 1,
  history: "latest",
  fork: "initial",
  initial: () => ({}),
  checkpointWhen: () => true,
});

function isPersonInputEntry(
  entry: EntryRecord | undefined,
): entry is EntryRecord {
  return (
    entry !== undefined &&
    entry.kind === INPUT_ENTRY &&
    inputAuthor(entry)?.kind === "person"
  );
}

/** Don't parse chat digests, expanded mentions, agent messages or plugin-drawn input. */
function personCommand(entry: EntryRecord | undefined): string | undefined {
  if (!isPersonInputEntry(entry)) return undefined;
  const message = entry.model?.[0];
  if (message?.role !== "user" || typeof message.content === "string")
    return undefined;
  const [part] = saidParts(message.content, entry);
  return part?.type === "text" ? part.text : undefined;
}

async function currentInput(tx: Tx) {
  const live = (await tx.doc(LiveDoc, root)).run;
  const id = live?.inputs.at(-1);
  if (id === undefined) return undefined;
  const submission = await tx.submission(id);
  if (submission?.type === "input" && submission.status === "placed")
    return submission.entry;
  return undefined;
}

async function readQueuedInput(tx: Tx, previousInput: number | undefined) {
  const nextInput = await currentInput(tx);
  const nextText =
    nextInput !== undefined && nextInput !== previousInput
      ? personCommand(await tx.entry(nextInput))
      : undefined;
  return { nextInput, nextText };
}

const rejectionAdvice: Record<ActionRejection, string> = {
  missing:
    "No persistent objective. Only a person can start one with !persist <objective>.",
  paused:
    "The run is paused. Only a person can send !persist resume while budget remains.",
  budget:
    "The run is paused with no usable budget. A person must start a new run to continue.",
  done: "The run is already done. Do not retry.",
  stopped: "The run was stopped. Do not retry.",
  report:
    "This turn is report-only. Report status without working on the objective.",
  stale: "This input or worker no longer owns the run. Do not retry.",
  blank: "Provide a nonempty note.",
};

function persistentTools(boot: string) {
  return [
    defineTool({
      name: persistentStatusTool,
      scope: "main",
      direct: true,
      description: "Read the current persistent run.",
      parameters: obj({}),
      async execute(_, api, ctx) {
        if (api.conversationId !== root)
          throw Error("Persistent mode requires the main conversation.");
        const state = await api.snapshot(PersistentDoc, root, ctx);
        return {
          output: [
            {
              type: "text",
              text: formatStatusSnapshot(
                state?.run,
                Date.now(),
                state?.lastResume,
              ),
            },
          ],
        };
      },
    }),
    defineTool({
      name: persistentHistoryTool,
      scope: "main",
      direct: true,
      description:
        "Read the current and previous persistent run history without changing either run.",
      parameters: obj({}),
      async execute(_, api, ctx) {
        if (api.conversationId !== root)
          throw Error("Persistent mode requires the main conversation.");
        const state = await api.snapshot(PersistentDoc, root, ctx);
        return { output: [{ type: "text", text: formatHistory(state) }] };
      },
    }),
    ...persistentActions.map((action) =>
      defineTool({
        name: persistentActionTools[action],
        scope: "main",
        direct: true,
        description: `Persistent mode: ${action}. Provide a progress note, verification evidence for finish, or a reason to pause or stop.`,
        parameters: obj({
          note: str({ min: 1, max: MAX_PERSISTENT_NOTE_LENGTH }),
        }),
        async execute({ note }, api, ctx) {
          if (api.conversationId !== root)
            throw Error(
              `${persistentActionTools[action]} rejected: use the main conversation.`,
            );
          const result = await api.commit(async (tx) => {
            const s = await tx.doc(PersistentDoc, root);
            return executeAction(s, {
              boot,
              input: await currentInput(tx),
              now: Date.now(),
              toolTask: api.taskId,
              action,
              note,
            });
          }, ctx);
          const text = result.ok
            ? result.snapshot
            : `${persistentActionTools[action]} rejected: no change applied. ${rejectionAdvice[result.reason]} Check persistent_status before taking further action.`;
          return { isError: !result.ok, output: [{ type: "text", text }] };
        },
      }),
    ),
  ];
}

/** One installation per worker. A new boot cannot authorize another round of a recovered run. */
export function createPersistentExtension(
  getHarness: () => Harness | undefined,
) {
  const boot = uuidv7();
  return defineExtension({
    name: persistentPlugin.id("rounds"),
    tools: persistentTools(boot),
    hooks: [
      hook(GenerationTask, {
        async beforeRequest(request, api, ctx) {
          if (api.conversationId !== root) return undefined;
          const content = await getHarness()?.commit(async (tx) => {
            const input = await currentInput(tx);
            if (input === undefined) return undefined;
            const s = await tx.doc(PersistentDoc, root);
            return prepareRequest(s, {
              input,
              boot,
              task: api.taskId,
              text:
                s.input === input
                  ? undefined
                  : personCommand(await tx.entry(input)),
              now: api.now(),
            });
          }, ctx);
          if (content)
            return {
              messages: [
                ...request.messages,
                { role: "user", content, timestamp: api.now() },
              ],
            };
          return undefined;
        },
        async afterTools(_assistant, results, api, ctx) {
          if (api.conversationId !== root) return;
          for (const id of results) {
            const m = (await api.entry(id, ctx))?.model?.[0];
            if (m?.role === "toolResult" && m.isError) {
              await getHarness()?.commit(async (tx) => {
                const s = await tx.doc(PersistentDoc, root);
                recordToolFailure(s, api.taskId);
              }, ctx);
              break;
            }
          }
        },
        async onYield(answer, api, ctx) {
          if (api.conversationId !== root) return undefined;
          const text = answer.content
            .filter((c) => c.type === "text")
            .map((c) => c.text)
            .join("\n")
            .trim();
          const next = await getHarness()?.commit(async (tx) => {
            const s = await tx.doc(PersistentDoc, root);
            if (s.run?.status !== "active") return undefined;
            return settleTurn(s, {
              boot,
              input: await currentInput(tx),
              task: api.taskId,
              stopReason: answer.stopReason,
              text,
              now: api.now(),
            });
          }, ctx);
          if (next) return { kind: "continue", continue: next };
          return undefined;
        },
        async onRunEnd(end, api, ctx) {
          if (api.conversationId !== root) return;
          await getHarness()?.commit(async (tx) => {
            const s = await tx.doc(PersistentDoc, root);
            if (s.run?.status !== "active" || s.task !== end.taskId) return;
            if (end.kind === "unanswered") {
              handleRunEnd(s, {
                task: end.taskId,
                kind: "unanswered",
                now: api.now(),
                reason: end.reason,
              });
              return;
            }
            const { nextInput, nextText } = await readQueuedInput(tx, s.input);
            handleRunEnd(s, {
              task: end.taskId,
              kind: "answered",
              now: api.now(),
              cut: end.cut,
              nextInput,
              nextText,
            });
          }, ctx);
        },
      }),
    ],
  });
}

export default defineFacet((host) => {
  contribute(host, persistentPlugin.id("worker"), (self) => {
    const harness = self.registry(SessionHarness);
    self.contribute(HarnessPlugins, [
      createPersistentExtension(() => harness.value?.durable),
    ]);
  });
});
