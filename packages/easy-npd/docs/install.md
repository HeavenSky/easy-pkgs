# Install npd and pick an entry point

**English** · [简体中文](../zh/docs/install.md)

Install easy-npd with Node.js 14.19.3 or later and npm. Use `npd-x install` to review dependency scripts, or `npd` to run them all by default.
The shortest path is the [quick start](../README.md#get-started); this page covers the full install.

## Install the commands

1. Run `npm i -g easy-npd`. Expected: `npd -v` prints `npd v<version>` and `npd-x -v` prints `npd-x v<version>`.
2. If npm reports `EEXIST`, use `npm ls -g --depth=0` to check whether another global package such as [`npd`](https://www.npmjs.com/package/npd) owns the command. To keep it, install easy-npd locally with `npm i -D easy-npd` and run `npx npd-x` in your project. Use `--force` only if you intend to replace the existing command.

Compiling native modules also needs Python 3 and a C/C++ toolchain; npd does not ship node-gyp, see [Run on older Node.js and build native modules](node-versions.md).

### Install unreleased code

1. In `packages/easy-npd` of this repository, run `npm run build && npm pack --ignore-scripts`. Expected: an `easy-npd-<version>.tgz` file appears.
2. Install the archive from that directory in a POSIX shell: `npm i -g "./easy-npd-$(node -p "require('./package.json').version").tgz"`. Verify the version with `npd-x -v`.

## Enable Bash or Zsh completion

Use `npd-x` to enable Tab completion for both `npd` and `npd-x` in Bash 3.2 or Zsh 5.x. Installing the package never edits your shell startup files.

1. Inspect the script with `npd-x completions bash`. For Zsh, replace `bash` with `zsh`.
2. Load it in your current shell. In Bash, run `source <(npd-x completions bash)`. In Zsh, run `autoload -Uz compinit && compinit` if not already initialized, then `source <(npd-x completions zsh)`.
3. Type `npd-x ins` and press Tab to complete `install`. The short entry point `npd ins` completes package names only. Commands and flags complete in the shell. Names and versions come only from the current directory's manifest, lock and installed dependencies. Completion never contacts a registry or runs project scripts. Large files or missing evidence may leave the list empty.

Reload the script after upgrading. To disable completion, run `complete -r npd npd-x` in Bash or `compdef -d npd npd-x` in Zsh. Remove any startup line you added yourself.

Generate a script for Fish, PowerShell or Elvish if you use one of those shells. Review it before loading it. In Fish, run `npd-x completions fish | source`. In PowerShell, save it with `npd-x completions powershell | Set-Content -Encoding utf8 ./npd-completion.ps1`, inspect it, then run `. ./npd-completion.ps1`. For Elvish, add the output of `npd-x completions elvish` to your interactive `rc.elv`. Installation never enables these scripts automatically.

## Inspect a project before changing it

Run the following commands in your project. Add `--json` to a query for one document on stdout with a `schemaVersion`.

1. Compare installed and locked versions with `npd-x list`. Trace local dependency chains, version sources and conflicts with `npd-x why lodash`. Preview production dependencies with `npd-x install --only=prod --dry-run`. Preview and install share field selection, override rules and explicit npm lock resolution. Preview never contacts a registry, installs packages or runs scripts. The report marks download, cache reuse, lock changes, script approval and final placement as unknown when local evidence cannot determine them; they still require resolution or installation.
2. Preview `npd-x update --package=lodash --dry-run`, then omit `--dry-run` to update that direct dependency within its declared range. Repeat `--package` for multiple unambiguous registry dependencies. Without `--package`, `update` still removes and reinstalls dependencies.
3. Run `npd-x doctor` to check for conflicting locks, broken links, unfinished installs and cross-volume copies. If you see `.np-lock-write`, wait for other installs to finish and retry. Inspect and remove a stale guard directory only after confirming that the writer was interrupted and no installer is running. Use `npd-x migrate --dry-run` to review direct dependencies in npm locks and pnpm settings without converting or deleting files. Use `npd-x config list` or `npd-x config get registry` for non-sensitive settings. Registry output shows only the scheme, host and port.
4. Use `npd-x cache status` to check sizes by layer, including quarantined and staging files. Allocated blocks can be shared and do not indicate reclaimable space. `npd-x cache verify` checks archive digests and compares shared raw trees file by file. This can take time and does not authenticate the source. `npd-x cache clean --dry-run` only previews cleanup and keeps all caches.
5. Only explicit `npd-x ping` and `npd-x view lodash@^4` queries contact a registry. Pass `--offline` to `view` to use local metadata only and fail on a miss.

Define `catalog` or `catalogs` in `pnpm-workspace.yaml` or the root manifest’s `pnpm` field. For example, set `catalog: { lodash: "^4" }` and declare `"lodash": "catalog:"`. Use `catalog:stable` for `catalogs.stable`. Installation preserves the reference, looks up the effective range in the lock and rejects missing or recursive entries.

`npd-x` only handles the root project. For a single member, run `np-x install --workspace=web` in a clean copy.

## Choose npd or npd-x install

**`npd` is `npd-x install` with `--no-lockfile --dangerously-allow-all-scripts` added**; everything else, including reading `.npmrc` and pnpm settings, is the same.

| Default                    | `npd`               | `npd-x install`                                                                    |
| -------------------------- | ------------------- | ---------------------------------------------------------------------------------- |
| `np-lock.json`             | not read or written | read and written, see [Lock versions with np-lock.json](lockfile.md)               |
| Dependency install scripts | all run             | run only when approved, see [Approve dependency install scripts](allow-scripts.md) |

- The two added flags count as command-line flags: environment variables and configuration files (`np_lockfile`, `config.np.lockfile`, `npm_config_*`, `~/.nprc`, `.npmrc`, pnpm settings) cannot change them.
- To override them, pass `--lockfile` / `--frozen-lockfile` or `--no-dangerously-allow-all-scripts` on the command line.
- When an install script run by `npd-x` calls `npd` (including through `npm_execpath`), that call behaves as `npd-x install` and does not get the two flags.

## Find the command for a task

| Command                                                   | Aliases         | What it does                                                                                                            |
| --------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `npd` / `npd-x install`                                   | `i`, `add`      | Install dependencies, see [Install packages](install-packages.md)                                                       |
| `npd-x uninstall`                                         | `remove`, `rm`  | Remove packages, the hoisted links nothing uses and the version folders nothing links to                                |
| `npd-x update`                                            | `up`, `upgrade` | Update selected declared dependencies; without `--package`, remove `node_modules` and reinstall                         |
| `npd-x link`                                              | `ln`            | Link local folders; without arguments, install the current package and link it globally                                 |
| `npd-x fetch`                                             | none            | Only download and extract packages, without dependencies or scripts; git packages are not supported                     |
| `npd-x rebuild`                                           | none            | Rerun preinstall / install / postinstall of installed dependencies                                                      |
| `npd-x approve-scripts`                                   | `approve`       | Add dependencies to `allowScripts` in `package.json` so their install scripts run                                       |
| `npd-x deny-scripts`                                      | `deny`          | Add deny entries to `allowScripts` and remove existing allow entries of the same package                                |
| `npd-x prune`                                             | none            | Reclaims unused versions and can prune to selected dependency fields                                                    |
| `npd-x completions`                                       | none            | Generate Bash, Zsh, Fish, PowerShell or Elvish completion scripts                                                       |
| `npd-x list` / `why <package>` / `deps`                   | none            | Inspect installed dependencies, dependency chains or the local plan; `deps --only=prod` selects production dependencies |
| `npd-x view <spec>` / `ping`                              | none            | Query a package version or check a registry; `view --offline` only reads local metadata                                 |
| `npd-x doctor` / `config` / `cache` / `migrate --dry-run` | none            | Inspect project, settings, cache or migration candidates without modifying the installation                             |
| `npd-x help <command>`                                    | none            | Show the help of a subcommand, same as `npd-x <command> -h`                                                             |

- Use `-h, --help` for command help and `npd-x -h` to list commands. `npd -v` and `npd-x -v` show their versions; read-only query commands such as `list` do not accept `-v`.
- Options for every command other than install are listed in [Manage installed packages](manage-packages.md).
- npd does not support npm workspaces: with `workspaces` in the root `package.json` it warns and installs only the root dependencies; use [easy-np](../../easy-np/README.md) for workspaces.
