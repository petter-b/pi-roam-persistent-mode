import type { PersistentState, PersistentRun } from "./persistent-state.ts";
import { MAX_PERSISTENT_ROUNDS } from "./commands.ts";
import type { PauseReason, ResumeAttempt, RunStatus } from "./status-card.ts";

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
const runStatuses = ["active", "done", "paused", "stopped"] as const;
const pauseReasons = [
  "user",
  "blocked",
  "budget",
  "restart",
  "failure",
  "repetition",
  "interrupted",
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

const runAllowedKeys = [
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
] as const;
const eventAllowedKeys = [
  "at",
  "round",
  "completedRounds",
  "code",
  "toolTask",
] as const;

export type EventCode = (typeof codes)[number];
export type HistoryEvent = {
  at: number;
  round: number;
  completedRounds: number;
  code: EventCode;
  toolTask?: number;
};
export type HistoryRun = Pick<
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
  const items: readonly string[] = list;
  return typeof value === "string" && items.includes(value);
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

function isRecordWithKeys(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}

function isValidTime(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    Math.abs(value) <= 8_640_000_000_000_000
  );
}

function hasValidCounts(
  round: unknown,
  completedRounds: unknown,
  max: number,
  maxCompleted = max,
): round is number {
  return (
    typeof round === "number" &&
    typeof completedRounds === "number" &&
    Number.isInteger(round) &&
    round >= 1 &&
    round <= max &&
    Number.isInteger(completedRounds) &&
    completedRounds >= 0 &&
    completedRounds <= Math.min(round, maxCompleted)
  );
}

function bytes(run: HistoryRun): number {
  return new TextEncoder().encode(JSON.stringify(run)).length;
}

const directPauseReasons: Partial<Record<EventCode, PauseReason>> = {
  "paused:person": "user",
  "paused:tool": "blocked",
  "paused:marker": "blocked",
  "paused:restart": "restart",
  "paused:failure": "failure",
  "paused:repetition": "repetition",
};

function pauseObservation({ code }: HistoryEvent): PauseReason | undefined {
  const direct = directPauseReasons[code];
  if (direct) return direct;
  if (code.startsWith("budget:")) return "budget";
  if (/^(interrupted|answered cut|queued cut|unanswered):/.test(code))
    return "interrupted";
  return undefined;
}

function hasValidStatusAndPause(
  status: unknown,
  pauseReason: unknown,
): status is RunStatus {
  if (!member(runStatuses, status)) return false;
  return status === "paused"
    ? member(pauseReasons, pauseReason)
    : pauseReason === undefined;
}

function isValidResumeAttempt(value: unknown): value is ResumeAttempt {
  if (!isRecordWithKeys(value, ["attemptedAt", "outcome"])) return false;
  const attemptedAt = value["attemptedAt"];
  if (!member(outcomes, value["outcome"]) || typeof attemptedAt !== "string")
    return false;
  const at = Date.parse(attemptedAt);
  return isValidTime(at) && new Date(at).toISOString() === attemptedAt;
}

function isValidOptionalToolTask(code: EventCode, toolTask: unknown): boolean {
  if (toolTask === undefined) return true;
  return (
    code === "checkpoint" &&
    typeof toolTask === "number" &&
    Number.isSafeInteger(toolTask) &&
    toolTask >= 0
  );
}

function isValidHistoryEvent(
  value: unknown,
  maxRound: number,
  maxCompleted: number,
): value is HistoryEvent {
  if (!isRecordWithKeys(value, eventAllowedKeys)) return false;
  const round = value["round"];
  const completedRounds = value["completedRounds"];
  const code = value["code"];
  if (
    !isValidTime(value["at"]) ||
    !hasValidCounts(round, completedRounds, maxRound, maxCompleted) ||
    !member(codes, code)
  )
    return false;
  if (
    code === "continueRequested" &&
    (completedRounds !== round || round >= maxRound)
  )
    return false;
  return isValidOptionalToolTask(code, value["toolTask"]);
}

function isValidEventTransition(
  previous: HistoryEvent | undefined,
  current: HistoryEvent,
  partial: boolean,
): boolean {
  if (
    previous &&
    (current.round < previous.round ||
      current.completedRounds < previous.completedRounds)
  )
    return false;
  if (!partial && current.code === "workPrepared:automatic") {
    return (
      previous?.code === "continueRequested" &&
      previous.round + 1 === current.round &&
      previous.completedRounds === current.completedRounds
    );
  }
  return true;
}

function areValidRunEvents(
  rawEvents: unknown[],
  maxRound: number,
  maxCompleted: number,
  partial: boolean,
): rawEvents is HistoryEvent[] {
  let previous: HistoryEvent | undefined;
  for (const raw of rawEvents) {
    if (!isValidHistoryEvent(raw, maxRound, maxCompleted)) return false;
    if (!isValidEventTransition(previous, raw, partial)) return false;
    previous = raw;
  }
  return true;
}

function hasValidRunWindow(
  started: unknown,
  deadline: unknown,
  maxRounds: unknown,
): maxRounds is number {
  return (
    isValidTime(started) &&
    isValidTime(deadline) &&
    deadline >= started &&
    typeof maxRounds === "number" &&
    Number.isInteger(maxRounds) &&
    maxRounds <= MAX_PERSISTENT_ROUNDS
  );
}

function isHistoryRunShape(value: unknown): value is HistoryRun {
  if (!isRecordWithKeys(value, runAllowedKeys)) return false;
  const maxRounds = value["maxRounds"];
  const round = value["round"];
  const completedRounds = value["completedRounds"];
  const partial = value["partial"];
  const events = value["events"];
  return (
    hasValidRunWindow(value["started"], value["deadline"], maxRounds) &&
    hasValidCounts(round, completedRounds, maxRounds) &&
    typeof completedRounds === "number" &&
    hasValidStatusAndPause(value["status"], value["pauseReason"]) &&
    typeof value["roundStarted"] === "boolean" &&
    typeof partial === "boolean" &&
    Array.isArray(events) &&
    events.length <= 24 &&
    areValidRunEvents(events, round, completedRounds, partial)
  );
}

function hasValidActiveHistoryTail(events: readonly HistoryEvent[]): boolean {
  const latest = events.findLast(
    (e) => e.code === "resume:resumed" || pauseObservation(e) !== undefined,
  );
  return !latest || pauseObservation(latest) === undefined;
}

function hasValidPausedHistoryTail(run: HistoryRun): boolean {
  // Denied attempts leave the original pause in force.
  const pause = run.events.findLast(
    (e) => !e.code.startsWith("resume:") || e.code === "resume:resumed",
  );
  return (
    pause !== undefined &&
    pauseObservation(pause) === run.pauseReason &&
    pause.round === run.round &&
    pause.completedRounds === run.completedRounds
  );
}

function hasConsistentCompleteBoundaries(run: HistoryRun): boolean {
  // A continuation receipt precedes the round increment in the same commit.
  const first = run.events[0];
  const last = run.events.at(-1);
  if (first?.code !== "workPrepared:person" || !last) return false;
  const expectedRound =
    last.round + (last.code === "continueRequested" ? 1 : 0);
  return (
    last.completedRounds === run.completedRounds && expectedRound === run.round
  );
}

function hasConsistentCompleteCoverage(run: HistoryRun): boolean {
  if (run.partial) return true;
  if (run.status === "active" && !hasValidActiveHistoryTail(run.events))
    return false;
  if (run.status === "paused" && !hasValidPausedHistoryTail(run)) return false;
  return hasConsistentCompleteBoundaries(run);
}

function hasConsistentTerminalEvents(run: HistoryRun): boolean {
  const terminalIndex = run.events.findIndex((e) =>
    /^(finished|stopped):/.test(e.code),
  );
  const terminal = terminalIndex >= 0 ? run.events[terminalIndex] : undefined;
  if (!terminal) {
    return run.partial || (run.status !== "done" && run.status !== "stopped");
  }
  const status = terminal.code.startsWith("finished:") ? "done" : "stopped";
  if (run.status !== status) return false;
  // Only a denied resume can produce another receipt for a terminal run.
  return run.events
    .slice(terminalIndex + 1)
    .every((e) => e.code === `resume:${status}`);
}

function hasConsistentResumeAttempt(
  run: HistoryRun,
  rawAttempt: unknown,
): boolean {
  const receipt = run.events.findLast((e) => e.code.startsWith("resume:"));
  if (rawAttempt === undefined) return receipt === undefined;
  if (!isValidResumeAttempt(rawAttempt)) return false;
  const at = Date.parse(rawAttempt.attemptedAt);
  if (!receipt) return run.partial;
  return receipt.at === at && receipt.code === `resume:${rawAttempt.outcome}`;
}

function validRun(value: unknown): value is HistoryRun {
  if (!isHistoryRunShape(value)) return false;
  const rawAttempt: unknown = value.lastResume;
  return (
    hasConsistentCompleteCoverage(value) &&
    hasConsistentTerminalEvents(value) &&
    hasConsistentResumeAttempt(value, rawAttempt) &&
    bytes(value) <= 6144
  );
}

function header(run: PersistentRun, attempt: ResumeAttempt | undefined) {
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
    roundStarted: Boolean(run.roundStarted),
    ...(pauseReason !== undefined ? { pauseReason } : {}),
    ...(attempt !== undefined
      ? {
          lastResume: {
            outcome: attempt.outcome,
            attemptedAt: attempt.attemptedAt,
          },
        }
      : {}),
  };
}

function isValidAuthoritativeResume(
  attempt: unknown,
): attempt is ResumeAttempt | undefined {
  return attempt === undefined || isValidResumeAttempt(attempt);
}

function resumeMatches(
  recorded: ResumeAttempt | undefined,
  authoritative: unknown,
): boolean {
  if (!isValidAuthoritativeResume(authoritative)) return false;
  if (recorded === undefined || authoritative === undefined)
    return recorded === authoritative;
  return (
    recorded.outcome === authoritative.outcome &&
    recorded.attemptedAt === authoritative.attemptedAt
  );
}

function matchesRunHeader(current: HistoryRun, run: PersistentRun): boolean {
  return (
    current.status === run.status &&
    current.started === run.started &&
    current.deadline === run.deadline &&
    current.round === run.round &&
    current.completedRounds === run.completedRounds &&
    current.maxRounds === run.maxRounds &&
    current.roundStarted === Boolean(run.roundStarted) &&
    current.pauseReason === run.pauseReason
  );
}

function isValidHistoryEnvelope(raw: unknown): raw is RunHistory {
  if (!isRecordWithKeys(raw, ["schema", "current", "previous"])) return false;
  return (
    raw["schema"] === 1 &&
    validRun(raw["current"]) &&
    (raw["previous"] === undefined || validRun(raw["previous"]))
  );
}

/** Validate history against the current checkpoint before any lifecycle mutation. */
export function readHistory(state: PersistentState): RunHistory | undefined {
  const rawHistory: unknown = state.history;
  const rawResume: unknown = state.lastResume;
  const { run } = state;
  if (!run || !isValidHistoryEnvelope(rawHistory)) return undefined;
  if (!resumeMatches(rawHistory.current.lastResume, rawResume))
    return undefined;
  if (!matchesRunHeader(rawHistory.current, run)) return undefined;
  return rawHistory;
}

function trimHistory(run: HistoryRun) {
  const events = run.events;
  while (events.length > 24 || bytes(run) > 6144) {
    run.partial = true;
    const pause = events.findLast((e) => pauseObservation(e) !== undefined);
    const resume = events.findLast((e) => e.code.startsWith("resume:"));
    const index = events.findIndex(
      (e) =>
        e !== pause && e !== resume && !/^(finished|stopped):/.test(e.code),
    );
    if (index < 0) break;
    events.splice(index, 1);
  }
}

function matchesReportReturn(
  last: HistoryEvent | undefined,
  run: PersistentRun | undefined,
): boolean {
  return (
    last !== undefined &&
    run !== undefined &&
    last.code.startsWith("reportReturn:") &&
    last.round === run.round &&
    last.completedRounds === run.completedRounds
  );
}

function matchesAutomaticContinuation(
  last: HistoryEvent | undefined,
  run: PersistentRun | undefined,
): boolean {
  return (
    last?.code === "continueRequested" &&
    run !== undefined &&
    last.round + 1 === run.round &&
    last.completedRounds === run.completedRounds
  );
}

function classifyPreparedWork(
  fresh: boolean,
  sameInput: boolean,
  last: HistoryEvent | undefined,
  run: PersistentRun | undefined,
): EventCode {
  if (fresh) return "workPrepared:person";
  if (last?.code === "resume:resumed" && !sameInput)
    return "workPrepared:resume";
  if (sameInput && matchesReportReturn(last, run))
    return "workPrepared:afterReport";
  if (sameInput && matchesAutomaticContinuation(last, run))
    return "workPrepared:automatic";
  return "workPrepared:unknown";
}

/** Observe one transaction. Rotate immediately before replacing the run; save after its final counter update. */
export function observeHistory(state: PersistentState, at: number) {
  let changed = false;
  const prior = readHistory(state);
  let previous = prior?.previous;
  let events: HistoryEvent[] = prior ? [...prior.current.events] : [];
  let partial = prior?.current.partial ?? true;
  function snapshot(): HistoryRun | undefined {
    const rawResume: unknown = state.lastResume;
    if (!state.run || !isValidAuthoritativeResume(rawResume)) return undefined;
    const run: HistoryRun = {
      ...header(state.run, rawResume),
      partial,
      events,
    };
    trimHistory(run);
    return validRun(run) ? run : undefined;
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
      this.record(
        classifyPreparedWork(fresh, sameInput, events.at(-1), state.run),
      );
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

const exactEventDescriptions: Partial<Record<EventCode, string>> = {
  checkpoint: "Checkpoint recorded via tool",
  "workPrepared:automatic": "Work prepared automatically",
  "workPrepared:person": "Work prepared on person start",
  "workPrepared:resume": "Work prepared after resume",
  "workPrepared:afterReport": "Work prepared after report",
  "workPrepared:unknown": "Work prepared (source unknown)",
  "paused:person": "Paused by person",
  "paused:restart": "Paused on worker restart",
  "paused:tool": "Agent paused via tool",
  "paused:marker": "Agent paused via marker",
  "stopped:person": "Stopped by person",
  "resume:resumed": "Person resumed work",
  "resume:already active": "Person requested resume: already active",
  "reportReturn:alreadyActive": "Already active report; requested pending work",
  "reportReturn:status": "Status report; requested pending work",
  "reportReturn:unknown": "Report; requested pending work",
  "interrupted:queued input":
    "Interrupted: queued input displaced continuation",
};

const prefixedEventLabels: Record<string, string> = {
  resume: "Person · Resume denied: ",
  finished: "Evidence accepted via ",
  stopped: "Agent stopped via ",
  paused: "Automatic pause: ",
  budget: "Automatic pause: ",
  interrupted: "Interrupted: ",
  "deferred cut": "Queued command pending; answered cut: ",
  "queued cut": "Interrupted: queued input and answered cut: ",
};

function describeEvent({ code, round }: HistoryEvent): string {
  if (code === "continueRequested")
    return `Round completed; requested round ${String(round + 1)}`;
  const exact = exactEventDescriptions[code];
  if (exact) return exact;
  const sep = code.indexOf(":");
  const kind = code.slice(0, sep);
  const detail = code.slice(sep + 1);
  const prefix = prefixedEventLabels[kind];
  return prefix ? `${prefix}${detail}` : `Interrupted: ${kind}: ${detail}`;
}

function formatRun(run: HistoryRun, slot: string): string {
  const status = run.pauseReason ? `paused (${run.pauseReason})` : run.status;
  const coverage = run.partial
    ? "partial history · some events unavailable"
    : "complete history";
  const lines = [
    `${slot} · ${status} · round ${String(run.round)} · completed ${String(run.completedRounds)}/${String(run.maxRounds)} · ${coverage}`,
    `Started ${new Date(run.started).toISOString()} · deadline ${new Date(run.deadline).toISOString()}`,
  ];
  if (run.lastResume && !run.events.some((e) => e.code.startsWith("resume:")))
    lines.push(
      `Last recorded person resume: ${run.lastResume.attemptedAt} · ${run.lastResume.outcome}`,
    );
  for (const event of run.events)
    lines.push(
      `${new Date(event.at).toISOString()} · R${String(event.round)} · ${describeEvent(event)} · ${String(event.completedRounds)} completed`,
    );
  return lines.join("\n");
}

/** Format validated history only; never include task IDs, notes or objectives. */
export function formatHistory(state: PersistentState = {}): string {
  const history = readHistory(state);
  if (!history)
    return state.run || state.history !== undefined
      ? "Persistent history unavailable."
      : "No recorded history.";
  return (
    formatRun(history.current, "Current") +
    (history.previous
      ? `\n\n${formatRun(history.previous, "Previous (replaced)")}`
      : "")
  );
}
