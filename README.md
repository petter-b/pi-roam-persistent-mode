# Pi Roam Stuff

Plugins, tools, examples and guides for [Pi Roam](https://earendil.com/posts/pi-roam/).

| Plugin                                               | What it does                                                                                |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [Persistent Mode](plugins/persistent-mode/README.md) | Give Pi an objective and let it work across multiple rounds within a time and round budget. |

## Install

Follow the [Persistent Mode install guide](plugins/persistent-mode/README.md#install-or-upgrade) to install its tagged Git release. Pi Roam installs a Git repository as one source, not a selected subdirectory. The tagged release contains only Persistent Mode.

## Develop

Use the Node version in [`.node-version`](.node-version). From the repository root:

```sh
npm ci --ignore-scripts
npm run check
```

See the [development guide](docs/development.md) to check or add a plugin, and the [release guide](docs/releases.md) to pack and release one independently.

## License

[MIT](LICENSE).
