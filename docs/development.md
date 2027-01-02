# Development

Use Git and the Node version in [`.node-version`](../.node-version). From the repository root, run:

```sh
npm ci --ignore-scripts
npm run check
```

The root owns the lockfile and shared tooling. `npm run check` runs TypeScript, Pi Roam's plugin and boundary checks, typed ESLint, Biome and all tests. Run `npm run format` to apply formatting or `npm run test:repo` to check just the repository layout.

## Check one plugin

Use the plugin's workspace path. For example, from the root:

```sh
npm run typecheck -w plugins/persistent-mode
npm run check:plugin -w plugins/persistent-mode
npm test -w plugins/persistent-mode
```

Run the full check before opening a PR. See [Pack and check one plugin](releases.md#pack-and-check-one-plugin) to verify it outside the workspace without starting a server.

## Add a plugin

1. Create a direct subfolder of `plugins/`, with one plugin and one npm package in it. Use a lowercase kebab-case folder name; see [Persistent Mode](../plugins/persistent-mode/) as an example. Both npm and Pi Roam discover these folders through `plugins/*` in the root `package.json`.
2. Add `plugin.json` with a unique Pi Roam plugin ID in `name`, a title, a description and a version. Give `package.json` a unique npm package name and the same version. For this collection, start the package name and any existing scope with a lowercase ASCII letter or digit; use only lowercase letters, digits, dots, underscores or hyphens after that. Use at most 214 characters, including the scope. Avoid Node built-in names, `node_modules` and `favicon.ico`. This convention uses a subset of npm names that Pi Roam accepts in `npm:` sources. The plugin ID and npm name serve different purposes and need not match.
3. Set the package description, license, `pi-roam-plugin` keyword and `files` list for the standalone package. Set `repository` to this Git repository with `directory` set to `plugins/<folder>`, `homepage` to that folder on GitHub and `bugs` to the repository's issues page.
4. Add the source files, `tsconfig.json`, tests, and `typecheck`, `check:plugin` and `test` scripts that run from the plugin directory. Declare the plugin's dependencies and peers there. Don't import sibling plugin source: each plugin must work on its own.
5. Add `README.md`, `CHANGELOG.md` and `LICENSE` in the plugin directory. Link its README in the [root catalog](../README.md#pi-roam-stuff).
6. Run `npm install --ignore-scripts` at the root to register the workspace, review the lockfile diff, run `npm run check` and [check the packed plugin](releases.md#pack-and-check-one-plugin).
