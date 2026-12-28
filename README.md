# Persistent Mode

Give Pi Roam’s main agent a bounded objective in a normal chat message:

```text
!persist [4 15] Find the failing parser test, fix the cause, and report the test output.
```

The brackets are literal: **4 rounds total, 15 minutes**. Omit the bracketed pair for 5 rounds and 30 minutes. Limits: 1–50 rounds and 1–180 minutes. Start the message with `!persist`. Invalid settings do not enable continuation, but Pi still receives the message.

## Install

On the Pi Roam server (tested with 1.12.0), install the tagged release:

```sh
pi-roam plugin install git:github.com/petter-b/pi-roam-persistent-mode@v0.1.0
```

Enable Persistent Mode and apply the change in Pi Roam's plugin controls if prompted. For development, clone this repository and run these commands from its root with Node 26.15.1 or newer:

```sh
npm ci --ignore-scripts
npm run check
npm test
```

## How it stops

The agent uses its existing tools and permissions. It can request another round by ending a normal answer with `CONTINUE: next concrete step`. Pi Roam's `onYield` hook continues only if the budget allows and no input or reset is queued. `DONE:` with evidence, `PAUSE:` with a question, `STOP:` with a reason, or an answer without the continuation line ends the loop. Use Pi Roam's Stop control to interrupt work. Send a new `!persist` message to resume with a fresh budget.

The deadline limits **new rounds**, not individual tool calls or tokens. Each round can include many calls. The worker reads up to 128 recent transcript entries; if it cannot find the original human command, it won't continue. A different input, including a subagent report, ends that authorization. Pi Roam handles recovery of in-flight work; restarting the server is not a pause control.

Inspired by [MiaAI-Lab/omp-persistent-mode](https://github.com/MiaAI-Lab/omp-persistent-mode). This is a native worker plugin, not an OMP extension. It asks for evidence but does not independently verify completion. It does not add a team runner, wait timers, saved pause state, or a status panel.
