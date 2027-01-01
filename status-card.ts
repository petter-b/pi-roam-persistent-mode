import { MAX_PERSISTENT_ROUNDS } from "./commands.ts";

const STATUSES = ["active", "paused", "done", "stopped"] as const;
export type RunStatus = (typeof STATUSES)[number];

export type PauseReason =
  | "user"
  | "interrupted"
  | "restart"
  | "blocked"
  | "budget"
  | "failure"
  | "repetition";

/** Last resume decision for this objective, independent of the pause reason. */
export type ResumeAttempt = {
  attemptedAt: string;
  outcome:
    | "resumed"
    | "already active"
    | "no objective"
    | "done"
    | "stopped"
    | "deadline expired"
    | "round limit reached"
    | "invalid round count";
};

export type StatusSnapshot = Omit<SnapshotRun, "started" | "deadline"> & {
  observedAt?: string;
  remainingMs?: number;
  lastResume?: ResumeAttempt;
  started: string;
  deadline: string;
};

export type SnapshotRun = {
  status: RunStatus;
  objective: string;
  round: number;
  maxRounds: number;
  started: number;
  deadline: number;
  progress: string;
  note: string;
  pauseReason?: PauseReason;
  completedRounds: number;
};

type ResumeCard = {
  outcome: string;
  attemptedAt: string;
};

function remainingBudgetMs(deadline: number, now: number) {
  return Math.max(0, deadline - now);
}

export function formatStatusSnapshot(
  run: SnapshotRun | undefined,
  now?: number,
  lastResume?: ResumeAttempt,
): string {
  if (!run)
    return lastResume
      ? JSON.stringify({ status: "No persistent objective.", lastResume })
      : "No persistent objective.";
  const snapshot: StatusSnapshot = {
    status: run.status,
    ...(lastResume !== undefined && { lastResume }),
    ...(now !== undefined && {
      observedAt: new Date(now).toISOString(),
      remainingMs: remainingBudgetMs(run.deadline, now),
    }),
    objective: run.objective,
    round: run.round,
    maxRounds: run.maxRounds,
    started: new Date(run.started).toISOString(),
    deadline: new Date(run.deadline).toISOString(),
    progress: run.progress,
    note: run.note,
    ...(run.pauseReason !== undefined && { pauseReason: run.pauseReason }),
    completedRounds: run.completedRounds,
  };
  return JSON.stringify(snapshot);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseJsonRecord(output: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(output);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function isRunStatus(value: unknown): value is RunStatus {
  return STATUSES.some((status) => status === value);
}

function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function isWholeNumberInRange(
  value: unknown,
  min: number,
  max: number,
): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

function readResumeCard(value: unknown): ResumeCard | undefined {
  if (!isRecord(value)) return undefined;
  const outcome = value["outcome"];
  const attemptedAt = value["attemptedAt"];
  if (typeof outcome !== "string" || typeof attemptedAt !== "string")
    return undefined;
  return parseTimestampMs(attemptedAt) === undefined
    ? undefined
    : { outcome, attemptedAt };
}

function readRoundCounts(record: Record<string, unknown>) {
  const maxRounds = record["maxRounds"];
  if (!isWholeNumberInRange(maxRounds, 1, MAX_PERSISTENT_ROUNDS))
    return undefined;
  const round = record["round"];
  if (!isWholeNumberInRange(round, 1, maxRounds)) return undefined;
  const completedRounds = record["completedRounds"];
  if (!isWholeNumberInRange(completedRounds, 0, round)) return undefined;
  return { round, maxRounds, completedRounds };
}

function readObservationWindow(record: Record<string, unknown>) {
  const deadline = record["deadline"];
  const deadlineMs = parseTimestampMs(deadline);
  if (typeof deadline !== "string" || deadlineMs === undefined)
    return undefined;
  const observedAt = record["observedAt"];
  if (observedAt === undefined)
    return { deadline, observedAt: undefined, secondsLeft: undefined };
  const observedMs = parseTimestampMs(observedAt);
  if (typeof observedAt !== "string" || observedMs === undefined)
    return undefined;
  return {
    deadline,
    observedAt,
    secondsLeft: Math.ceil(remainingBudgetMs(deadlineMs, observedMs) / 1000),
  };
}

function readRunStatusCard(
  record: Record<string, unknown>,
  resume: ResumeCard | undefined,
) {
  const status = record["status"];
  const counts = readRoundCounts(record);
  const timing = readObservationWindow(record);
  const progress = record["progress"];
  const note = record["note"];
  if (
    !isRunStatus(status) ||
    !counts ||
    !timing ||
    typeof progress !== "string" ||
    typeof note !== "string"
  )
    return undefined;
  return {
    kind: "run" as const,
    status,
    completedRounds: counts.completedRounds,
    observedAt: timing.observedAt,
    resume,
    secondsLeft: timing.secondsLeft,
    round: counts.round,
    maxRounds: counts.maxRounds,
    deadline: timing.deadline,
    detail: status === "active" ? progress : note,
  };
}

/** Read a snapshot from this plugin's tool output; leave errors and old formats to Pi. */
export function readStatusCard(output: string) {
  const record = parseJsonRecord(output);
  if (!record) return undefined;
  const status = record["status"];
  const resume = readResumeCard(record["lastResume"]);
  if (
    status === "No persistent objective." &&
    resume?.outcome === "no objective"
  )
    return { kind: "empty" as const, status, resume };
  return readRunStatusCard(record, resume);
}
