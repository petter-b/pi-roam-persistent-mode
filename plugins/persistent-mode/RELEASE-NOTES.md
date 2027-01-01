# Persistent Mode v0.2.0 — release notes

Persistent Mode now remembers progress in each main conversation. Ask `!persist status` for the latest checkpoint, pause with `!persist pause` and pick up with `!persist resume`. The original deadline still applies. Forks start without a run.

**An ordinary answer no longer ends the run.** The agent can continue without `CONTINUE:` until it finishes, pauses, stops or reaches a limit. Start small:

```text
!persist [2 5] Review the README for broken links. Report what you checked without editing files.
```

That allows two rounds within five minutes. The deadline prevents new rounds; it does not interrupt a tool. Send `!persist stop` alone to end a run when Pi processes the message. Use Pi Roam’s **Stop** button for an immediate interruption.

The agent can now save checkpoints and finish with evidence. Three consecutive failed rounds or three matching answers in a row pause the run for review.

## Recovering after an interruption

If you interrupt round 1, the status card can show **0 completed rounds**. Time left is measured when the agent took the snapshot. The card is not a live countdown or independent verification.

Pausing does not stop the clock. If you try `!persist resume` after the deadline, status shows when you tried and why the run could not resume, separately from the original interruption. Start a new objective if either limit has been reached.

If you send `!!persist`, omit the objective or enter an invalid budget, no new run starts. The message can interrupt an active run. The plugin asks the agent to wait for you to confirm by resending a corrected command. This instruction does not block access to other tools.

## Moving from v0.1.0

Use Node 26.15.1 or newer and Pi Roam with `pi.harness` and `pi.transcript` (tested on Pi Roam 1.12.0). Save unfinished work and review prompts that begin with `start` or use a command word as the entire objective. Old runs do not migrate. Confirm the installed version before using the new controls: **on v0.1.0, `!persist stop` starts work**.

[Upgrade and rollback](https://github.com/petter-b/pi-roam-persistent-mode/blob/v0.2.0/UPGRADE.md) · [Command reference](https://github.com/petter-b/pi-roam-persistent-mode/blob/v0.2.0/README.md#commands-in-020) · [Changelog](https://github.com/petter-b/pi-roam-persistent-mode/blob/v0.2.0/CHANGELOG.md)
