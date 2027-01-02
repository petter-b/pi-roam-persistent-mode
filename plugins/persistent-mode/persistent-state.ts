import { observeHistory, runEndCode, type RunHistory } from "./run-history.ts";
import { parsePersistentCommand, type PersistentCommand } from "./commands.ts";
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
  history?: RunHistory;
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

export type RunEndRequest =
  | {
      task: number;
      kind: "unanswered";
      reason: string;
      now?: number | undefined;
      nextInput?: number | undefined;
      nextText?: string | undefined;
    }
  | {
      task: number;
      kind: "answered";
      cut?: string | undefined;
      now?: number | undefined;
      nextInput: number | undefined;
      nextText: string | undefined;
    };

type Observer = ReturnType<typeof observeHistory>;

// A recovered tool or yield callback can precede prepareRequest's migration.
function isReportTurn(s: PersistentState) {
  return s.report !== undefined || s.notice !== undefined;
}

function budgetLimit(
  run: PersistentRun,
  now: number,
):
  | "deadline expired"
  | "invalid round count"
  | "round limit reached"
  | undefined {
  if (now >= run.deadline) return "deadline expired";
  if (!Number.isInteger(run.completedRounds) || run.completedRounds < 0)
    return "invalid round count";
  if (run.completedRounds >= run.maxRounds) return "round limit reached";
  return undefined;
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
  if (s.run?.status !== "active") return undefined;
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

function pauseForBudget(
  s: PersistentState,
  history: Observer,
  limit: NonNullable<ReturnType<typeof budgetLimit>> = "deadline expired",
) {
  history.record(`budget:${limit}`);
  pauseRun(s, "budget", "budget exhausted");
}

function pauseByPerson(s: PersistentState, history: Observer) {
  if (s.run?.status === "active") history.record("paused:person");
  pauseRun(s, "user", "Paused by user.");
}

function interruptByInput(s: PersistentState, history: Observer) {
  if (s.run?.status === "active") history.record("interrupted:new input");
  pauseRun(s, "interrupted", "Interrupted by new input.");
}

function startRun(
  s: PersistentState,
  command: Extract<PersistentCommand, { action: "start" }>,
  now: number,
  history: Observer,
) {
  if (!Number.isFinite(now)) throw new Error("now must be a finite number");
  history.rotate();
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
}

function stopRun(s: PersistentState, history: Observer) {
  const run = s.run;
  if (!run || (run.status !== "active" && run.status !== "paused")) return;
  delete run.pauseReason;
  run.status = "stopped";
  run.note = "Stopped by user.";
  history.record("stopped:person");
}

function reactivatePausedRun(run: PersistentRun) {
  run.status = "active";
  run.round = run.completedRounds + 1;
  run.roundStarted = false;
  delete run.pauseReason;
  run.note = "";
  run.previous = "";
  run.failures = 0;
  run.repetitions = 0;
  run.failed = false;
}

function applyResumeCommand(
  s: PersistentState,
  now: number,
  history: Observer,
) {
  const attemptedAt = new Date(now).toISOString();
  const run = s.run;
  if (!run) {
    s.lastResume = { attemptedAt, outcome: "no objective" };
    s.report = "status";
    return;
  }
  if (run.status !== "paused") {
    const outcome = run.status === "active" ? "already active" : run.status;
    s.lastResume = { attemptedAt, outcome };
    history.record(`resume:${outcome}`);
    s.report = run.status === "active" ? "alreadyActive" : "status";
    return;
  }
  const limit = budgetLimit(run, now);
  const outcome = limit ?? "resumed";
  s.lastResume = { attemptedAt, outcome };
  history.record(`resume:${outcome}`);
  if (limit) s.report = "budget";
  else reactivatePausedRun(run);
}

function applyCommand(
  s: PersistentState,
  command: PersistentCommand,
  now: number,
  history: Observer,
) {
  switch (command.action) {
    case "start":
      startRun(s, command, now, history);
      return;
    case "resume":
      applyResumeCommand(s, now, history);
      return;
    case "stop":
      stopRun(s, history);
      s.report = "status";
      return;
    case "pause":
      pauseByPerson(s, history);
      s.report = "status";
      return;
    case "status":
      s.report = "status";
      return;
    case "invalid":
      interruptByInput(s, history);
      s.report = command.reason;
      return;
  }
}

/** Only pass text extracted from a direct person's own input, not chat or mention data. */
function applyInput(
  s: PersistentState,
  input: number,
  boot: string,
  text: string | undefined,
  now: number,
  history: Observer,
) {
  if (s.boot !== boot) {
    if (s.run?.status === "active") history.record("paused:restart");
    pauseRun(s, "restart", "Worker restarted. Resume explicitly.");
    s.boot = boot;
  }
  if (s.input !== undefined && input <= s.input) return;
  s.input = input;
  delete s.report;
  const command = text === undefined ? undefined : parsePersistentCommand(text);
  if (!command) {
    interruptByInput(s, history);
    return;
  }
  applyCommand(s, command, now, history);
}

/** A post-tool generation belongs to the same round even if its task ID changes. */
function beginRequest(
  s: PersistentState,
  task: number,
  now: number,
  history: Observer,
) {
  const run = s.run;
  if (run?.status !== "active") return;
  s.task = task;
  if (run.roundStarted) return;
  if (now >= run.deadline) {
    pauseForBudget(s, history);
    s.report = "expired";
  } else if (!s.report) run.roundStarted = true;
}

/** Agent actions can narrow authority, never start or resume. */
function applyAction(
  s: PersistentState,
  action: PersistentAction,
  note: string,
  history: Observer,
  source: "tool" | "marker",
  toolTask?: number,
) {
  const run = s.run;
  const value = note.trim().slice(0, MAX_PERSISTENT_NOTE_LENGTH);
  if (run?.status !== "active" || !value) return;
  if (action === "progress") {
    run.progress = value;
    history.record("checkpoint", toolTask);
    return;
  }
  run.completedRounds = run.round;
  history.record(
    `${action === "finish" ? "finished" : action === "pause" ? "paused" : "stopped"}:${source}`,
  );
  if (action === "pause") {
    pauseRun(s, "blocked", value);
    return;
  }
  run.status = action === "finish" ? "done" : "stopped";
  run.note = value;
}

function migrateLegacyNotice(s: PersistentState) {
  if (s.notice === undefined) return;
  s.report = "status";
  delete s.notice;
}

function syncRequestInput(
  s: PersistentState,
  req: { input: number; boot: string; text: string | undefined; now: number },
  history: Observer,
): boolean {
  const previous = s.input;
  const restarted = s.boot !== req.boot && s.run?.status === "active";
  if (previous !== req.input || s.boot !== req.boot)
    applyInput(s, req.input, req.boot, req.text, req.now, history);
  if (restarted && previous === req.input) s.report = "restart";
  return previous === req.input;
}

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
  const history = observeHistory(s, req.now);
  const oldRun = s.run;
  migrateLegacyNotice(s);
  const sameInput = syncRequestInput(s, req, history);
  const started = s.run?.roundStarted;
  beginRequest(s, req.task, req.now, history);
  if (!started && s.run?.roundStarted) {
    history.prepared(oldRun !== s.run, sameInput);
  }
  history.save();
  return formatPrompt(s, req.now);
}

/** A refusal never carries a snapshot or writes a history receipt. */
export type ActionRejection =
  | "missing"
  | "paused"
  | "budget"
  | "done"
  | "stopped"
  | "report"
  | "stale"
  | "blank";

function actionRejection(
  s: PersistentState,
  req: { boot: string; input: number | undefined; note: string },
  now: number,
): ActionRejection | undefined {
  const run = s.run;
  if (!run) return "missing";
  if (run.status === "paused" && budgetLimit(run, now)) return "budget";
  if (run.status !== "active") return run.status;
  if (isReportTurn(s)) return "report";
  if (!ownsPersistentInput(s, req)) return "stale";
  if (!req.note.trim()) return "blank";
  return undefined;
}

/** Check authority and apply the lifecycle action in the same transaction. */
export function executeAction(
  s: PersistentState,
  req: {
    boot: string;
    input: number | undefined;
    now?: number;
    toolTask?: number;
    action: PersistentAction;
    note: string;
  },
): { ok: true; snapshot: string } | { ok: false; reason: ActionRejection } {
  const now = req.now ?? Date.now();
  const reason = actionRejection(s, req, now);
  if (reason) return { ok: false, reason };
  const history = observeHistory(s, now);
  applyAction(s, req.action, req.note, history, "tool", req.toolTask);
  history.save();
  return {
    ok: true,
    snapshot: formatStatusSnapshot(s.run, req.now, s.lastResume),
  };
}

export function recordToolFailure(s: PersistentState, task: number) {
  if (!isReportTurn(s) && s.run?.status === "active" && s.task === task)
    s.run.failed = true;
}

function continuationPrompt(run: PersistentRun) {
  return `<persistent_round>\nRound ${String(run.round)}/${String(run.maxRounds)}. Continue the objective.\n</persistent_round>`;
}

function settleReportTurn(
  s: PersistentState,
  run: PersistentRun,
  now: number,
  history: Observer,
): string | undefined {
  const report = s.report;
  delete s.notice;
  delete s.report;
  if (now >= run.deadline) {
    pauseForBudget(s, history);
    return undefined;
  }
  history.record(
    `reportReturn:${report === "status" || report === "alreadyActive" ? report : "unknown"}`,
  );
  return continuationPrompt(run);
}

function parseTerminalMarker(
  text: string,
): { action: PersistentAction; note: string } | undefined {
  const terminal = /^(DONE|STOP|PAUSE):[ \t]*(.*)$/m.exec(text);
  if (!terminal) return undefined;
  const kind = terminal[1];
  const note = (terminal[2] ?? "").trim();
  const action: PersistentAction =
    kind === "DONE" && note ? "finish" : kind === "STOP" ? "stop" : "pause";
  return { action, note: note || "Missing evidence or reason." };
}

function recordWorkAnswer(run: PersistentRun, text: string) {
  run.completedRounds = run.round;
  const summary = text.trim().replace(/\s+/g, " ").slice(0, 2000);
  const failedRound =
    run.failed || !summary || /^(FAILED|ERROR):/i.test(summary);
  run.failures = failedRound ? run.failures + 1 : 0;
  run.failed = false;
  run.repetitions = summary === run.previous ? run.repetitions + 1 : 1;
  run.previous = summary;
}

function advanceWorkRound(
  s: PersistentState,
  run: PersistentRun,
  text: string,
  now: number,
  history: Observer,
): string | undefined {
  recordWorkAnswer(run, text);
  if (run.failures >= 3) {
    history.record("paused:failure");
    pauseRun(s, "failure", "Three failed rounds.");
    return undefined;
  }
  if (run.repetitions >= 3) {
    history.record("paused:repetition");
    pauseRun(s, "repetition", "Repeated answer without progress.");
    return undefined;
  }
  const limit = budgetLimit(run, now);
  if (limit) {
    pauseForBudget(s, history, limit);
    return undefined;
  }
  history.record("continueRequested");
  run.round++;
  run.roundStarted = false;
  return continuationPrompt(run);
}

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
    return undefined;
  const history = observeHistory(s, req.now);
  if (req.stopReason !== "stop") {
    history.record("interrupted:non-normal yield");
    pauseRun(s, "interrupted", "Interrupted.");
    history.save();
    return undefined;
  }
  // A retry after our commit must replay the decision without charging twice.
  if (s.settled === req.task) return continuationPrompt(run);
  s.settled = req.task;
  try {
    // A status or redundant resume report leaves the pending work round untouched.
    if (isReportTurn(s)) return settleReportTurn(s, run, req.now, history);
    const terminal = parseTerminalMarker(req.text);
    if (terminal) {
      applyAction(s, terminal.action, terminal.note, history, "marker");
      return undefined;
    }
    return advanceWorkRound(s, run, req.text, req.now, history);
  } finally {
    history.save();
  }
}

function preservesQueuedCommand(nextText: string | undefined): boolean {
  if (!nextText) return false;
  const action = parsePersistentCommand(nextText)?.action;
  return action === "status" || action === "pause" || action === "resume";
}

function recordRunInterruption(
  s: PersistentState,
  now: number | undefined,
  code: ReturnType<typeof runEndCode>,
  note: string,
) {
  const history = observeHistory(s, now ?? Date.now());
  history.record(code);
  pauseRun(s, "interrupted", note);
  history.save();
}

function deferQueuedCut(
  s: PersistentState,
  now: number | undefined,
  cut: string | undefined,
) {
  if (cut === undefined) return;
  const history = observeHistory(s, now ?? Date.now());
  history.deferredCut(cut);
  history.save();
}

/** Pause an active run when Durable ends it without taking our continuation. */
export function handleRunEnd(s: PersistentState, req: RunEndRequest) {
  if (s.task !== req.task || s.run?.status !== "active") return;
  if (req.kind === "unanswered") {
    recordRunInterruption(
      s,
      req.now,
      runEndCode("unanswered", false, req.reason),
      `Run ended: ${req.reason}`,
    );
    return;
  }
  const queued = req.nextInput !== undefined && req.nextInput !== s.input;
  // Durable places queued input instead of taking our requested continuation.
  // Let the placed command own the transition. A synthetic pause
  // would mask a user pause or let resume reset active guardrails.
  if (queued && preservesQueuedCommand(req.nextText)) {
    deferQueuedCut(s, req.now, req.cut);
    return;
  }
  recordRunInterruption(
    s,
    req.now,
    runEndCode("answered", queued, undefined, req.cut),
    "Continuation interrupted.",
  );
}
