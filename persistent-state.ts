import { parsePersistentCommand } from "./commands.ts";
import type { PersistentAction } from "./plugin.ts";
import {
  formatStatusSnapshot,
  type SnapshotRun,
  type ResumeAttempt,
  type PauseReason,
} from "./status-card.ts";
export const MAX_PERSISTENT_NOTE_LENGTH = 4000;
export type PersistentRun = SnapshotRun & {
  roundStarted?: boolean;
  /** Normalized prefix of the previous work answer, not the full transcript. */
  previous: string;
  repetitions: number;
  /** Consecutive failed rounds; failed records tool errors in the current round. */
  failures: number;
  failed: boolean;
};
const invalidCommandNotice =
  "No persistent run started. Do not execute the request. Ask the person to confirm by resending a corrected command.";
const commandAdvice = {
  usage: invalidCommandNotice,
  extraBangs:
    invalidCommandNotice +
    " Use one ! before persist, for example !persist status.",
  invalidBudget:
    invalidCommandNotice +
    " Invalid budget. Usage: !persist [4 15] objective. Use whole numbers: 1–50 rounds and 1–180 minutes separated by one space.",
  missingObjective:
    invalidCommandNotice +
    " Missing objective. Usage: !persist objective. Add the task after the command or budget.",
} as const;
const reportPrompts = {
  ...commandAdvice,
  alreadyActive:
    "Report that the objective is already active. Do not resume or reset it.",
  status: "Report persistent mode status only.",
  budget:
    "Budget exhausted. Report the resume denial and suggest a fresh !persist command.",
  expired: "Report that the budget expired.",
  restart: "Worker restarted. Report the pause; do not resume.",
} as const;

/** A single conversation's checkpoint. IDs come from Durable, never model arguments. */
export type PersistentState = {
  /** Latest placed input entry ID, not a submission ID. */
  input?: number;
  boot?: string;
  /** Current generation task and last settled generation task (retry fence). */
  task?: number;
  settled?: number;
  /** Present only on a report-only turn. Prompt wording never authorizes work. */
  report?: keyof typeof reportPrompts;
  /** Older development checkpoints stored the rendered prompt. */
  notice?: string;
  run?: PersistentRun;
  lastResume?: ResumeAttempt;
};

// A recovered tool or yield callback can precede prepareRequest's migration.
function isReportTurn(s: PersistentState) {
  return s.report !== undefined || s.notice !== undefined;
}

function budgetLimit(run: PersistentRun, now: number) {
  if (now >= run.deadline) return "deadline expired";
  if (!Number.isInteger(run.completedRounds) || run.completedRounds < 0)
    return "invalid round count";
  if (run.completedRounds >= run.maxRounds) return "round limit reached";
}

function ownsPersistentInput(
  s: PersistentState,
  req: { boot: string; input: number | undefined },
) {
  return (
    req.input !== undefined && s.input === req.input && s.boot === req.boot
  );
}

function formatPrompt(s: PersistentState, now: number): string | undefined {
  const snapshot = formatStatusSnapshot(s.run, now, s.lastResume);
  if (s.report) {
    const notice = reportPrompts[s.report];
    if (s.report in commandAdvice) return notice;
    const budget = s.run
      ? "Report completedRounds out of maxRounds separately from time until deadline."
      : "";
    return `${notice} Do not work on the objective. ${budget} Include the last resume outcome and timestamp if present. ${snapshot}`;
  }
  if (s.run?.status !== "active") return;
  return `Persistent mode: ${snapshot}\nMake concrete progress. Use persistent_progress for checkpoints, persistent_finish with evidence when verified, persistent_pause if blocked, or persistent_stop if unsafe. A normal final answer automatically starts another round while budget remains. End with DONE: evidence, PAUSE: reason or STOP: reason if tools are unavailable.`;
}

/** Interruptions do not consume a pending round. A model pause ends its round. */
function pauseRun(s: PersistentState, reason: PauseReason, note: string) {
  const run = s.run;
  if (run?.status !== "active") return;
  run.status = "paused";
  run.pauseReason = reason;
  run.note = note;
}

function pauseForBudget(s: PersistentState) {
  pauseRun(s, "budget", "budget exhausted");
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
  delete s.report;
  const command = text === undefined ? undefined : parsePersistentCommand(text);
  const run = s.run;
  if (command?.action === "start") {
    if (!Number.isFinite(now)) throw new Error("now must be a finite number");
    delete s.lastResume;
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
  } else if (command?.action === "resume") {
    const attemptedAt = new Date(now).toISOString();
    if (run?.status !== "paused") {
      const outcome = !run
        ? "no objective"
        : run.status === "active"
          ? "already active"
          : run.status;
      s.lastResume = { attemptedAt, outcome };
      s.report = run?.status === "active" ? "alreadyActive" : "status";
      return;
    }
    const limit = budgetLimit(run, now);
    s.lastResume = { attemptedAt, outcome: limit ?? "resumed" };
    if (limit) s.report = "budget";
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
  } else if (command?.action !== "status") {
    pauseRun(
      s,
      command?.action === "pause" ? "user" : "interrupted",
      command?.action === "pause"
        ? "Paused by user."
        : "Interrupted by new input.",
    );
  }
  if (command?.action === "invalid") s.report = command.reason;
  else if (
    command &&
    !s.report &&
    (run?.status !== "active" || command.action === "status")
  )
    s.report = "status";
}

/** A post-tool generation belongs to the same round even if its task ID changes. */
function beginRequest(s: PersistentState, task: number, now: number) {
  const run = s.run;
  if (run?.status !== "active") return;
  s.task = task;
  if (run.roundStarted) return;
  if (now >= run.deadline) {
    pauseForBudget(s);
    s.report = "expired";
  } else if (!s.report) run.roundStarted = true;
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
  if (s.notice !== undefined) {
    s.report = "status";
    delete s.notice;
  }
  const previous = s.input;
  const restarted = s.boot !== req.boot && s.run?.status === "active";
  if (previous !== req.input || s.boot !== req.boot)
    applyInput(s, req.input, req.boot, req.text, req.now);
  if (restarted && previous === req.input) s.report = "restart";
  beginRequest(s, req.task, req.now);
  return formatPrompt(s, req.now);
}

/** Execute a fenced persistent tool action and return the tool output text. */
export function executeAction(
  s: PersistentState,
  req: {
    boot: string;
    input: number | undefined;
    now?: number;
    action: PersistentAction;
    note: string;
  },
): string {
  if (
    isReportTurn(s) ||
    s.run?.status !== "active" ||
    !ownsPersistentInput(s, req)
  )
    return "No active persistent run for this input.";
  applyAction(s, req.action, req.note);
  return formatStatusSnapshot(s.run, req.now, s.lastResume);
}

export function recordToolFailure(s: PersistentState, task: number) {
  if (!isReportTurn(s) && s.run?.status === "active" && s.task === task)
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
    s.task !== req.task ||
    run?.status !== "active" ||
    !ownsPersistentInput(s, req)
  )
    return;
  if (req.stopReason !== "stop") {
    pauseRun(s, "interrupted", "Interrupted.");
    return;
  }
  // A retry after our commit must replay the decision without charging twice.
  if (s.settled === req.task) return continuationPrompt(run);
  s.settled = req.task;
  // A status or redundant resume report leaves the pending work round untouched.
  if (isReportTurn(s)) {
    delete s.notice;
    delete s.report;
    if (req.now >= run.deadline) {
      pauseForBudget(s);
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
  if (budgetLimit(run, req.now)) {
    pauseForBudget(s);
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
