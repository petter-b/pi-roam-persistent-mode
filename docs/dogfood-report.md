# Persistent Mode dogfood retrospective — 29 December 2026

**Outcome:** [PR #4](https://github.com/petter-b/pi-roam-persistent-mode/pull/4) was open and mergeable at handoff. Both CI checks passed. The agent recorded completion in a **second, human-started run**. There were **zero automatic continuation rounds**. This session exercised interruption, an unsuccessful resume, a malformed start and explicit completion. It did not demonstrate unattended multi-round execution.

## Objective and budget

The opening message (transcript entry 8) was:

> !persist [10 30] Prepare Persistent Mode v0.2.0 for release. Review and improve the README, changelog, upgrade and rollback instructions, draft release notes, run validation and open a PR. Record progress, verify the result and finish with evidence. Do not merge, tag, publish or deploy.

Each valid start allowed **up to 10 rounds in 30 minutes**, not 10 tool calls. Pausing did not extend the deadline. The second start created a fresh budget, not an extension of the first.

## Timeline

All times are UTC on 29 December. Entry numbers refer to the Pi Roam conversation. Times come from Persistent Mode snapshots, the shell clock and GitHub. Rows without a timestamp are ordered by transcript entry; the excerpts do not give an exact time for every event.

| Time / entries | Observed event |
| --- | --- |
| 07:55:00.645 · 8–48 | Run 1 started, deadline 08:25:00.645. The agent checked the repository, compared v0.1.0 with the candidate, consulted Pi Roam docs and created `docs/prepare-v0.2.0` from clean `origin/main` at `289e792`. Checkpoint 1 recorded the branch and migration risks. |
| 52–64 | The agent reviewed CLI help and release metadata, edited `README.md` and `CHANGELOG.md`, and added `UPGRADE.md` and `RELEASE-NOTES.md`. The combined shell command printed staged diff statistics, then returned `Tool bash was aborted`. No commit had landed. |
| 69–80 | The person asked **“How is this going?”** The agent verified that all four files were staged and read `persistent_status`: `paused`, `pauseReason: interrupted`, `note: Run ended: aborted`, round 1, **0 completed rounds**. It reported the draft status and suggested `!persist resume`. The transcript does not identify what caused the abort or establish that anyone pressed Stop. |
| 81–85 | The person sent `!persist resume`. The agent reported an expired deadline and suggested a fresh start. No active transition or new work round is recorded. The exact resume time and an explicit budget-denial result are not visible. |
| 86–97 · shell clock 09:51:20 | The person sent `!!persist [10 30] Continue …`. The extra `!` did not start a run. `persistent_status` still showed the original paused run. The agent said, **“I’ll continue in this turn”**, clarified the command prefix and repetition threshold, and validated a clean export of the staged tree. This work happened **outside an active persistent run**. |
| 09:51:45.965 · 101–104 | The person corrected the prefix to `!persist [10 30] Continue …`, explicitly requesting validation, commit, push and a PR with the same release restrictions. Run 2 started, deadline 10:21:45.965. Checkpoint 2 recorded the validation already completed. |
| 108–120 | A local `git commit` timed out after 60 seconds. The agent confirmed the changes were still staged, inspected the SSH signing configuration and pushed the branch at the base commit. It used GitHub’s `createCommitOnBranch` API with the expected parent, fetched the signed commit, verified its tree and parent, then aligned the local branch with the remote. |
| 09:53:20–09:53:33 · 124–128 | Push CI started at 09:53:20. GitHub recorded PR #4 at 09:53:30, targeting `main`; PR CI started at 09:53:33. Checkpoint 3 recorded the PR, signature, tree comparison and clean tracking branch. |
| 09:53:49 and 09:54:02 · 132 | GitHub’s successful push and PR runs have these respective `updatedAt` times. The agent watched both checks pass, inspected PR state and file scope, checked remote refs and confirmed a clean working tree. |
| 136–140 | `persistent_finish` saved verification evidence and returned `status: done`, `round: 1`, `completedRounds: 1`. The agent then reported the result to the person. The finish snapshot has no separate completion timestamp. |

## What the round counter actually measured

- **Run 1:** active → interrupted/paused. The first round never completed. The later status snapshot still showed the original start, deadline, checkpoint and zero completed rounds. The resume request did not reset the clock.
- **Between runs:** the status question, resume request and double-`!` message were human inputs, not automatic continuations. A paused run did not prevent the agent from responding to an ordinary request or running tools.
- **Run 2:** active → done in round 1. The explicit finish ended the run before an ordinary final answer could trigger another round. Tool calls, progress notes, GitHub polling and the commit retry were not separate rounds. No `CONTINUE:` trigger, repetition pause or consecutive-failure pause appears in the transcript.

The three `persistent_progress` calls returned active snapshots with `completedRounds: 0`. Their notes covered (1) compatibility risks, (2) validation and (3) the signed commit and PR. The final snapshot retained the third progress note and stored finish evidence separately. The transcript preserves the earlier checkpoints.

## Time, model and resource evidence

| Metric | What the evidence supports |
| --- | --- |
| Elapsed time | **1 h 56 min 45.320 s** between valid starts. From the first start to the last successful CI update: **1 h 59 min 1.355 s**. From the second start to that update: **2 min 16.035 s**. These are wall-clock intervals, not model execution time. The pause duration, total active time and exact start-to-finish duration are unknown. |
| Model | At retrospective time, the conversation settings reported `gpt-6.3-astra`, thinking `medium`. This is a settings snapshot, not per-request proof that every turn used that model. |
| Delegation | No subagent, peer-agent delegation or handoff appears in the release transcript. The main agent used tools and GitHub Actions. |
| Tokens and cost | Unknown. The transcript did not expose per-request usage. A Radius lookup scoped to the current user and conversation ID as the session key returned no matching records for 07:55–09:55 UTC. That does not establish zero usage or zero cost. |

## Verification and release boundary

- On Node 26.15.1, a clean staged-tree export passed `npm ci --ignore-scripts --no-audit`, `npm run check` (TypeScript and Pi Roam plugin check, **no findings**) and `npm test` (**84 passed, 0 failed, 0 skipped**). Both staged and final diff whitespace checks passed.
- GitHub reported a valid signature for [commit `ae0acd3`](https://github.com/petter-b/pi-roam-persistent-mode/commit/ae0acd338a7b491ab5f8f01ab30cfcb69b89126a). Its tree `98012e00d5d2f034f8e042762ee05e9d3ef777cc` matched the validated index. The parent was `289e792`. The PR contained exactly the four Markdown files listed above.
- [Push CI](https://github.com/petter-b/pi-roam-persistent-mode/actions/runs/52495345195) and [PR CI](https://github.com/petter-b/pi-roam-persistent-mode/actions/runs/52495379618) both passed. The PR was `OPEN` and `MERGEABLE`; remote `main` remained at `289e792` and the only remote tag was `v0.1.0`.
- The finish note stated: **“No merge, tag, publication or deployment. Future v0.2.0 tag install remains untested.”** No such release action appears in the transcript. The documented upgrade and rollback procedures were not demonstrated end to end.

## Friction and follow-up

1. **Correct the round accounting in status replies.** The agent said “nine rounds remained,” but the snapshots showed `maxRounds: 10` and `completedRounds: 0`. An interrupted first round had not spent a round. Once the deadline passed, no further work round was available under that authorization. Report completed rounds and remaining time separately.
2. **Make resume outcomes explicit.** The agent called the refusal correct without showing a timestamped denial. The later shell clock confirms the deadline had passed by then, not exactly when the person requested resume. A status card with the attempted action, reason and timestamp would distinguish an expired budget from the original interruption.
3. **Separate observed failures from suspected causes.** The agent attributed the first abort to the status question and the second timeout to SSH signing. The transcript proves an abort, a later 60-second timeout and enabled SSH signing, not either root cause. Record the cancellation source and failing command stage. Separate staging, diff checks and commit steps so partial success is obvious.
4. **Clarify near-miss commands.** `!!persist` left the run paused, yet validation proceeded as ordinary chat work. This is not evidence that the plugin silently resumed. Show a clear “no persistent run started” notice and ask for confirmation before consequential work when the intended mode is ambiguous.
5. **Test automatic continuation separately.** Use a controlled two-round task whose first answer is nonterminal, then verify the second round starts without human input. Repeat with a queued status query and an interruption. This release task succeeded, but its single completed round cannot establish that the continuation path works in live use.
