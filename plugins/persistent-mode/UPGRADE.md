# Upgrade and rollback: Persistent Mode v0.2.0

To test without changing your running installation, [try a checkout in isolation](README.md#try-a-checkout-in-isolation).

## Before switching versions

- Finish work or use Pi Roam’s **Stop** button in each active conversation. Check external jobs separately. Save any objectives, checkpoints and evidence you’ll need. Neither version resumes the other’s runs.
- Check the target with `pi-roam status`, `pi-roam plugin sources` and `pi-roam plugin list`. Record the exact source for `homelab.persistent` and keep a copy of any local edits. These examples target the running default Pi. For another Pi, add the same `--pi NAME` or `--dir PATH` to **every** command.
- The GitHub repository is now `petter-b/pi-roam-stuff`, but an earlier installation can still be recorded as `git:github.com/petter-b/pi-roam-persistent-mode@v0.1.0` or `git:github.com/petter-b/pi-roam-persistent-mode@v0.2.0`. If the recorded source uses the old name, substitute that identifier in the removal command below. The plugin ID `homelab.persistent` and package name `pi-roam-persistent-mode` have not changed.
- The examples chain the commands so a failed removal stops the switch. Replace the source in the removal command with the exact recorded source if it differs, including for a folder install. Don’t remove a shared source containing other plugins or install two copies of `homelab.persistent`.
- Check Node (26.15.1 or newer), Pi Roam (tested with 1.12.0), `pi.harness` and `pi.transcript`. Confirm the target tag exists before removing anything. If a command fails, stop and inspect `plugin sources` and `plugin list` before retrying or restoring the previous source.

## Upgrade from v0.1.0

Review saved prompts first. Ordinary answers now continue automatically within budget. `status`, `pause`, `resume` and `stop` alone after `!persist` are commands, and a leading `start` introduces the objective. Prefix a literal objective with `!persist start`, for example `!persist start stop`.

```sh
pi-roam plugin remove git:github.com/petter-b/pi-roam-stuff@v0.1.0 &&
pi-roam plugin install git:github.com/petter-b/pi-roam-stuff@v0.2.0 &&
pi-roam plugin list
```

For a fresh install, skip removal. Confirm `homelab.persistent` is `on` at `0.2.0` before trying commands. If disabled, enable it in Plugins and check again. In a new main conversation, send `!persist status` and expect no run. Then try:

```text
!persist [1 2] Reply with the word ready, then finish with that reply as evidence. Do not change files.
```

Check `!persist status` again. Expect a finished run or a pause at the one-round limit, not a second work round. Start any unfinished v0.1.0 objective explicitly with a new budget.

## Roll back to v0.1.0

Follow the preflight steps above. If v0.1.0 is still installed, there is nothing to roll back. If neither version is installed, skip the removal command and install v0.1.0. Otherwise, while **still on v0.2.0**, end active or paused runs with `!persist stop` and confirm with `!persist status` before removing its source.

```sh
pi-roam plugin remove git:github.com/petter-b/pi-roam-stuff@v0.2.0 &&
pi-roam plugin install git:github.com/petter-b/pi-roam-stuff@v0.1.0 &&
pi-roam plugin list
```

Verify `homelab.persistent` is `on` at `0.1.0`. **Do not test with `!persist status` or `!persist stop`**: v0.1.0 treats both as objectives. In a fresh conversation, use `!persist [2 2] Reply only with ready.` An ordinary answer without `CONTINUE:` should end the loop.

Removing a source leaves plugin data in place. Version 0.1.0 reads recent transcript entries, not v0.2.0 Durable checkpoints. Rollback does not undo work, restore a budget or cancel external jobs.

## Switching a single npm pin

After a plugin has an npm release, record its old exact source from `pi-roam plugin sources`. On Pi Roam 1.12.0, installing a second pin for the same npm package does not replace the first. Remove only that plugin’s source, install `npm:<package>@<new-exact-version>`, then verify its source, version and loaded state. To roll back, reverse the two pins. Follow the target-selection and backup precautions above. Replacement is not atomic: the plugin is briefly absent and the hosts reload. Leave other plugins’ sources in place.
