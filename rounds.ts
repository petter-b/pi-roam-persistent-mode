export const MAX_PERSISTENT_ROUNDS = 50;

export type Run = {
  objective: string;
  status: "active" | "paused" | "done" | "stopped";
  round: number;
  maxRounds: number;
  deadline: number;
  note: string;
};

export function start(
  objective: string,
  maxRounds: number,
  minutes: number,
  now: number,
): Run {
  const trimmed = objective.trim();
  if (!trimmed) throw new Error("objective must not be empty");
  if (
    !Number.isInteger(maxRounds) ||
    maxRounds < 1 ||
    maxRounds > MAX_PERSISTENT_ROUNDS
  )
    throw new Error(
      `maxRounds must be an integer from 1 to ${MAX_PERSISTENT_ROUNDS}`,
    );
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180)
    throw new Error("minutes must be an integer from 1 to 180");
  if (!Number.isFinite(now)) throw new Error("now must be a finite number");
  return {
    objective: trimmed,
    status: "active",
    round: 1,
    maxRounds,
    deadline: now + minutes * 60_000,
    note: "",
  };
}

export function advance(run: Run, now: number): Run {
  if (run.status !== "active") return { ...run };
  if (now >= run.deadline || run.round >= run.maxRounds)
    return { ...run, status: "paused", note: "budget exhausted" };
  return { ...run, round: run.round + 1 };
}
