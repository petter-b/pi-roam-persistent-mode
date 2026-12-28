import { MAX_PERSISTENT_ROUNDS } from "./rounds.ts";

/** Read a snapshot from this plugin's tool output; leave errors and old formats to Pi. */
export function readStatusCard(output: string) {
  try {
    const value: unknown = JSON.parse(output);
    if (!value || typeof value !== "object") return;
    const { status, round, maxRounds, progress, note, deadline } =
      value as Record<string, unknown>;
    if (
      typeof status !== "string" ||
      !["active", "paused", "done", "stopped"].includes(status) ||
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
