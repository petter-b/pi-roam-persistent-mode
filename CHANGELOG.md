# Changelog

## [0.2.0] - Unreleased

- Store session progress in Pi Durable rather than scanning the last 128 entries.
- Add `!persist start`, `status`, `pause`, `resume` and `stop`. Preserve both original start forms.
- Add five main-conversation tools and native transcript snapshots.
- Continue automatically after ordinary answers. **Behavior change:** `CONTINUE:` is no longer required. Explicit terminal lines still work.
- Pause on repeated answers, consecutive failures, interrupted runs and worker changes. Keep absolute deadlines across pauses.
- Count paused answers against the budget, keep status reports read-only and allow an in-flight round to report results after the deadline.
- Report an already-active objective on redundant `!persist resume` without spending a work round or resetting guardrails.
- Test the lifecycle with a scripted model, native Stop, worker reload and disk recovery.

## [0.1.0]

- Introduce human-authorized objectives, bounded rounds and explicit `CONTINUE:` requests.
