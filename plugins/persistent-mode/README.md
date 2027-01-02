# Persistent Mode

Give Pi Roam’s main agent an objective and a budget. For example, send this as a normal chat message:

```text
!persist [4 15] Find the failing parser test, fix the cause, and report the test output.
```

This authorizes **up to four rounds within a 15-minute window**. A round ends when the model gives a final answer, not whenever it calls a tool. The agent keeps its existing permissions.

**In v0.2.0, an ordinary answer can start another round without `CONTINUE:`.** Use a small budget for your first run. Send `!persist stop` alone to end the run or use Pi Roam’s **Stop** button to interrupt work immediately.

## Install or upgrade

For a fresh install on the default Pi Roam server, run `pi-roam plugin install git:github.com/petter-b/pi-roam-persistent-mode@v0.2.0`. Check `pi-roam plugin list` for `homelab.persistent` at `0.2.0` and confirm it is on.

**Already running v0.1.0?** Follow the [upgrade and rollback guide](UPGRADE.md) before using the new controls. On v0.1.0, `!persist stop` starts an objective named “stop” instead of stopping work.

Version 0.2.0 requires `pi.harness` and `pi.transcript`. See the [release notes](RELEASE-NOTES.md) for what changed.

### Try a checkout in isolation

Use Node 26.15.1 or newer, Git, tar and the Pi Roam CLI (tested with 1.12.0). Run the following in a fresh Bash shell at the repository root. If you don't have the CLI on your PATH, run `npm ci --ignore-scripts` and then `export PATH="$PWD/node_modules/.bin:$PATH"` first.

This test starts a separate server on localhost. Export the committed files first: Pi Roam refuses to install a working directory that contains its bundled plugins under `node_modules`.

```sh
test_dir=$(mktemp -d) && (
set -eo pipefail
pi-roam --version
printf 'Test directory: %s\n' "$test_dir"
mkdir "$test_dir/source"
git archive HEAD:plugins/persistent-mode | tar -x -C "$test_dir/source"
pi-roam start --dir "$test_dir" --host 127.0.0.1 --port 0
pi-roam plugin install "$test_dir/source" --dir "$test_dir" --yes
pi-roam plugin list --dir "$test_dir"
)
```

Check that `homelab.persistent` is `on` at version `0.2.0`. Keep the exported source in place while testing. When finished, run `pi-roam stop --dir "$test_dir"` in the same shell. Once the server stops successfully, delete only the temporary directory printed above, including the exported source and disposable server data. If a command fails, use the printed path to stop the server before cleanup.

## Commands in 0.2.0

| Send in the main conversation     | Effect                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------- |
| `!persist objective`              | Start with five rounds and 30 minutes.                                       |
| `!persist start [4 15] objective` | Replace the previous objective. `start` and the bracketed pair are optional. |
| `!persist status`                 | Ask the agent to report the saved state, progress, round and deadline.       |
| `!persist pause`                  | Pause without discarding progress.                                           |
| `!persist resume`                 | Resume a paused objective with its original deadline and remaining rounds.   |
| `!persist stop`                   | End the objective. Only a new start can replace it.                          |

You can put the budget and objective on the next line after `start`. Use literal brackets and one space between the numbers: 1–50 rounds and 1–180 whole minutes. Invalid budgets don't authorize work. A leading `start` introduces the objective: write `!persist start start the server` to retain the verb. The standalone commands `status`, `pause`, `resume` and `stop` are reserved; use `!persist start status` for an objective literally named “status”.

When Pi processes several inputs together, only the newest one counts. Only a person’s own message can authorize a run, not chat digests, expanded mentions, tool results, subagent reports or plugin inputs.

Use `!persist stop` on its own. For compatibility, `!persist stop now` starts a new objective named “stop now” with the default budget; it does not stop the run.

Start a chat message with exactly one exclamation mark: `!persist`, not `!!persist`. These are not shell commands. They take effect when Pi processes the input and may use a model request. Use **Pi Roam’s Stop button** to interrupt ongoing work immediately. Queued input takes precedence over another automatic round.

A queued `!persist status` reports the snapshot without spending a round. Sending `!persist resume` while already active also requests a report only. It does not reset failure or repetition counts. If a round was pending, it can still proceed within the original budget. Status never resumes a paused run.

Unrelated input, including a subagent report, can pause a run. Check status and resume explicitly. Pausing does not stop the clock.

Status snapshots show completed rounds separately from the round number. An interruption in round 1 can leave 0 completed. Time left is measured when the snapshot was taken, not when you read the card. The latest resume attempt has its own timestamp and outcome, separate from the pause reason. A new objective clears the status snapshot’s last resume attempt.

If you type `!!persist` instead of `!persist`, the plugin asks the agent to request a corrected command rather than act on the message. Like an invalid budget, this can interrupt active work. This instruction does not disable unrelated tools.

## How rounds end

A model pause (tool or `PAUSE:` line) consumes its round, as does a final answer that triggers a failure or repetition guard. A human interruption before a final answer preserves the unfinished round. A tool that runs past the deadline can still report its result in that round.

A normal answer now requests another round automatically. The agent can use these main-conversation tools:

| Tool                  | Input and effect                                            |
| --------------------- | ----------------------------------------------------------- |
| `persistent_progress` | `note`: save a checkpoint without ending the round.         |
| `persistent_finish`   | `note`: record verification evidence and mark the run done. |
| `persistent_pause`    | `note`: record a blocker or question.                       |
| `persistent_stop`     | `note`: explain why to end the run.                         |
| `persistent_status`   | No arguments. Read the current snapshot.                    |

**Unreleased:** Rejected lifecycle calls return a tool error, not a status card. The error names the action and explains why it did not apply. Check `persistent_status` before reporting success or retrying. Only a person can resume a paused run, and only while budget remains.

Successful tool results have native transcript cards. Each card is a snapshot, not a live control. Notes must contain text and are limited to 4,000 characters. Legacy `DONE: evidence`, `PAUSE: reason` and `STOP: reason` lines also end the loop. Bare `DONE:` or `PAUSE:` pauses with a missing-evidence message. Bare `STOP:` still stops. `CONTINUE:` still works but is optional. The plugin records evidence; it does not independently verify it.

The plugin pauses after three consecutive failed rounds (tool errors, empty answers or answers starting with `ERROR:` or `FAILED:`) or three consecutive matching answers after whitespace normalization and truncation to 2,000 characters. These are heuristics, not semantic progress checks. Native aborts and run failures interrupt the loop. Exhausted budgets require a new start. **The deadline limits continuation, not tokens or the duration of a running tool.**

One Durable document per main conversation stores the objective, progress and round state. Forks start empty. A worker restart or plugin reload fences off the previous worker's active state; the next request pauses it unless a person explicitly starts or resumes. Pi Roam can still recover pending tasks. This does not cancel external jobs. Version 0.2.0 does not import historical 0.1.0 runs.

## Run history (unreleased v0.3.0)

After a run, ask “Show my last two persistent runs. Why did the first pause?” The agent can call `persistent_history` with no arguments in the main conversation. It returns plain text, newest objective first, with UTC timestamps in recording order.

**The tool only reads a snapshot. An ordinary chat message asking for history can still interrupt active work.** Use `!persist status` for current status during a run. Do not send `!persist history`: that starts a new objective named “history”.

- **Requested** means the plugin asked for another round. **Prepared automatically** means it prepared the next work request without intervening input. Neither proves completion. Check the completed count. A status or redundant resume report does not spend a round.
- A pause and a later resume denial are separate decisions. An abort does not identify who caused it. Evidence accepted means the plugin received a nonempty completion note, not that it verified the work.
- Each run keeps at most 24 events and 6 KiB. Eviction protects the latest pause, latest resume and terminal receipt. A third start drops the oldest run. Partial or unavailable history means records may be missing, not that nothing happened. A previous run cannot resume.
- History omits objective, progress and evidence text, model responses and raw errors. Timestamps and categories can still reveal activity. Tool output may remain in transcripts after eviction.
- Existing v0.2.0 checkpoints need no conversion. The plugin cannot backfill missing events. It hides inconsistent history and starts a partial record on the next observed update. After rollback, changes that leave the same summary may go undetected.

See the [design and storage measurements](docs/run-history-proposal.md).

## Development

Use Node 26.15.1 or newer (pinned in `.node-version` for CI). Run from the repository root:

```sh
npm ci --ignore-scripts
npm run check
```

`npm run check` runs TypeScript 7 typechecking, `pi-roam plugin check`, native typed ESLint, Biome formatting and cognitive-complexity checks, and the test suite. Run `npm test` for targeted test runs or `npm run format` to apply formatting.

Tests use Pi Durable with a scripted provider, memory storage and an on-disk JSONL reopen. Card tests render static HTML without a browser. They need no model API key.

Inspired by [MiaAI-Lab/omp-persistent-mode](https://github.com/MiaAI-Lab/omp-persistent-mode). Native Pi Roam plugin, not an OMP extension.
