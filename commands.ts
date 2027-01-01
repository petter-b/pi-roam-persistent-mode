export const MAX_PERSISTENT_ROUNDS = 50;
export const MAX_PERSISTENT_MINUTES = 180;

type LifecycleAction = "status" | "pause" | "resume" | "stop";

export type PersistentCommand =
  | { action: "start"; objective: string; maxRounds: number; minutes: number }
  | { action: LifecycleAction }
  | {
      action: "invalid";
      reason: "extraBangs" | "invalidBudget" | "missingObjective";
    };

const LIFECYCLE_ACTIONS: readonly LifecycleAction[] = [
  "status",
  "pause",
  "resume",
  "stop",
];

function parseLifecycleAction(rest: string): LifecycleAction | undefined {
  return LIFECYCLE_ACTIONS.find((action) => action === rest);
}

function isWithinBudgetRange(value: number, max: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= max;
}

function parseBracketBudget(
  rest: string,
): { objective: string; maxRounds: number; minutes: number } | undefined {
  const match = /^\[([^\]\s]+) ([^\]\s]+)\](?:\s+([\s\S]+))?$/.exec(rest);
  if (!match) return undefined;
  const [, roundsToken, minutesToken, rawObjective = ""] = match;
  // Reject non-integer tokens before Number() coerces e.g. "0x10" or "1e2".
  if (
    !roundsToken ||
    !minutesToken ||
    !/^\d+$/.test(roundsToken) ||
    !/^\d+$/.test(minutesToken)
  )
    return undefined;
  const maxRounds = Number(roundsToken);
  const minutes = Number(minutesToken);
  if (
    !isWithinBudgetRange(maxRounds, MAX_PERSISTENT_ROUNDS) ||
    !isWithinBudgetRange(minutes, MAX_PERSISTENT_MINUTES)
  )
    return undefined;
  return { objective: rawObjective, maxRounds, minutes };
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
  const lifecycle = parseLifecycleAction(rest);
  if (lifecycle) return { action: lifecycle };

  const body = rest.replace(/^start(?:\s+|$)/, "");
  const parsed = body.startsWith("[")
    ? parseBracketBudget(body)
    : { objective: body, maxRounds: 5, minutes: 30 };
  if (!parsed) return { action: "invalid", reason: "invalidBudget" };

  const objective = parsed.objective.trim();
  if (!objective) return { action: "invalid", reason: "missingObjective" };
  return {
    action: "start",
    objective,
    maxRounds: parsed.maxRounds,
    minutes: parsed.minutes,
  };
}
