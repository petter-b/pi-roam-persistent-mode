# Pi Roam plugins

| Plugin                                 | Package                   | Install guide                                        |
| -------------------------------------- | ------------------------- | ---------------------------------------------------- |
| Persistent Mode (`homelab.persistent`) | `pi-roam-persistent-mode` | [Install and use](plugins/persistent-mode/README.md) |

## Develop

Use the Node version in `.node-version`. From the repository root:

```sh
npm ci --ignore-scripts
npm run check
```

The root owns the lockfile and shared TypeScript toolchain, ESLint, Biome and CI settings. The check runs those gates, checks each plugin and runs each workspace’s tests. To test only Persistent Mode, run `npm test -w pi-roam-persistent-mode`.

## Distribution

The root is a private development workspace, not an installable release. Pack one plugin with `npm pack -w pi-roam-persistent-mode`. Once published, each plugin can be installed and upgraded separately using `npm:<package>@<exact-version>`. No npm release is implied by this migration; use the tagged Git source in the plugin’s install guide for the existing release.

Per-plugin tags such as `persistent-mode/vX.Y.Z` identify source commits, not independently installable Git directories. Existing release tags stay in place.
