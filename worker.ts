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
  applyAction,
  beginPersistentRequest,
  applyInput,
  pausePersistentRun,
  recordPersistentToolFailure,
  settleRound,
  type PersistentState,
} from "./persistent-state.ts";
import { parsePersistentCommand } from "./commands.ts";
import {
  persistentActions,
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

/** Don't parse chat digests, expanded mentions, agent messages or plugin-drawn input. */
export function personCommand(entry: EntryRecord | undefined) {
  if (entry?.kind !== INPUT_ENTRY || inputAuthor(entry)?.kind !== "person")
    return;
  const message = entry.model?.[0];
  if (message?.role !== "user" || typeof message.content === "string") return;
  const [part] = saidParts(message.content, entry);
  return part?.type === "text" ? part.text : undefined;
}

async function currentInput(tx: Tx) {
  const live = (await tx.doc(LiveDoc, root)).run;
  const id = live?.inputs.at(-1);
  if (id === undefined) return;
  const submission = await tx.submission(id);
  if (submission?.type === "input" && submission.status === "placed")
    return submission.entry;
  return;
}

function summary(s: PersistentState) {
  const r = s.run;
  if (!r) return "No persistent objective.";
  return JSON.stringify({
    status: r.status,
    objective: r.objective,
    round: r.round,
    maxRounds: r.maxRounds,
    started: new Date(r.started).toISOString(),
    deadline: new Date(r.deadline).toISOString(),
    progress: r.progress,
    note: r.note,
    pauseReason: r.pauseReason,
    completedRounds: r.completedRounds,
  });
}
function prompt(s: PersistentState) {
  if (s.notice)
    return `${s.notice} Do not work on the objective. ${summary(s)}`;
  if (s.run?.status !== "active") return;
  return `Persistent mode: ${summary(s)}\nMake concrete progress. Use persistent_progress for checkpoints, persistent_finish with evidence when verified, persistent_pause if blocked, or persistent_stop if unsafe. A normal final answer automatically starts another round while budget remains. End with DONE: evidence, PAUSE: reason or STOP: reason if tools are unavailable.`;
}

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
        return { output: [{ type: "text", text: summary(state ?? {}) }] };
      },
    }),
    ...persistentActions.map((action) =>
      defineTool({
        name: `persistent_${action}`,
        scope: "main",
        direct: true,
        description: `Persistent mode: ${action}. Provide a progress note, verification evidence for finish, or a reason to pause or stop.`,
        parameters: obj({ note: str({ min: 1, max: 4000 }) }),
        async execute({ note }, api, ctx) {
          if (api.conversationId !== root || !note.trim())
            throw Error(
              "Persistent mode requires the main conversation and a nonempty note.",
            );
          const text = await api.commit(async (tx) => {
            const s = await tx.doc(PersistentDoc, root);
            if (
              s.notice ||
              s.boot !== boot ||
              s.run?.status !== "active" ||
              s.input !== (await currentInput(tx))
            )
              return "No active persistent run for this input.";
            applyAction(s, action, note);
            return summary(s);
          }, ctx);
          return { output: [{ type: "text", text }] };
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
          if (api.conversationId !== root) return;
          const content = await getHarness()?.commit(async (tx) => {
            const input = await currentInput(tx);
            if (input === undefined) return;
            const s = await tx.doc(PersistentDoc, root);
            const previous = s.input;
            const restarted = s.boot !== boot && s.run?.status === "active";
            if (previous !== input || s.boot !== boot)
              applyInput(
                s,
                input,
                boot,
                personCommand(await tx.entry(input)),
                api.now(),
              );
            if (restarted && previous === input)
              s.notice = "Worker restarted. Report the pause; do not resume.";
            beginPersistentRequest(s, api.taskId, api.now());
            return prompt(s);
          }, ctx);
          if (content)
            return {
              messages: [
                ...request.messages,
                { role: "user", content, timestamp: api.now() },
              ],
            };
          return;
        },
        async afterTools(_assistant, results, api, ctx) {
          if (api.conversationId !== root) return;
          for (const id of results) {
            const m = (await api.entry(id, ctx))?.model?.[0];
            if (m?.role === "toolResult" && m.isError) {
              await getHarness()?.commit(async (tx) => {
                const s = await tx.doc(PersistentDoc, root);
                recordPersistentToolFailure(s, api.taskId);
              }, ctx);
              break;
            }
          }
          return;
        },
        async onYield(answer, api, ctx) {
          if (api.conversationId !== root) return;
          const text = answer.content
            .filter((c) => c.type === "text")
            .map((c) => c.text)
            .join("\n")
            .trim();
          const next = await getHarness()?.commit(async (tx) => {
            const s = await tx.doc(PersistentDoc, root);
            if (
              s.boot !== boot ||
              s.task !== api.taskId ||
              s.run?.status !== "active" ||
              s.input !== (await currentInput(tx))
            )
              return;
            if (answer.stopReason !== "stop") {
              pausePersistentRun(s, "interrupted", "Interrupted.");
              return;
            }
            settleRound(s, api.taskId, text, api.now());
            if (s.run.status === "active")
              return `<persistent_round>\nRound ${s.run.round}/${s.run.maxRounds}. Continue the objective.\n</persistent_round>`;
            return;
          }, ctx);
          if (next) return { kind: "continue", continue: next };
          return;
        },
        async onRunEnd(end, api, ctx) {
          if (api.conversationId !== root) return;
          await getHarness()?.commit(async (tx) => {
            const s = await tx.doc(PersistentDoc, root);
            if (s.task !== end.taskId || s.run?.status !== "active") return;
            // Durable places queued input instead of taking our requested continuation.
            if (end.kind !== "unanswered") {
              const next = await currentInput(tx);
              if (next !== undefined && next !== s.input) {
                const text = personCommand(await tx.entry(next));
                // Let the placed command own the transition. A synthetic pause
                // would mask a user pause or let resume reset active guardrails.
                const action = text && parsePersistentCommand(text)?.action;
                if (
                  action === "status" ||
                  action === "pause" ||
                  action === "resume"
                )
                  return;
              }
            }
            pausePersistentRun(
              s,
              "interrupted",
              end.kind === "unanswered"
                ? `Run ended: ${end.reason}`
                : "Continuation interrupted.",
            );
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
