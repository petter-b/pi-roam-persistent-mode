import { defineFacet } from "@earendil-works/pi-roam/v1";
import {
  defineExtension,
  GenerationTask,
  hook,
  ROOT_CONVERSATION_ID,
  UserEntry,
  type EntryRecord,
} from "@earendil-works/pi-roam/v1/worker";
import {
  INPUT_ENTRY,
  inputAuthor,
  saidParts,
} from "@earendil-works/pi-roam/v1/harness";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { advance, start, type Run } from "./rounds.ts";

import { persistentPlugin } from "./plugin.ts";
const roundHeader = "<persistent_round>\n";

/** Recover the current round from newest-first history. Never look past unrelated input. */
export function readPersistentRun(
  entries: readonly EntryRecord[],
): Run | undefined {
  let round = 1;
  for (const entry of entries) {
    const message = entry.model?.find((m) => m.role === "user");
    if (!message) continue;
    if (
      entry.kind === UserEntry.kind &&
      typeof message.content === "string" &&
      message.content.startsWith(roundHeader)
    ) {
      round++;
      continue;
    }
    if (
      entry.kind !== INPUT_ENTRY ||
      inputAuthor(entry)?.kind !== "person" ||
      typeof message.content === "string"
    )
      return;
    const [part] = saidParts(message.content, entry);
    if (part?.type !== "text") return;
    const match = /^!persist(?: \[(\d+) (\d+)\])?\s+(?!\s|\[)([\s\S]+)$/.exec(
      part.text,
    );
    if (!match) return;
    try {
      const run = start(
        match[3],
        Number(match[1] ?? 5),
        Number(match[2] ?? 30),
        message.timestamp,
      );
      if (round <= run.maxRounds) return { ...run, round };
    } catch {
      /* Invalid budgets never start a loop. */
    }
    return;
  }
  return;
}

/** One worker extension: no separate scheduler, credentials or background submissions. */
export const persistentExtension = defineExtension({
  name: persistentPlugin.id("rounds"),
  hooks: [
    hook(GenerationTask, {
      async beforeRequest(request, api, ctx) {
        if (api.conversationId !== ROOT_CONVERSATION_ID) return;
        // Ordinary requests need no history reads. Only committed metadata can authorize a run.
        const latest = request.messages.findLast((m) => m.role === "user");
        if (
          !latest ||
          !(typeof latest.content === "string"
            ? latest.content.startsWith(roundHeader)
            : latest.content.some(
                (p) => p.type === "text" && p.text.startsWith("!persist"),
              ))
        )
          return;
        const run = readPersistentRun(
          (await api.entries({}, 128, undefined, ctx)).items,
        );
        if (!run) return;
        const more = advance(run, api.now()).status === "active";
        const content =
          `Persistent mode, round ${run.round}/${run.maxRounds}. Objective: ${run.objective}\n` +
          `Make concrete progress now. Finish with DONE: and verification evidence, PAUSE: and a question if blocked, or STOP: and the reason. ` +
          (more
            ? `If more work is possible, end with a separate final line CONTINUE: followed by the next concrete step.`
            : `Budget reached. Report remaining work; do not request another round.`);
        return {
          messages: [
            ...request.messages,
            { role: "user", content, timestamp: api.now() },
          ],
        };
      },
      async onYield(answer, api, ctx) {
        if (
          api.conversationId !== ROOT_CONVERSATION_ID ||
          answer.stopReason !== "stop"
        )
          return;
        const text = answer.content
          .filter((c) => c.type === "text")
          .map((c) => c.text)
          .join("\n")
          .trim();
        if (
          !/(?:^|\n)CONTINUE:[ \t]+\S[^\n]*$/.test(text) ||
          /^(DONE|STOP|PAUSE):/m.test(text)
        )
          return;
        const run = readPersistentRun(
          (await api.entries({}, 128, undefined, ctx)).items,
        );
        if (!run) return;
        const next = advance(run, api.now());
        if (next.status !== "active") return;
        return {
          kind: "continue",
          continue: `${roundHeader}Round ${next.round}/${next.maxRounds}. Continue the objective.\n</persistent_round>`,
        };
      },
    }),
  ],
});

export default defineFacet((_host, self) => {
  self.contribute(HarnessPlugins, [persistentExtension]);
});
