# Persistent Mode Agent Guidance

- Entry points: `commands.ts` (command grammar), `persistent-state.ts` (run state machine and fences), `worker.ts` (Durable adapter), `status-card.ts` and `web.tsx` (snapshot serialization and read-only transcript card).
- Required local and CI gate: `npm run check` (`tsc --noEmit`, `pi-roam plugin check`, typed ESLint with `tsgo`, Biome formatting and cognitive complexity, and `node:test`). Format explicitly with `npm run format`.
- Authority and recovery invariants: only a direct person's own main-conversation input can start or resume work; forks and worker restarts never inherit active continuation authority; report-only turns never consume a pending work round; transcript cards are historical snapshots, never live controls.
- Do not add lint suppressions, raise complexity limits (10 cyclomatic / 10 cognitive), weaken boundary validation, or install into a live Pi Roam server without explicit approval.
