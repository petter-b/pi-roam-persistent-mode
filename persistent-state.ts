import { parsePersistentCommand } from "./commands.ts";
import { advance, start, type Run } from "./rounds.ts";

/** A single conversation's checkpoint. IDs come from Durable, never model arguments. */
export type PauseReason =
  | "user"
  | "interrupted"
  | "restart"
  | "blocked"
  | "budget"
  | "failure"
  | "repetition";
export type PersistentState = {
  input?: number;
  boot?: string;
  task?: number;
  settled?: number;
  notice?: string;
  run?: Run & {
    started: number;
    completedRounds: number;
    roundStarted?: boolean;
    pauseReason?: PauseReason;
    progress: string;
    previous: string;
    repetitions: number;
    failures: number;
    failed: boolean;
  };
};

/** Only pass text extracted from a direct person's own input, not chat or mention data. */
export function applyInput(
  s: PersistentState,
  input: number,
  boot: string,
  text: string | undefined,
  now: number,
) {
  if (s.boot !== boot) {
    pausePersistentRun(s, "restart", "Worker restarted. Resume explicitly.");
    s.boot = boot;
  }
  if (s.input !== undefined && input <= s.input) return;
  s.input = input;
  delete s.notice;
  const command = text === undefined ? undefined : parsePersistentCommand(text);
  const run = s.run;
  if (command?.action === "start") {
    s.run = {
      ...start(command.objective, command.maxRounds, command.minutes, now),
      started: now,
      completedRounds: 0,
      progress: "",
      previous: "",
      repetitions: 0,
      failures: 0,
      failed: false,
    };
    return;
  }
  if (
    command?.action === "stop" &&
    run &&
    (run.status === "active" || run.status === "paused")
  ) {
    delete run.pauseReason;
    run.status = "stopped";
    run.note = "Stopped by user.";
  } else if (command?.action === "resume" && run?.status === "paused") {
    if (
      now >= run.deadline ||
      !Number.isInteger(run.completedRounds) ||
      run.completedRounds >= run.maxRounds
    )
      s.notice = "Budget exhausted. Start a new objective.";
    else {
      run.status = "active";
      run.round = run.completedRounds + 1;
      run.roundStarted = false;
      delete run.pauseReason;
      run.note = "";
      run.previous = "";
      run.failures = run.repetitions = 0;
      run.failed = false;
    }
  } else if (command?.action !== "status" && command?.action !== "resume") {
    pausePersistentRun(
      s,
      command?.action === "pause" ? "user" : "interrupted",
      command?.action === "pause"
        ? "Paused by user."
        : "Interrupted by new input.",
    );
  }
  if (command?.action === "invalid")
    s.notice =
      "Usage: !persist [rounds minutes] objective, or status, pause, resume, stop.";
  else if (
    command &&
    !s.notice &&
    (run?.status !== "active" || command.action === "status")
  )
    s.notice = "Report persistent mode status only.";
}

/** Interruptions do not consume a pending round. A model pause ends its round. */
export function pausePersistentRun(
  s: PersistentState,
  reason: PauseReason,
  note: string,
) {
  const run = s.run;
  if (run?.status !== "active") return;
  run.status = "paused";
  run.pauseReason = reason;
  run.note = note;
}

/** A post-tool generation belongs to the same round even if its task ID changes. */
export function beginPersistentRequest(
  s: PersistentState,
  task: number,
  now: number,
) {
  const run = s.run;
  if (run?.status !== "active") return;
  s.task = task;
  if (run.roundStarted) return;
  if (now >= run.deadline) {
    pausePersistentRun(s, "budget", "budget exhausted");
    s.notice = "Report that the budget expired.";
  } else if (!s.notice) run.roundStarted = true;
}

export function recordPersistentToolFailure(s: PersistentState, task: number) {
  if (!s.notice && s.run?.status === "active" && s.task === task)
    s.run.failed = true;
}

/** Agent actions can narrow authority, never start or resume. */
export function applyAction(
  s: PersistentState,
  action: "progress" | "finish" | "pause" | "stop",
  note: string,
) {
  const run = s.run;
  const value = note.trim().slice(0, 4000);
  if (run?.status !== "active" || !value) return;
  if (action === "progress") run.progress = value;
  else {
    run.completedRounds = run.round;
    if (action === "pause") return pausePersistentRun(s, "blocked", value);
    run.status = action === "finish" ? "done" : "stopped";
    run.note = value;
  }
}

/** Settle once per generation, including a retry after the hook's commit. */
export function settleRound(
  s: PersistentState,
  task: number,
  text: string,
  now: number,
) {
  const run = s.run;
  if (!run || run.status !== "active" || s.settled === task) return;
  s.settled = task;
  // Only a status request can carry a notice while still active.
  if (s.notice) {
    delete s.notice;
    if (now >= run.deadline)
      pausePersistentRun(s, "budget", "budget exhausted");
    return;
  }
  const terminal = /^(DONE|STOP|PAUSE):[ \t]*(.*)$/m.exec(text);
  if (terminal) {
    const note = terminal[2].trim();
    applyAction(
      s,
      terminal[1] === "DONE" && note
        ? "finish"
        : terminal[1] === "STOP"
          ? "stop"
          : "pause",
      note || "Missing evidence or reason.",
    );
    return;
  }
  run.completedRounds = run.round;
  const summary = text.trim().replace(/\s+/g, " ").slice(0, 2000);
  run.failures =
    run.failed || !summary || /^(FAILED|ERROR):/i.test(summary)
      ? run.failures + 1
      : 0;
  run.failed = false;
  run.repetitions = summary === run.previous ? run.repetitions + 1 : 1;
  run.previous = summary;
  if (run.failures >= 3 || run.repetitions >= 3) {
    pausePersistentRun(
      s,
      run.failures >= 3 ? "failure" : "repetition",
      run.failures >= 3
        ? "Three failed rounds."
        : "Repeated answer without progress.",
    );
    return;
  }
  const next = advance(run, now);
  if (next.status === "paused")
    return pausePersistentRun(s, "budget", next.note);
  Object.assign(run, next);
  run.roundStarted = false;
}
