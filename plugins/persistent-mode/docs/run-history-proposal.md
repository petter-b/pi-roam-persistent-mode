# Persistent Mode v0.3.0: bounded run history

**MVP design · unreleased.** Keep a short timeline for the current objective and the one it replaced. A person should be able to answer: What interrupted the run? Did resume succeed? Did the next round begin without new input? When did the agent submit evidence?

## Why these questions

The 29 December 2026 release retrospective ([dogfood report](dogfood-report.md)) describes two valid starts, not one long run. The first ended its first attempt with `aborted` and **0 completed rounds**. The transcript showed a resume request but not a timestamped denial. A malformed `!!persist` did not authorize persistence. A second valid start got a new budget; the agent recorded evidence in round 1. Three progress calls across those objectives and several CI polls did not constitute automatic rounds. Nothing identifies who or what caused the abort.

This design investigation supplied the contrasting case: after two ordinary reports, the harness supplied rounds 2 and 3 without another person message. The round 3 snapshot showed two completed rounds. That demonstrates continuation in this session, not recovery under every queue or restart race.

**Baseline:** target the local `v0.2.0` tag (`31d72c4`), not the investigation checkout (`f492ecc`). The tag already handles extra bangs, displays completed rounds separately from time remaining and stores one timestamped `lastResume`, even without an objective. Preserve those fixes. `persistent-state.ts` still replaces the run on start, overwrites progress and clears the previous resume decision on a new start. `status-card.ts` and `web.tsx` show historical tool snapshots, not every hook decision. Neither a finish timestamp nor an ordered cross-run timeline survives in current state.

## MVP decision

Add optional, bounded metadata to `PersistentState` in `worker.ts`'s existing `PersistentDoc`. Record observations in the **same transaction** as the decisions they describe. Offer one on-demand, read-only `persistent_history` tool with plain text output. Leave ordinary snapshots, injected prompts, commands, budgets and recovery rules unchanged. History never drives a decision.

| Alternative                                     | Why not now                                                                                                                                |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Infer events from cards or scan Durable entries | Cannot reliably recover denied actions or distinguish a requested continuation from one taken. Requires reading unrelated content.         |
| Enable Durable `rewindable` history             | As-of state reads are not semantic events. They retain more state than needed and do not provide this retention policy.                    |
| Separate latest-only document                   | Can still commit atomically, but requires coordinating two documents and recovery. Revisit only if full checkpoint writes prove expensive. |
| Only add a finish time and a continuation count | Cheap, but loses the order of interruption, denial and replacement.                                                                        |

No event sourcing, external database, transcript writes, scheduler, export, settings panel, cost accounting or live controls. Don't add `!persist history`: older parsers treat that as a **new objective**. No command migration for a read feature.

## Stored shape and limits

Keep document kind, conversation scope, `history: latest`, `fork: initial` and whole-value checkpoint policy. Additive document-v1 field `history` (independently marked `schema: 1`):

| Field                                                       | Meaning                                                                                                                                                                          |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `history.current`, `history.previous?`                      | At most two run records; current includes paused and terminal runs. A valid start discards previous, moves current to previous and creates a new current. No archive can resume. |
| Run `started`, `deadline`, `maxRounds`                      | Epoch milliseconds and original round cap. Never use timestamps as unique IDs.                                                                                                   |
| Run `status`, `round`, `completedRounds`, `pauseReason?`    | Latest observed state after the decision. Retain the old state at replacement, not a fictional stop. Previous means superseded, even if its last status was active.              |
| Terminal receipt                                            | Retain the finish or stop event through eviction. Legacy terminal states may lack this receipt.                                                                                  |
| Run `partial`, `events[]`, `lastResume?`                    | Mark partial for adoption, recovery gaps or eviction. Array order is commit order, then transition order within a commit. Never sort by clock.                                   |
| Event `at`, `code`, `round`, `completedRounds`, `toolTask?` | Epoch ms, fixed vocabulary below, counters at observation, optional enum qualifiers and internal numeric Durable tool task ID for checkpoint retries. No arbitrary payload.      |

Use the run header as the start record. Keep **at most 24 events per run**, with an additional **6,144 UTF-8 byte limit per serialized run record** including its header (compact JSON). Protect terminal receipts, the latest pause and latest resume rows; remove the oldest other whole events until both limits hold; set `partial` before the final size check. Bound the full history field to **12,544 bytes** including wrapper. Validate finite, representable times, safe integer IDs, counters and enum membership; omit invalid optional history rather than reject an otherwise valid lifecycle transition. Never allocate a log proportional to the transcript. These are product limits, not Pi Roam quotas. Two runs cover the observed replacement; 24 rows cover roughly eight rounds with a checkpoint and two continuation observations each. A busy 50-round run will lose detail. Show that loss explicitly.

`checkpointWhen: () => true` means even unrelated task changes can rewrite the whole value. Measure before increasing limits. The cap bounds added logical state, not the existing objective, physical database size, backups or transcript copies.

## Recording rules

Keep the decision in `persistent-state.ts`. A small history module owns rotation, enum projection, validation, trimming and read formatting. Call it **after existing guards**, at the decision site, not by comparing before/after snapshots: a refusal may leave status unchanged. Supply the harness clock from the worker, including run-end paths; preserve the existing tool clock for status; use one sampled time per decision. Times are observations, not proof of when a person clicked or an external job finished.

| Observation                    | Record exactly this                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start                          | Rotate once on a fresh accepted start. Preserve any restart or interruption already observed for the old run. No rotation for malformed commands, stale input, status or resume.                                                                                                                                                                                                                                                      |
| Checkpoint                     | `checkpoint` on accepted nonblank progress. Record occurrence, not text. Distinct tool tasks count separately even with identical notes.                                                                                                                                                                                                                                                                                              |
| Normal work yield              | After charging the round and checking failure, repetition and budget, record `continueRequested` only when returning the next work prompt. Use the completed round number before increment; target is that number plus one.                                                                                                                                                                                                           |
| First preparation of next work | On the existing `roundStarted` false-to-true edge, record `workPrepared` including the initial person start. Source `automatic` only for a matching pending work request with unchanged placed input, no intervening report, pause or restart. Otherwise `person`, `afterReport`, `resume` or `unknown`. Not proof of a model response or successful work.                                                                            |
| Report turn                    | A queued status or redundant resume can displace continuation. Record `reportReturn` when report settlement returns a prompt for the pending round; no round charged, no new automatic request. A post-tool generation is not a new round.                                                                                                                                                                                            |
| Pause                          | `paused` with the existing reason `user`, `blocked`, `interrupted`, `restart`, `failure`, `repetition` or `budget`. For interruptions distinguish new input, non-normal yield, unanswered run end and displaced continuation. Use a code suffix for an allowlisted Durable reason such as `aborted` for unanswered ends, or the budget limit for budget pauses; map unfamiliar codes to `unknown`. Never infer a person pressed Stop. |
| Resume                         | `resume` once per processed person command, with the exact v0.2.0 outcome: `resumed`, `already active`, `done`, `stopped`, `deadline expired`, `round limit reached` or `invalid round count`. Preserve original pause on denial. With no run, keep `no objective` in existing `lastResume` only; do not invent a run.                                                                                                                |
| Budget                         | Qualify a budget pause with the existing `budgetLimit` result. Expiry while already paused is observed on denied resume, not a second pause. No timer or synthetic event at the deadline. Respect existing precedence and allow in-flight work to settle.                                                                                                                                                                             |
| Terminal                       | `finished` on accepted evidence, `stopped` on explicit stop. Source `tool`, `marker` or `person` as applicable. Empty `DONE:` follows the existing blocked-pause path. Record a terminal time once.                                                                                                                                                                                                                                   |

### Closed contract

Use a closed union of literal codes that combine kind, source and reason. Every event has an observation time and round counters. The table above fixes the allowed kinds and outcomes. Encode the source in the kind when unique: checkpoint = tool, request and report return = automatic, resume = person. Report returns distinguish status, already active and unknown. Person pause, blocked agent pause (tool or marker), and automatic guard pauses are distinct. A charged decision carries the updated completed count; the request itself records completion of the preceding round. No extra completion event or separate automatic-round counter.

- Interrupted pauses distinguish new input, non-normal yield, queued input, answered end, answered cut, unanswered end and unknown. Use Durable's answered `cut` only for aborted, faulted, orphaned or restart_limit. Unanswered reasons also allow model_error, no_model, reset, interrupted, nothing_to_answer and turn_limit. Other runtime values become unknown. Never copy `detail`. A cut describes unfinished post-answer work, not necessarily a failure of this plugin.
- A different placed input at answered end establishes queue displacement, not the author's intent. Preserve cut evidence if both are known. Where v0.2 defers to the queued command, keep the command's actual pause or report outcome, not a synthetic interruption. A return from a report is still only a request. Without a matching preparation, execution is unconfirmed.
- Reject incompatible schemas, unexpected fields, invalid kind/source/reason combinations, oversized records and malformed scalars before formatting. Unknown is a literal fallback for observations, not permission to display unknown stored strings. Do not retain free text.

For preparation attribution, inspect the newest retained decision for this run and the pre-`applyInput` input ID. A successful resume and its preparation occur in the same request. A `reportReturn` takes precedence over an earlier request. If context is missing or ambiguous use `unknown`; never reconstruct a pending authorization from history. Preserve `handleRunEnd`'s deferral to queued status, pause and resume. Do not log every status read, error result, ordinary answer, malformed message or rejected tool action. A real interruption caused by input still counts.

**Accounting:** an interrupted attempt, restart or person pause spends no pending round. Agent pause, finish, stop and ordinary work settlement use the existing counters. Resume does not renew the deadline. Never calculate work completed by counting history rows.

## Recovery, compatibility and authorization

- **Upgrade lazily.** On read, a v1 document without history reports “Persistent history unavailable” and leaves status available. Before the first lifecycle mutation, adopt any existing run header as partial, without inventing events, a finish time. Do this even if a recovered callback arrives before `prepareRequest`. Preserve `notice`, `report`, `lastResume` and all fences. No transcript backfill. On rollback an old writer can leave stale metadata. Compare the header with authoritative state on read and at transaction entry **before** changing the run, not against post-transition counters. On mismatch hide history on read; on the next mutation discard it and adopt as above. Refresh the header from the final run state before commit, including the round increment after a continuation request. Include roundStarted and the exact lastResume timestamp and outcome (including absence) in this comparison. Cross-check the protected latest resume row against that summary; a legacy partial header may have a pre-adoption attempt without a row. A changed, added or removed lastResume alone invalidates the history. Matching headers cannot prove continuity across old writers: a progress-only rewrite or identical final values can escape detection. Document that downgrade gaps may be invisible; test a round trip before committing to same-version storage. If incompatible, block release pending an explicit migration plan.
- **Restart is observed, not scheduled.** Record restart only when the boot fence actually pauses an active run. A read alone does not restart or pause work. If the first new input explicitly resumes, retain both decisions in order even at the same timestamp. Unobserved downtime stays unknown. Never reset a failure streak or budget from a history entry.
- **Replay.** Keep the input high-water mark, boot and current-input checks, task matching and `settled` replay branch ahead of event writes. A replay returning the same continuation adds nothing. Duplicate run ends see an inactive run. For progress use the Durable tool task ID, not the generation task or note, to suppress a duplicate receipt while retained. Keep the existing default unsafe-to-replay tool policy; no unbounded deduplication index or promise of exactly-once delivery after eviction. History deduplication must not gate a tool's authority. Concurrent actions follow commit order.
- **Scope.** Mirror `persistent_status`: main scope, direct, root conversation check, no arguments or caller-supplied IDs, `api.snapshot` only. No cross-session lookup, subagent access or new grants. Forks start empty; existing copied transcript material is not erased. Only the existing direct person-input path can start or resume. An ordinary chat question can still interrupt active work; a read-only tool cannot make the surrounding conversation read-only. For an active run, use the existing `!persist status` path for non-disruptive current status, not a free-form history question.
- **Privacy.** Return an allowlisted projection, not the stored object. Omit internal IDs, boot tokens, objectives, notes, answer prefixes, raw errors, tool arguments, results and model/provider data. Do not copy even a short text preview: a secret can fit in the first few characters. Times and failure categories still reveal activity to anyone who can read the transcript. A requested result can enter model context and outlive eviction in the transcript. No claim of secure deletion. Evidence means the agent supplied a nonempty note, not that the plugin verified it. For the actual text use the current status or original tool result/answer if available; previous evidence may be unavailable.

## What the person sees

After a run, ask “Show the last two persistent runs and explain the pause.” The agent can call `persistent_history`. Return plain text with UTC times, current before previous, in commit order within each run. Label complete or partial coverage per run. Say unavailable for invalid or inconsistent history. No custom card, actions or new command.

Illustrative output, **not reconstructed timestamps**:

```text
Persistent history · snapshot 10:06 UTC
Current · started 10:04 · done · completed 1/10 · deadline 10:34
  10:04  Checkpoint recorded · round 1
  10:05  Finished via tool · evidence submitted
Previous · started 09:00 · replaced while paused · completed 0/10 · deadline 09:30
  09:02  Interrupted · unanswered: aborted · round 1
  09:32  Resume denied · deadline expired
```

A separate example shows why “requested” matters:

```text
11:01:00  Round 1 completed · requested round 2
11:01:01  Report returned to pending work · completed 1/5
11:01:02  Round 2 prepared after report · completed 1/5
```

Without intervening input the second example instead ends with “Round 2 prepared automatically”. If the worker was interrupted before preparation, show the request and observed interruption only. Never infer a successful second round. For eviction show “Partial history · some events unavailable”. For an empty document show “No recorded history”, not “No previous work”.

## Verification and storage measurements

Run `npm test` to reproduce the “checkpoint overhead” diagnostics in `run-history.test.ts`. After each simulated whole-value write, measure compact JSON with `Buffer.byteLength` (UTF-8). Compare the same state with only the history property removed. Include generation task changes without new events.

| Fixture                                                           | Writes | Total bytes without / with history | Ratio | Peak added bytes | Final current / history bytes |
| ----------------------------------------------------------------- | -----: | ---------------------------------: | ----: | ---------------: | ----------------------------: |
| Two rounds, checkpoint and finish                                 |      6 |                      1,785 / 4,322 | 2.42× |              591 |                     557 / 580 |
| Two runs, 30 checkpoints each, large task IDs and multibyte notes |    122 |              1,475,122 / 1,848,573 | 1.25× |            5,272 |                 2,613 / 5,261 |

The second fixture saturates both event arrays, not the byte cap. Two 6,144-byte records plus the fixed 35-byte wrapper and 11-byte property overhead would add at most 12,334 bytes. The event vocabulary currently limits actual sizes further. Neither the ratios nor the upper bound measure disk usage, actual commit counts or latency.

Separate stress tests submit 1,000 checkpoints and 1,000 denied resumes for each of two runs. Harness tests cover queue displacement, native Stop, reports, fork isolation and disk recovery. A one-off JSONL test opened the same store successively with v0.2.0, the candidate, v0.2.0 and the candidate. A denial by the old writer changed lastResume without changing the paused run. The new reader rejected stale history and adopted partial coverage on the next update. This was not a production upgrade test.

**Reference points:** local tag `v0.2.0` (`commands.ts`, `persistent-state.ts`, `worker.ts`, `status-card.ts`, `web.tsx`, `harness.test.ts`); Pi Roam `pi:harness` (“Durable's rules that bite”); installed project dependency `@earendil-works/pi-durable` declarations for `DocumentSemantics`, `CommonDocDefinition`, `ToolExecutionApi`, `ToolRegistration` and `RunEnd`.
