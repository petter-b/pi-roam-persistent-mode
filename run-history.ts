import type { PersistentState, PersistentRun } from "./persistent-state.ts";
import { MAX_PERSISTENT_ROUNDS } from "./commands.ts";
import type { ResumeAttempt } from "./status-card.ts";

const cuts = [
  "aborted",
  "faulted",
  "orphaned",
  "restart_limit",
  "unknown",
] as const;
const failures = [
  ...cuts,
  "model_error",
  "no_model",
  "reset",
  "interrupted",
  "nothing_to_answer",
  "turn_limit",
] as const;
const outcomes = [
  "resumed",
  "already active",
  "done",
  "stopped",
  "deadline expired",
  "round limit reached",
  "invalid round count",
] as const;
const codes = [
  "checkpoint",
  "continueRequested",
  "workPrepared:person",
  "workPrepared:automatic",
  "workPrepared:resume",
  "workPrepared:afterReport",
  "workPrepared:unknown",
  "reportReturn:status",
  "reportReturn:alreadyActive",
  "reportReturn:unknown",
  "paused:person",
  "paused:tool",
  "paused:marker",
  "paused:restart",
  "paused:failure",
  "paused:repetition",
  "budget:deadline expired",
  "budget:round limit reached",
  "budget:invalid round count",
  "interrupted:new input",
  "interrupted:non-normal yield",
  "interrupted:queued input",
  "interrupted:answered end",
  "interrupted:unknown",
  "finished:tool",
  "finished:marker",
  "stopped:tool",
  "stopped:marker",
  "stopped:person",
  ...outcomes.map((value) => `resume:${value}` as const),
  ...cuts.map((value) => `answered cut:${value}` as const),
  ...cuts.map((value) => `deferred cut:${value}` as const),
  ...cuts.map((value) => `queued cut:${value}` as const),
  ...failures.map((value) => `unanswered:${value}` as const),
] as const;

type EventCode = (typeof codes)[number];
type HistoryEvent = {
  at: number;
  round: number;
  completedRounds: number;
  code: EventCode;
  toolTask?: number;
};
type HistoryRun = Pick<
  PersistentRun,
  | "status"
  | "started"
  | "deadline"
  | "maxRounds"
  | "round"
  | "completedRounds"
  | "pauseReason"
  | "roundStarted"
> & {
  lastResume?: ResumeAttempt;
  partial: boolean;
  events: HistoryEvent[];
};

/** Run history is optional even on document version 1. Never authorizes work. */
export type RunHistory = {
  schema: 1;
  current: HistoryRun;
  previous?: HistoryRun;
};

function member<T extends string>(
  list: readonly T[],
  value: unknown,
): value is T {
  return typeof value === "string" && list.includes(value as T);
}

/** Project a run end reason without copying Durable error details. */
export function runEndCode(
  kind: string,
  queued: boolean,
  reason?: string,
  cut?: string,
): EventCode {
  if (kind === "unanswered")
    return `unanswered:${member(failures, reason) ? reason : "unknown"}`;
  if (kind !== "answered") return "interrupted:unknown";
  if (cut !== undefined)
    return `${queued ? "queued cut" : "answered cut"}:${member(cuts, cut) ? cut : "unknown"}`;
  return queued ? "interrupted:queued input" : "interrupted:answered end";
}

function fields(value: unknown, keys: string[]) {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}
function time(value: number) {
  return Number.isSafeInteger(value) && Math.abs(value) <= 8640000000000000;
}
function counts(
  { round, completedRounds }: Pick<HistoryEvent, "round" | "completedRounds">,
  max: number,
) {
  return (
    Number.isInteger(round) &&
    round >= 1 &&
    round <= max &&
    Number.isInteger(completedRounds) &&
    completedRounds >= 0 &&
    completedRounds <= round
  );
}
function bytes(run: HistoryRun) {
  return new TextEncoder().encode(JSON.stringify(run)).length;
}
function pauseObservation({ code }: HistoryEvent): HistoryRun["pauseReason"] {
  switch (code) {
    case "paused:person":
      return "user";
    case "paused:tool":
    case "paused:marker":
      return "blocked";
    case "paused:restart":
      return "restart";
    case "paused:failure":
      return "failure";
    case "paused:repetition":
      return "repetition";
  }
  if (code.startsWith("budget:")) return "budget";
  if (/^(interrupted|answered cut|queued cut|unanswered):/.test(code))
    return "interrupted";
}

function validRun(run: HistoryRun) {
  if (
    !fields(run, [
      "started",
      "deadline",
      "status",
      "round",
      "completedRounds",
      "maxRounds",
      "roundStarted",
      "pauseReason",
      "lastResume",
      "partial",
      "events",
    ]) ||
    !time(run.started) ||
    !time(run.deadline) ||
    run.deadline < run.started ||
    !Number.isInteger(run.maxRounds) ||
    run.maxRounds > MAX_PERSISTENT_ROUNDS ||
    !counts(run, run.maxRounds) ||
    !member(["active", "done", "paused", "stopped"], run.status) ||
    (run.status === "paused"
      ? !member(
          [
            "user",
            "blocked",
            "budget",
            "restart",
            "failure",
            "repetition",
            "interrupted",
          ],
          run.pauseReason,
        )
      : run.pauseReason !== undefined) ||
    typeof run.roundStarted !== "boolean" ||
    typeof run.partial !== "boolean" ||
    !Array.isArray(run.events) ||
    run.events.length > 24
  )
    return false;
  let previous: HistoryEvent | undefined;
  for (const e of run.events) {
    if (
      !fields(e, ["at", "round", "completedRounds", "code", "toolTask"]) ||
      !time(e.at) ||
      !counts(e, run.round) ||
      e.completedRounds > run.completedRounds ||
      (previous &&
        (e.round < previous.round ||
          e.completedRounds < previous.completedRounds)) ||
      !member(codes, e.code) ||
      (e.code === "continueRequested" &&
        (e.completedRounds !== e.round || e.round >= run.round)) ||
      (e.toolTask !== undefined &&
        (e.code !== "checkpoint" ||
          !Number.isSafeInteger(e.toolTask) ||
          e.toolTask < 0))
    )
      return false;
    if (
      !run.partial &&
      e.code === "workPrepared:automatic" &&
      (previous?.code !== "continueRequested" ||
        previous.round + 1 !== e.round ||
        previous.completedRounds !== e.completedRounds)
    )
      return false;
    previous = e;
  }
  if (!run.partial) {
    if (run.status === "active") {
      const latest = run.events.findLast(
        (e) => e.code === "resume:resumed" || !!pauseObservation(e),
      );
      if (latest && pauseObservation(latest)) return false;
    }
    if (run.status === "paused") {
      // Denied attempts leave the original pause in force.
      const pause = run.events.findLast(
        (e) => !e.code.startsWith("resume:") || e.code === "resume:resumed",
      );
      if (
        !pause ||
        pauseObservation(pause) !== run.pauseReason ||
        pause.round !== run.round ||
        pause.completedRounds !== run.completedRounds
      )
        return false;
    }
    // A continuation receipt precedes the round increment in the same commit.
    if (
      !previous ||
      run.events[0].code !== "workPrepared:person" ||
      previous.completedRounds !== run.completedRounds ||
      previous.round + (previous.code === "continueRequested" ? 1 : 0) !==
        run.round
    )
      return false;
  }
  const terminalIndex = run.events.findIndex((e) =>
    /^(finished|stopped):/.test(e.code),
  );
  if (terminalIndex !== -1) {
    const status = run.events[terminalIndex].code.startsWith("finished:")
      ? "done"
      : "stopped";
    if (run.status !== status) return false;
    // Only a denied resume can produce another receipt for a terminal run.
    if (
      run.events
        .slice(terminalIndex + 1)
        .some((e) => e.code !== `resume:${status}`)
    )
      return false;
  } else if (
    !run.partial &&
    (run.status === "done" || run.status === "stopped")
  )
    return false;
  const attempt = run.lastResume;
  const receipt = run.events.findLast((e) => e.code.startsWith("resume:"));
  if (attempt !== undefined) {
    if (
      !fields(attempt, ["attemptedAt", "outcome"]) ||
      !member(outcomes, attempt.outcome) ||
      typeof attempt.attemptedAt !== "string"
    )
      return false;
    const at = Date.parse(attempt.attemptedAt);
    if (!time(at) || new Date(at).toISOString() !== attempt.attemptedAt)
      return false;
    if (
      receipt
        ? receipt.at !== at || receipt.code !== `resume:${attempt.outcome}`
        : !run.partial
    )
      return false;
  } else if (receipt) return false;
  return bytes(run) <= 6144;
}

function header(run: PersistentRun, attempt?: ResumeAttempt) {
  const {
    status,
    started,
    deadline,
    round,
    completedRounds,
    maxRounds,
    pauseReason,
  } = run;
  return {
    status,
    started,
    deadline,
    round,
    completedRounds,
    maxRounds,
    roundStarted: !!run.roundStarted,
    ...(pauseReason !== undefined ? { pauseReason } : {}),
    ...(attempt !== undefined
      ? {
          lastResume: {
            outcome: attempt?.outcome,
            attemptedAt: attempt?.attemptedAt,
          },
        }
      : {}),
  };
}

/** Validate history against the current checkpoint before any lifecycle mutation. */
export function readHistory(state: PersistentState) {
  const { history, run, lastResume } = state;
  if (
    !history ||
    !run ||
    !fields(history, ["schema", "current", "previous"]) ||
    history.schema !== 1 ||
    !validRun(history.current) ||
    (history.previous !== undefined && !validRun(history.previous))
  )
    return;
  const current = history.current;
  if (
    (current.lastResume === undefined) !== (lastResume === undefined) ||
    current.lastResume?.outcome !== lastResume?.outcome ||
    current.lastResume?.attemptedAt !== lastResume?.attemptedAt
  )
    return;
  const { lastResume: _, ...expected } = header(run, lastResume);
  if (current.pauseReason !== run.pauseReason) return;
  for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
    if (current[key] !== expected[key]) return;
  }
  return history;
}

function trimHistory(run: HistoryRun) {
  const events = run.events;
  while (events.length > 24 || bytes(run) > 6144) {
    run.partial = true;
    const pause = events.findLast(pauseObservation);
    const resume = events.findLast((e) => e.code.startsWith("resume:"));
    const index = events.findIndex(
      (e) =>
        e !== pause && e !== resume && !/^(finished|stopped):/.test(e.code),
    );
    if (index < 0) break;
    events.splice(index, 1);
  }
}

/** Observe one transaction. Rotate immediately before replacing the run; save after its final counter update. */
export function observeHistory(state: PersistentState, at: number) {
  let changed = false;
  const prior = readHistory(state);
  let previous = prior?.previous;
  let events = prior ? [...prior.current.events] : ([] as HistoryEvent[]);
  let partial = prior?.current.partial ?? true;
  function snapshot(): HistoryRun | undefined {
    if (!state.run) return;
    const run = { ...header(state.run, state.lastResume), partial, events };
    trimHistory(run);
    if (validRun(run)) return run;
  }
  return {
    rotate() {
      changed = true;
      previous = snapshot();
      events = [];
      partial = false;
    },
    deferredCut(cut: string) {
      if (!events.at(-1)?.code.startsWith("deferred cut:"))
        this.record(`deferred cut:${member(cuts, cut) ? cut : "unknown"}`);
    },
    prepared(fresh: boolean, sameInput: boolean) {
      const last = events.at(-1);
      if (fresh) return this.record("workPrepared:person");
      if (last?.code === "resume:resumed" && !sameInput)
        return this.record("workPrepared:resume");
      if (
        sameInput &&
        last?.code.startsWith("reportReturn:") &&
        last.round === state.run?.round &&
        last.completedRounds === state.run.completedRounds
      )
        return this.record("workPrepared:afterReport");
      if (
        sameInput &&
        last?.code === "continueRequested" &&
        last.round + 1 === state.run?.round &&
        last.completedRounds === state.run.completedRounds
      )
        return this.record("workPrepared:automatic");
      this.record("workPrepared:unknown");
    },
    record(code: EventCode, toolTask?: number) {
      if (!state.run) return;
      if (toolTask !== undefined && events.some((e) => e.toolTask === toolTask))
        return;
      const { round, completedRounds } = state.run;
      changed = true;
      events.push({
        at,
        round,
        completedRounds,
        code,
        ...(toolTask !== undefined ? { toolTask } : {}),
      });
    },
    save() {
      // Task/input fences can change without a new history observation.
      if (!changed) return;
      const current = snapshot();
      if (current)
        state.history = {
          schema: 1,
          current,
          ...(previous ? { previous } : {}),
        };
      else delete state.history;
    },
  };
}
function describeEvent({ code, round }: HistoryEvent) {
  switch (code) {
    case "checkpoint":
      return "Checkpoint recorded via tool";
    case "continueRequested":
      return `Round completed; requested round ${round + 1}`;
    case "workPrepared:automatic":
      return "Work prepared automatically";
    case "workPrepared:person":
      return "Work prepared on person start";
    case "workPrepared:resume":
      return "Work prepared after resume";
    case "workPrepared:afterReport":
      return "Work prepared after report";
    case "workPrepared:unknown":
      return "Work prepared (source unknown)";
    case "paused:person":
      return "Paused by person";
    case "paused:restart":
      return "Paused on worker restart";
    case "paused:tool":
      return "Agent paused via tool";
    case "paused:marker":
      return "Agent paused via marker";
    case "stopped:person":
      return "Stopped by person";
    case "resume:resumed":
      return "Person resumed work";
    case "resume:already active":
      return "Person requested resume: already active";
    case "reportReturn:alreadyActive":
      return "Already active report; requested pending work";
    case "reportReturn:status":
      return "Status report; requested pending work";
    case "reportReturn:unknown":
      return "Report; requested pending work";
    case "interrupted:queued input":
      return "Interrupted: queued input displaced continuation";
  }
  const [kind, detail] = code.split(":");
  switch (kind) {
    case "resume":
      return "Person · Resume denied: " + detail;
    case "finished":
      return "Evidence accepted via " + detail;
    case "stopped":
      return "Agent stopped via " + detail;
    case "paused":
    case "budget":
      return "Automatic pause: " + detail;
    case "interrupted":
      return "Interrupted: " + detail;
    case "deferred cut":
      return "Queued command pending; answered cut: " + detail;
    case "queued cut":
      return "Interrupted: queued input and answered cut: " + detail;
    default:
      return `Interrupted: ${kind}: ${detail}`;
  }
}

function formatRun(run: HistoryRun, slot: string) {
  const status = run.pauseReason ? `paused (${run.pauseReason})` : run.status;
  const coverage = run.partial
    ? "partial history · some events unavailable"
    : "complete history";
  const lines = [
    `${slot} · ${status} · round ${run.round} · completed ${run.completedRounds}/${run.maxRounds} · ${coverage}`,
    `Started ${new Date(run.started).toISOString()} · deadline ${new Date(run.deadline).toISOString()}`,
  ];
  if (run.lastResume && !run.events.some((e) => e.code.startsWith("resume:")))
    lines.push(
      `Last recorded person resume: ${run.lastResume.attemptedAt} · ${run.lastResume.outcome}`,
    );
  for (const event of run.events)
    lines.push(
      `${new Date(event.at).toISOString()} · R${event.round} · ${describeEvent(event)} · ${event.completedRounds} completed`,
    );
  return lines.join("\n");
}

/** Format validated history only; never include task IDs, notes or objectives. */
export function formatHistory(state: PersistentState = {}) {
  const history = readHistory(state);
  if (!history)
    return state.run || state.history !== undefined
      ? "Persistent history unavailable."
      : "No recorded history.";
  return (
    formatRun(history.current, "Current") +
    (history.previous
      ? "\n\n" + formatRun(history.previous, "Previous (replaced)")
      : "")
  );
}
