# Plugin releases

Each plugin has its own version and release cycle. The repository root is a private development workspace, not a package to publish.

## Pack and check one plugin

After [setting up the workspace](development.md), test the plugin, then pack it into a fresh temporary directory outside the checkout. This example uses Persistent Mode; replace the workspace path for another plugin. Run from the repository root:

```sh
npm test -w plugins/persistent-mode
```

Then run:

```sh
(
  set -e
  cli="$PWD/node_modules/.bin/pi-roam"
  pack_dir=$(mktemp -d)
  printf 'Pack directory: %s\n' "$pack_dir"
  archive=$(npm pack --ignore-scripts -w plugins/persistent-mode --pack-destination "$pack_dir")
  cd "$pack_dir"
  tar -tf "$archive"
  tar -xf "$archive"
  "$cli" plugin check ./package
)
```

Check that the archive has the manifest, runtime files, README, changelog and license, and no tests or sibling source. `plugin check` checks the unpacked artifact without installing it into a running Pi. When you're done, remove only the printed temporary directory.

## Prepare a release

1. Choose the next version for the plugin. Update that plugin's `package.json` and `plugin.json` together, and add a `## [<version>]` entry to its `CHANGELOG.md`.
2. Run `npm install --ignore-scripts` from the root and review the lockfile diff. Run `npm run check` and [check the packed plugin](#pack-and-check-one-plugin).
3. Once the release commit lands on `main`, use a per-plugin Git tag such as `persistent-mode/vX.Y.Z` to mark the source commit. Keep the existing `v0.1.0` and `v0.2.0` tags: they predate the workspace layout and are used for installation and rollback.
4. If publishing is approved and the maintainer has npm publishing rights for the package, publish only that plugin's verified package, not the root or other workspaces. Confirm the exact version is available before documenting an npm install command.

## Git sources and npm packages

- **Git:** `git:github.com/petter-b/pi-roam-stuff@<ref>` installs the repository at that ref as one source. In the workspace layout, Pi Roam discovers all plugins listed by `chord.plugins`. A tag such as `persistent-mode/vX.Y.Z` names a commit, not a subdirectory or a single plugin. The existing [Persistent Mode install guide](../plugins/persistent-mode/README.md#install-or-upgrade) uses `v0.2.0`, which contains one root-level plugin.
- **npm:** Once a plugin is published, `npm:<package>@<exact-version>` installs that package as its own source. Users can install or upgrade it without adding or changing the rest of the collection. This is the preferred distribution model for future releases. The package metadata does not imply publication.
