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
  for (const e of run.events) {
    if (
      !fields(e, ["at", "round", "completedRounds", "code", "toolTask"]) ||
      !time(e.at) ||
      !counts(e, run.maxRounds) ||
      !member(codes, e.code) ||
      (e.toolTask !== undefined &&
        (e.code !== "checkpoint" ||
          !Number.isSafeInteger(e.toolTask) ||
          e.toolTask < 0))
    )
      return false;
  }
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
    ...(attempt
      ? {
          lastResume: {
            outcome: attempt.outcome,
            attemptedAt: attempt.attemptedAt,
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
    const pause = events.findLast((e) =>
      /^(paused|interrupted|answered cut|queued cut|unanswered|budget):/.test(
        e.code,
      ),
    );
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
      previous = snapshot();
      events = [];
      partial = false;
    },
    lastCode() {
      return events.at(-1)?.code;
    },
    record(code: EventCode, toolTask?: number) {
      if (!state.run) return;
      if (toolTask !== undefined && events.some((e) => e.toolTask === toolTask))
        return;
      const { round, completedRounds } = state.run;
      events.push({
        at,
        round,
        completedRounds,
        code,
        ...(toolTask !== undefined ? { toolTask } : {}),
      });
    },
    save() {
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
