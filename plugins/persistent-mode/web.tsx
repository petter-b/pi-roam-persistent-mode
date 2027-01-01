import {
  persistentActions,
  persistentActionTools,
  persistentStatusTool,
} from "./plugin.ts";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import {
  toolCard,
  type ToolCard,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { readStatusCard } from "./status-card.ts";

function formatRemainingSeconds(secondsLeft: number): string {
  if (secondsLeft === 0) return "Deadline expired";
  const minutes = Math.floor(secondsLeft / 60);
  const seconds = secondsLeft % 60;
  return `${String(minutes)}m ${String(seconds)}s until deadline`;
}

// A historical tool result, not a live control: old cards must never imply they can resume a run.
export const snapshotCard: ToolCard = {
  hasResult: (call) => Boolean(readStatusCard(call.output)),
  result: ({ call }) => {
    const state = readStatusCard(call.output);
    if (!state) return null;
    return (
      <section
        style={{
          borderInlineStart: "3px solid currentColor",
          paddingInlineStart: "0.8em",
          overflowWrap: "anywhere",
        }}
      >
        <strong>Persistent mode · {state.status}</strong>
        {state.kind === "run" && (
          <>
            <div>
              Completed {state.completedRounds}/{state.maxRounds} · Round{" "}
              {state.round}/{state.maxRounds} · Deadline{" "}
              <time dateTime={state.deadline}>
                {new Date(state.deadline).toLocaleString()}
              </time>
            </div>
            {state.secondsLeft !== undefined && (
              <div>
                {formatRemainingSeconds(state.secondsLeft)} as of{" "}
                {state.observedAt}
              </div>
            )}
          </>
        )}
        {state.resume && (
          <div>
            Last resume: {state.resume.outcome} at {state.resume.attemptedAt}
          </div>
        )}
        {state.kind === "run" && state.detail && <div>{state.detail}</div>}
      </section>
    );
  },
};
export default defineFacet((_host, self) => {
  toolCard(self, persistentStatusTool, snapshotCard);
  for (const action of persistentActions)
    toolCard(self, persistentActionTools[action], snapshotCard);
});
