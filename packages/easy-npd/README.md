# easy-npd

**English** · [简体中文](./zh/README.md)

Install npm dependencies, resume after failures, retry across public registries, and optionally hold dependency install scripts for your approval.

[![npm version](https://img.shields.io/npm/v/easy-npd.svg)](https://www.npmjs.com/package/easy-npd)
[![npm downloads](https://img.shields.io/npm/dm/easy-npd.svg)](https://www.npmjs.com/package/easy-npd)
[![license](https://img.shields.io/npm/l/easy-npd.svg)](LICENSE.txt)

easy-npd continues [cnpm/npminstall](https://github.com/cnpm/npminstall) 6.8.0 and keeps its flat, versioned layout in `node_modules/.npd`. It continues installing other packages after a failure and can switch public registries on retry.

## See what an install leaves behind

Install `debug` and inspect its dependencies. This excerpt abbreviates the registry identifiers; yours may differ.

```console
$ npd-x install debug@4.3.4
✔ Installed 1 packages
✔ Linked 2 latest versions
$ ls node_modules/.npd
_debug@4.3.4+registry.7601d5af…@debug
_ms@2.1.2+registry.547cea22…@ms
```

## Get started

In an existing project, you need Node.js 14.19.3 or later. These commands add `debug` to the project and show its installed folders.

1. Install the commands: `npm i -g easy-npd`
2. Install the example package: `npd-x install debug@4.3.4`
3. Inspect the layout: `ls node_modules/.npd`

The global `npd` command has the same name as the npm package [`npd`](https://www.npmjs.com/package/npd); see [Install npd and pick an entry point](docs/install.md) if it is already installed.
`npd-x install` uses a lockfile when applicable and gates dependency scripts. The `npd` shortcut instead skips the lockfile and runs all dependency install scripts by default.

## What easy-npd handles for you

- Resume failed installs: fix the cause and rerun the same command; completed stages can be reused. [Resume a failed install](docs/resume.md)
- Retry public registries: npd probes registries and retries downloads; private registries are handled separately. [Choose registries](docs/registry.md)
- Review dependency scripts: `npd-x install` gates dependency scripts with `allowScripts`; root and local project scripts follow different rules. [Approve scripts](docs/allow-scripts.md)
- Use selected npm and pnpm settings, including `.npmrc` and `onlyBuiltDependencies`. [Configure npd](docs/configuration.md)
- Lock resolved versions with `np-lock.json` or install cached packages with `--offline`; install scripts may still access the network. Configure credentials separately from dependency URLs. [Lock versions](docs/lockfile.md) · [Offline cache](docs/offline-and-cache.md)

## Know when to pick something else

easy-npd does not support npm workspaces: with a `workspaces` field it installs only the root dependencies.
For workspaces or a `node_modules/.np` layout, use [easy-np](../easy-np/README.md); it shares `~/.nprc`, the disk cache and `np-lock.json` with easy-npd, and both can be installed globally side by side.

## Read further

- [Guides](docs/README.md): one page per task, from install options to troubleshooting
- [Migrate from npminstall](docs/migrate-from-npminstall.md): renamed commands, removed flags and behavior differences
- [CHANGELOG](CHANGELOG.md)

## License

MIT, see [LICENSE.txt](LICENSE.txt); the code originates from [cnpm/npminstall](https://github.com/cnpm/npminstall) 6.8.0.
