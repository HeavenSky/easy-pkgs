# Install and choose an entry point

**English** · [简体中文](../zh/docs/install.md)

One global install gives you both `np` and `np-x`; you need Node.js >= 14.19.3 with npm. The shortest path is [Get started](../README.md#get-started) in the README.

## Install the package

1. Install globally: `npm i -g easy-np`. You should see: `np -v` printing `np v<version>`.
2. To build native modules, also install Python 3 and a C/C++ toolchain. node-gyp is not installed with the package; see [Run on older Node.js and build native modules](node-versions.md).

To install code that is not released yet:

1. Clone the repository: `git clone https://github.com/HeavenSky/easy-pkgs.git`.
2. Run `npm run build && npm pack --ignore-scripts` in `packages/easy-np`. You should see: an `easy-np-<version>.tgz` file in that directory.
3. Install the archive from that directory in a POSIX shell: `npm i -g "./easy-np-$(node -p "require('./package.json').version").tgz"`. Verify the version with `np-x -v`.

## Avoid the np name clash

The release tool [`np`](https://www.npmjs.com/package/np) also provides a command named `np`. If npm reports `EEXIST`, check which global package owns the command with `npm ls -g --depth=0`. To keep both tools, install easy-np locally with `npm i -D easy-np` and run `npx np-x` in that project. Do not use `--force` unless you intend to replace the existing command.

## Enable Bash or Zsh completion

Use `np-x` to enable Tab completion for both `np` and `np-x` in Bash 3.2 or Zsh 5.x. Installing the package never edits your shell startup files.

1. Inspect the script with `np-x completions bash`. For Zsh, replace `bash` with `zsh`.
2. Load it in your current shell. In Bash, run `source <(np-x completions bash)`. In Zsh, run `autoload -Uz compinit && compinit` if not already initialized, then `source <(np-x completions zsh)`.
3. Type `np-x ins` and press Tab to complete `install`. The short entry point `np ins` completes package names only. Commands and flags complete in the shell. Names and versions come only from the current directory's manifest, lock and installed dependencies. Completion never contacts a registry or runs project scripts. Large files or missing evidence may leave the list empty.

Reload the script after upgrading. To disable completion, run `complete -r np np-x` in Bash or `compdef -d np np-x` in Zsh. Remove any startup line you added yourself.

Generate a script for Fish, PowerShell or Elvish if you use one of those shells. Review it before loading it. In Fish, run `np-x completions fish | source`. In PowerShell, save it with `np-x completions powershell | Set-Content -Encoding utf8 ./np-completion.ps1`, inspect it, then run `. ./np-completion.ps1`. For Elvish, add the output of `np-x completions elvish` to your interactive `rc.elv`. Installation never enables these scripts automatically.

## Inspect a project before changing it

Run the following commands in your project. Add `--json` to a query for one document on stdout with a `schemaVersion`.

1. Compare installed and locked versions with `np-x list`. Trace local dependency chains, version sources and conflicts with `np-x why lodash`. Preview production dependencies with `np-x install --only=prod --dry-run`. Preview and install share field selection, override rules and explicit npm lock resolution. Preview never contacts a registry, installs packages or runs scripts. The report marks download, cache reuse, lock changes, script approval and final placement as unknown when local evidence cannot determine them; they still require resolution or installation.
2. Preview `np-x update --package=lodash --dry-run`, then omit `--dry-run` to update that direct dependency within its declared range. Repeat `--package` for multiple unambiguous registry dependencies. Without `--package`, `update` still removes and reinstalls dependencies.
3. Run `np-x doctor` to check for conflicting locks, broken links, unfinished installs and cross-volume copies. If you see `.np-lock-write`, wait for other installs to finish and retry. Inspect and remove a stale guard directory only after confirming that the writer was interrupted and no installer is running. Use `np-x migrate --dry-run` to review direct dependencies in npm locks and pnpm settings without converting or deleting files. Use `np-x config list` or `np-x config get registry` for non-sensitive settings. Registry output shows only the scheme, host and port.
4. Use `np-x cache status` to check sizes by layer, including quarantined and staging files. Allocated blocks can be shared and do not indicate reclaimable space. `np-x cache verify` checks archive digests and compares shared raw trees file by file. This can take time and does not authenticate the source. `np-x cache clean --dry-run` only previews cleanup and keeps all caches.
5. Only explicit `np-x ping` and `np-x view lodash@^4` queries contact a registry. Pass `--offline` to `view` to use local metadata only and fail on a miss.

Define `catalog` or `catalogs` in `pnpm-workspace.yaml` or the root manifest’s `pnpm` field. For example, set `catalog: { lodash: "^4" }` and declare `"lodash": "catalog:"`. Use `catalog:stable` for `catalogs.stable`. Installation preserves the reference, looks up the effective range in the lock and rejects missing or recursive entries.

Use `np-x install --workspace=web` to install one member. Repeat the selector or use `np-x install '--workspace=packages/*'`. A missing match fails instead of installing the root. `--ws` still selects all members.

## Choose np or np-x install

`np` is `np-x install` plus `--no-lockfile --dangerously-allow-all-scripts`; everything else behaves the same.

| Default behavior                | `np`                | `np-x install`                                               |
| ------------------------------- | ------------------- | ------------------------------------------------------------ |
| `np-lock.json`                  | not read or written | read and written                                             |
| Install scripts of dependencies | all run             | run only when approved in [`allowScripts`](allow-scripts.md) |

- The two added options count as command-line options: environment variables and config files (`np_lockfile`, `config.np.lockfile`, `npm_config_*`, `~/.nprc`, `.npmrc`, pnpm settings) cannot change them.
- To override them, pass `--lockfile` or `--frozen-lockfile`, or `--no-dangerously-allow-all-scripts`, on the command line.
- When an install script run by `np-x` calls `np` (including through `npm_execpath`), that call behaves as `np-x install` and does not get the two options.
