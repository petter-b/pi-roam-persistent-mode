export const MAX_PERSISTENT_ROUNDS = 50;
export const MAX_PERSISTENT_MINUTES = 180;

export type PersistentCommand =
  | { action: "start"; objective: string; maxRounds: number; minutes: number }
  | { action: "status" | "pause" | "resume" | "stop" }
  | {
      action: "invalid";
      reason: "extraBangs" | "invalidBudget" | "missingObjective";
    };

const LIFECYCLE = new Set(["status", "pause", "resume", "stop"]);

function parseBudgetAndObjective(
  rest: string,
): { objective: string; maxRounds: number; minutes: number } | undefined {
  if (rest.startsWith("[")) {
    const match = /^\[([^\]\s]+) ([^\]\s]+)\](?:\s+([\s\S]+))?$/.exec(rest);
    if (!match) return undefined;
    // Reject non-integer tokens before Number() coerces e.g. "0x10" or "1e2".
    if (!/^\d+$/.test(match[1]) || !/^\d+$/.test(match[2])) return undefined;
    return {
      objective: match[3] ?? "",
      maxRounds: Number(match[1]),
      minutes: Number(match[2]),
    };
  }
  return { objective: rest, maxRounds: 5, minutes: 30 };
}

/** Recognize explicit lifecycle commands or a legacy objective, never a partial budget. */
export function parsePersistentCommand(
  text: string,
): PersistentCommand | undefined {
  const trimmed = text.trim();
  if (/^!{2,}persist(?:\s|$)/.test(trimmed))
    return { action: "invalid", reason: "extraBangs" };
  if (!/^!persist(?:\s|$)/.test(trimmed)) return undefined;

  const rest = trimmed.slice("!persist".length).trim();
  if (LIFECYCLE.has(rest))
    return { action: rest as "status" | "pause" | "resume" | "stop" };

  const body = rest.replace(/^start(?:\s+|$)/, "");

  const parsed = parseBudgetAndObjective(body);

  if (
    !parsed ||
    !Number.isInteger(parsed.maxRounds) ||
    parsed.maxRounds < 1 ||
    parsed.maxRounds > MAX_PERSISTENT_ROUNDS ||
    !Number.isInteger(parsed.minutes) ||
    parsed.minutes < 1 ||
    parsed.minutes > MAX_PERSISTENT_MINUTES
  )
    return { action: "invalid", reason: "invalidBudget" };
  const objective = parsed.objective.trim();
  if (!objective) return { action: "invalid", reason: "missingObjective" };
  return {
    action: "start",
    objective,
    maxRounds: parsed.maxRounds,
    minutes: parsed.minutes,
  };
}
