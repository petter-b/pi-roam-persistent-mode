# Changelog

## [0.2.0] - Unreleased

### Changed

- **Ordinary answers now continue automatically** within the round and time limits. `CONTINUE:` is optional. `DONE: evidence`, `PAUSE: reason` and `STOP: reason` still end the loop.
- Store progress per main conversation in Pi Durable instead of searching the last 128 transcript entries. Forks start empty. Historical v0.1.0 runs are not imported.
- Keep both original start forms, but reserve a leading `start` and the standalone lifecycle commands. See [upgrade and rollback](UPGRADE.md) before reusing saved prompts.
- Require `pi.transcript` alongside `pi.harness` and Node 26.15.1 or newer.

### Added

- Start, inspect, pause, resume or stop an objective with [chat commands](README.md#commands-in-020). Pausing preserves the original deadline.
- Give the main agent five tools to read status, save progress, finish with evidence, pause or stop. Show snapshots on transcript cards.
- Pause after three consecutive failures or three identical normalized answers in a row. Interruptions and worker changes guard against unattended continuation.

### Budget and recovery

- Count model pauses against the round limit. Let an in-flight round report results after the deadline without starting another round.
- Report status and redundant active-run resumes without spending a work round or resetting guardrails.
- Exercise native Stop, worker reload, disk recovery, fork isolation, input ordering and card rendering in tests.

## [0.1.0] - 2026-12-28

- Introduce human-authorized objectives, bounded rounds and explicit `CONTINUE:` requests.

[0.2.0]: https://github.com/petter-b/pi-roam-persistent-mode/compare/v0.1.0...main
[0.1.0]: https://github.com/petter-b/pi-roam-persistent-mode/releases/tag/v0.1.0
