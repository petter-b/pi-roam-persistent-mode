import { parsePersistentCommand } from "./commands.ts";
import { advance, start, type Run } from "./rounds.ts";

/** A single conversation's checkpoint. IDs come from Durable, never model arguments. */
export type PersistentState = {
  input?: number;
  boot?: string;
  task?: number;
  settled?: number;
  notice?: string;
  run?: Run & {
    started: number;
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
    applyAction(s, "pause", "Worker restarted. Resume explicitly.");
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
    run.status = "stopped";
    run.note = "Stopped by user.";
  } else if (command?.action === "resume" && run?.status === "paused") {
    if (now >= run.deadline || run.note === "budget exhausted")
      s.notice = "Budget exhausted. Start a new objective.";
    else {
      run.status = "active";
      run.previous = "";
      run.failures = run.repetitions = 0;
      run.failed = false;
    }
  } else if (command?.action !== "status" && command?.action !== "resume") {
    applyAction(
      s,
      "pause",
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
    run.status =
      action === "finish" ? "done" : action === "stop" ? "stopped" : "paused";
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
  const summary = text.trim().replace(/\s+/g, " ").slice(0, 2000);
  run.failures =
    run.failed || !summary || /^(FAILED|ERROR):/i.test(summary)
      ? run.failures + 1
      : 0;
  run.failed = false;
  run.repetitions = summary === run.previous ? run.repetitions + 1 : 1;
  run.previous = summary;
  if (run.failures >= 3 || run.repetitions >= 3) {
    applyAction(
      s,
      "pause",
      run.failures >= 3
        ? "Three failed rounds."
        : "Repeated answer without progress.",
    );
    return;
  }
  Object.assign(run, advance(run, now));
}
