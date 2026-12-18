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

| Command                 | Aliases         | What it does                                                                                        |
| ----------------------- | --------------- | --------------------------------------------------------------------------------------------------- |
| `npd` / `npd-x install` | `i`, `add`      | Install dependencies, see [Install packages](install-packages.md)                                   |
| `npd-x uninstall`       | `remove`, `rm`  | Remove packages, the hoisted links nothing uses and the version folders nothing links to            |
| `npd-x update`          | `up`, `upgrade` | Remove `node_modules` and reinstall, ignoring the versions locked in `np-lock.json`                 |
| `npd-x link`            | `ln`            | Link local folders; without arguments, install the current package and link it globally             |
| `npd-x fetch`           | none            | Only download and extract packages, without dependencies or scripts; git packages are not supported |
| `npd-x rebuild`         | none            | Rerun preinstall / install / postinstall of installed dependencies                                  |
| `npd-x approve-scripts` | `approve`       | Add dependencies to `allowScripts` in `package.json` so their install scripts run                   |
| `npd-x deny-scripts`    | `deny`          | Add deny entries to `allowScripts` and remove existing allow entries of the same package            |
| `npd-x prune`           | none            | Reclaims unused versions and can prune to selected dependency fields                                |
| `npd-x completions`     | none            | Generate Bash or Zsh completion scripts                                                             |
| `npd-x help <command>`  | none            | Show the help of a subcommand, same as `npd-x <command> -h`                                         |

- Every command accepts `-v, --version` and `-h, --help`; `npd-x -h` lists all subcommands.
- Options for every command other than install are listed in [Manage installed packages](manage-packages.md).
- npd does not support npm workspaces: with `workspaces` in the root `package.json` it warns and installs only the root dependencies; use [easy-np](../../easy-np/README.md) for workspaces.
