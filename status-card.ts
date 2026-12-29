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

export type StatusSnapshot = Omit<SnapshotRun, "started" | "deadline"> & {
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

/** Serialize a persistent run snapshot for tool output and transcript cards. */
export function formatStatusSnapshot(run: SnapshotRun | undefined): string {
  if (!run) return "No persistent objective.";
  const snapshot: StatusSnapshot = {
    status: run.status,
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
    const { status, round, maxRounds, progress, note, deadline } =
      value as Record<string, unknown>;
    if (
      typeof status !== "string" ||
      !(STATUSES as readonly string[]).includes(status) ||
      typeof round !== "number" ||
      typeof maxRounds !== "number" ||
      !Number.isInteger(round) ||
      !Number.isInteger(maxRounds) ||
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
      status,
      round,
      maxRounds,
      deadline,
      detail: status === "active" ? progress : note,
    };
  } catch {
    return;
  }
}
