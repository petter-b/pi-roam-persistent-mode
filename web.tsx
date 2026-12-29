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
        <div>
          Round {state.round}/{state.maxRounds} · Deadline{" "}
          <time dateTime={state.deadline}>
            {new Date(state.deadline).toLocaleString()}
          </time>
        </div>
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
