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

// A historical tool result, not a live control: old cards must never imply they can resume a run.
export const snapshotCard: ToolCard = {
  hasResult: (call) => !!readStatusCard(call.output),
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
                {state.secondsLeft === 0
                  ? "Deadline expired"
                  : `${Math.floor(state.secondsLeft / 60)}m ${state.secondsLeft % 60}s until deadline`}{" "}
                as of {state.observedAt}
              </div>
            )}
          </>
        )}
        {state.resume && (
          <div>
            Last resume: {state.resume.outcome} at {state.resume.attemptedAt}
          </div>
        )}
        {state.detail && <div>{state.detail}</div>}
      </section>
    );
  },
};
export default defineFacet((_host, self) => {
  toolCard(self, persistentStatusTool, snapshotCard);
  for (const action of persistentActions)
    toolCard(self, persistentActionTools[action], snapshotCard);
});
