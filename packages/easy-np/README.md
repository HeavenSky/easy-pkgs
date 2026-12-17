# easy-np

**English** · [简体中文](./zh/README.md)

An npm installer that resumes after failures, probes public registries, and can hold dependency install scripts for your approval.

[![npm version](https://img.shields.io/npm/v/easy-np.svg)](https://www.npmjs.com/package/easy-np)
[![npm downloads](https://img.shields.io/npm/dm/easy-np.svg)](https://www.npmjs.com/package/easy-np)
[![license](https://img.shields.io/npm/l/easy-np.svg)](LICENSE.txt)

Use easy-np in an existing project with npm workspaces and selected npm and pnpm settings. Unlike npminstall 8.0.1, it continues installing other packages after a failure. Use `np-x install` to review dependency scripts; the `np` shortcut runs them by default.

## See an install script held for review

`np-x install` skips the unapproved `postinstall` and prints how to run it (output excerpt):

```console
$ np-x install esbuild
1 package(s) have install scripts that are not in allowScripts and were skipped:
  - esbuild@* (postinstall)
review them, then run: np-x approve-scripts esbuild && np-x rebuild esbuild
```

## Get started

In an existing project with a `package.json`, these commands install esbuild and approve its script; you need Node.js >= 14.19.3.

1. Install the two commands `np` and `np-x`: `npm i -g easy-np`
2. Add esbuild to your project and install dependencies: `np-x install esbuild`
3. Review esbuild, then approve it and run its scripts: `np-x approve-scripts esbuild && np-x rebuild esbuild`

The global `np` command has the same name as sindresorhus's release tool [`np`](https://www.npmjs.com/package/np), so installing one while the other is installed globally fails with `EEXIST`; see [Avoid the np name clash](docs/install.md#avoid-the-np-name-clash).

Prefer npminstall's defaults? `np` is `np-x install --no-lockfile --dangerously-allow-all-scripts`; see [Choose np or np-x install](docs/install.md#choose-np-or-np-x-install).

## What you get

- Resume failed installs: rerun the same command after fixing the cause; completed stages can be reused. [Resume a failed install](docs/resume.md)
- Review dependency scripts: `np-x install` gates dependency install scripts with `allowScripts`; root and local project scripts follow different rules. [Approve scripts](docs/allow-scripts.md)
- Retry public registries: easy-np probes registries and retries downloads; private registries are handled separately. [Choose registries](docs/registry.md)
- Use npm workspaces and selected npm and pnpm settings with the `.np` layout. [Install workspaces](docs/workspaces.md)
- Lock resolved versions with `np-lock.json` and use `--frozen-lockfile` in CI. Configure credentials separately from dependency URLs. [Lock versions](docs/lockfile.md)

## When to use something else

For a flat layout without workspaces, choose [easy-npd](../easy-npd/README.md). If your team needs to update `package-lock.json` or `pnpm-lock.yaml`, stay with npm or pnpm: easy-np can read `package-lock.json` but writes only `np-lock.json`.

## Read more

- [Guide](docs/README.md): every command, option and configuration file, organized by task.
- [Migrate from npminstall](docs/migrate-from-npminstall.md): renamed commands, removed options and behavior differences.
- [Troubleshooting](docs/troubleshooting.md): error messages and how to fix them.
- [CHANGELOG](CHANGELOG.md): what changed in each version.

## License

[MIT](LICENSE.txt); the code is derived from [cnpm/npminstall](https://github.com/cnpm/npminstall) 8.0.1, thanks to the cnpm team.
