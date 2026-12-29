import { parsePersistentCommand } from "./commands.ts";
import type { PersistentAction } from "./plugin.ts";
import {
  formatStatusSnapshot,
  type SnapshotRun,
  type PauseReason,
} from "./status-card.ts";
export const MAX_PERSISTENT_NOTE_LENGTH = 4000;
export type PersistentRun = SnapshotRun & {
  roundStarted?: boolean;
  previous: string;
  repetitions: number;
  failures: number;
  failed: boolean;
};
/** A single conversation's checkpoint. IDs come from Durable, never model arguments. */
export type PersistentState = {
  input?: number;
  boot?: string;
  task?: number;
  settled?: number;
  notice?: string;
  run?: PersistentRun;
};

function isBudgetExhausted(run: PersistentRun, now: number) {
  return (
    now >= run.deadline ||
    !Number.isInteger(run.completedRounds) ||
    run.completedRounds >= run.maxRounds
  );
}

function formatPrompt(s: PersistentState): string | undefined {
  if (s.notice)
    return `${s.notice} Do not work on the objective. ${formatStatusSnapshot(s.run)}`;
  if (s.run?.status !== "active") return;
  return `Persistent mode: ${formatStatusSnapshot(s.run)}\nMake concrete progress. Use persistent_progress for checkpoints, persistent_finish with evidence when verified, persistent_pause if blocked, or persistent_stop if unsafe. A normal final answer automatically starts another round while budget remains. End with DONE: evidence, PAUSE: reason or STOP: reason if tools are unavailable.`;
}

/** Interruptions do not consume a pending round. A model pause ends its round. */
function pauseRun(s: PersistentState, reason: PauseReason, note: string) {
  const run = s.run;
  if (run?.status !== "active") return;
  run.status = "paused";
  run.pauseReason = reason;
  run.note = note;
}

/** Only pass text extracted from a direct person's own input, not chat or mention data. */
function applyInput(
  s: PersistentState,
  input: number,
  boot: string,
  text: string | undefined,
  now: number,
) {
  if (s.boot !== boot) {
    pauseRun(s, "restart", "Worker restarted. Resume explicitly.");
    s.boot = boot;
  }
  if (s.input !== undefined && input <= s.input) return;
  s.input = input;
  delete s.notice;
  const command = text === undefined ? undefined : parsePersistentCommand(text);
  const run = s.run;
  if (command?.action === "start") {
    if (!Number.isFinite(now)) throw new Error("now must be a finite number");
    s.run = {
      objective: command.objective,
      status: "active",
      round: 1,
      maxRounds: command.maxRounds,
      deadline: now + command.minutes * 60_000,
      note: "",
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
    if (isBudgetExhausted(run, now))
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
    pauseRun(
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

/** A post-tool generation belongs to the same round even if its task ID changes. */
function beginRequest(s: PersistentState, task: number, now: number) {
  const run = s.run;
  if (run?.status !== "active") return;
  s.task = task;
  if (run.roundStarted) return;
  if (now >= run.deadline) {
    pauseRun(s, "budget", "budget exhausted");
    s.notice = "Report that the budget expired.";
  } else if (!s.notice) run.roundStarted = true;
}

/** Agent actions can narrow authority, never start or resume. */
function applyAction(
  s: PersistentState,
  action: PersistentAction,
  note: string,
) {
  const run = s.run;
  const value = note.trim().slice(0, MAX_PERSISTENT_NOTE_LENGTH);
  if (run?.status !== "active" || !value) return;
  if (action === "progress") run.progress = value;
  else {
    run.completedRounds = run.round;
    if (action === "pause") return pauseRun(s, "blocked", value);
    run.status = action === "finish" ? "done" : "stopped";
    run.note = value;
  }
}

/** Prepare a generation request, fencing restarts and returning any injected prompt. */
export function prepareRequest(
  s: PersistentState,
  req: {
    input: number;
    boot: string;
    task: number;
    text: string | undefined;
    now: number;
  },
): string | undefined {
  const previous = s.input;
  const restarted = s.boot !== req.boot && s.run?.status === "active";
  if (previous !== req.input || s.boot !== req.boot)
    applyInput(s, req.input, req.boot, req.text, req.now);
  if (restarted && previous === req.input)
    s.notice = "Worker restarted. Report the pause; do not resume.";
  beginRequest(s, req.task, req.now);
  return formatPrompt(s);
}

/** Execute a fenced persistent tool action and return the tool output text. */
export function executeAction(
  s: PersistentState,
  req: {
    boot: string;
    input: number | undefined;
    action: PersistentAction;
    note: string;
  },
): string {
  if (
    s.notice ||
    s.boot !== req.boot ||
    s.run?.status !== "active" ||
    s.input !== req.input
  )
    return "No active persistent run for this input.";
  applyAction(s, req.action, req.note);
  return formatStatusSnapshot(s.run);
}

export function recordToolFailure(s: PersistentState, task: number) {
  if (!s.notice && s.run?.status === "active" && s.task === task)
    s.run.failed = true;
}

function continuationPrompt(run: PersistentRun) {
  return `<persistent_round>\nRound ${run.round}/${run.maxRounds}. Continue the objective.\n</persistent_round>`;
}

/** Settle a fenced generation once and return the next round prompt if continuing. */
export function settleTurn(
  s: PersistentState,
  req: {
    boot: string;
    input: number | undefined;
    task: number;
    stopReason: string;
    text: string;
    now: number;
  },
): string | undefined {
  const run = s.run;
  if (
    s.boot !== req.boot ||
    s.task !== req.task ||
    run?.status !== "active" ||
    s.input !== req.input
  )
    return;
  if (req.stopReason !== "stop") {
    pauseRun(s, "interrupted", "Interrupted.");
    return;
  }
  // A retry after our commit must replay the decision without charging twice.
  if (s.settled === req.task) return continuationPrompt(run);
  s.settled = req.task;
  // Only a status request can carry a notice while still active.
  if (s.notice) {
    delete s.notice;
    if (req.now >= run.deadline) {
      pauseRun(s, "budget", "budget exhausted");
      return;
    }
    return continuationPrompt(run);
  }
  const terminal = /^(DONE|STOP|PAUSE):[ \t]*(.*)$/m.exec(req.text);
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
  const summary = req.text.trim().replace(/\s+/g, " ").slice(0, 2000);
  run.failures =
    run.failed || !summary || /^(FAILED|ERROR):/i.test(summary)
      ? run.failures + 1
      : 0;
  run.failed = false;
  run.repetitions = summary === run.previous ? run.repetitions + 1 : 1;
  run.previous = summary;
  if (run.failures >= 3 || run.repetitions >= 3) {
    pauseRun(
      s,
      run.failures >= 3 ? "failure" : "repetition",
      run.failures >= 3
        ? "Three failed rounds."
        : "Repeated answer without progress.",
    );
    return;
  }
  if (isBudgetExhausted(run, req.now)) {
    pauseRun(s, "budget", "budget exhausted");
    return;
  }
  run.round++;
  run.roundStarted = false;
  return continuationPrompt(run);
}

/** Pause an active run when Durable ends it without taking our continuation. */
export function handleRunEnd(
  s: PersistentState,
  req: {
    task: number;
    kind: string;
    reason?: string;
    nextInput: number | undefined;
    nextText: string | undefined;
  },
) {
  if (s.task !== req.task || s.run?.status !== "active") return;
  // Durable places queued input instead of taking our requested continuation.
  if (
    req.kind !== "unanswered" &&
    req.nextInput !== undefined &&
    req.nextInput !== s.input
  ) {
    // Let the placed command own the transition. A synthetic pause
    // would mask a user pause or let resume reset active guardrails.
    const action = req.nextText && parsePersistentCommand(req.nextText)?.action;
    if (action === "status" || action === "pause" || action === "resume")
      return;
  }
  pauseRun(
    s,
    "interrupted",
    req.kind === "unanswered"
      ? `Run ended: ${req.reason}`
      : "Continuation interrupted.",
  );
}
