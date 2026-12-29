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

function remainingBudgetMs(deadline: number, now: number) {
  return Math.max(0, deadline - now);
}

/** Serialize a persistent run snapshot for tool output and transcript cards. */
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
    lastResume,
    observedAt: now === undefined ? undefined : new Date(now).toISOString(),
    remainingMs:
      now === undefined ? undefined : remainingBudgetMs(run.deadline, now),
    objective: run.objective,
    round: run.round,
    maxRounds: run.maxRounds,
    started: new Date(run.started).toISOString(),
    deadline: new Date(run.deadline).toISOString(),
    progress: run.progress,
    note: run.note,
    pauseReason: run.pauseReason,
    completedRounds: run.completedRounds,
  };
  return JSON.stringify(snapshot);
}

/** Read a snapshot from this plugin's tool output; leave errors and old formats to Pi. */
export function readStatusCard(output: string) {
  try {
    const value: unknown = JSON.parse(output);
    if (!value || typeof value !== "object") return;
    const {
      status,
      round,
      maxRounds,
      progress,
      note,
      deadline,
      completedRounds,
      observedAt,
      lastResume,
    } = value as Record<string, unknown>;
    const attempt = lastResume as Record<string, unknown> | undefined;
    const resume =
      attempt &&
      typeof attempt.outcome === "string" &&
      typeof attempt.attemptedAt === "string" &&
      Number.isFinite(Date.parse(attempt.attemptedAt))
        ? { outcome: attempt.outcome, attemptedAt: attempt.attemptedAt }
        : undefined;
    if (
      status === "No persistent objective." &&
      resume?.outcome === "no objective"
    )
      return { kind: "empty" as const, status, resume };
    if (
      typeof status !== "string" ||
      !(STATUSES as readonly string[]).includes(status) ||
      typeof round !== "number" ||
      typeof maxRounds !== "number" ||
      !Number.isInteger(round) ||
      !Number.isInteger(maxRounds) ||
      typeof completedRounds !== "number" ||
      !Number.isInteger(completedRounds) ||
      completedRounds < 0 ||
      completedRounds > round ||
      (observedAt !== undefined &&
        (typeof observedAt !== "string" ||
          !Number.isFinite(Date.parse(observedAt)))) ||
      round < 1 ||
      round > maxRounds ||
      maxRounds > MAX_PERSISTENT_ROUNDS ||
      typeof progress !== "string" ||
      typeof note !== "string" ||
      typeof deadline !== "string" ||
      !Number.isFinite(Date.parse(deadline))
    )
      return;
    return {
      kind: "run" as const,
      status,
      completedRounds,
      observedAt,
      resume,
      secondsLeft:
        observedAt === undefined
          ? undefined
          : Math.ceil(
              remainingBudgetMs(Date.parse(deadline), Date.parse(observedAt)) /
                1000,
            ),
      round,
      maxRounds,
      deadline,
      detail: status === "active" ? progress : note,
    };
  } catch {
    return;
  }
}
