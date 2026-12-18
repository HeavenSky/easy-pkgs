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

## Choose np or np-x install

`np` is `np-x install` plus `--no-lockfile --dangerously-allow-all-scripts`; everything else behaves the same.

| Default behavior                | `np`                | `np-x install`                                               |
| ------------------------------- | ------------------- | ------------------------------------------------------------ |
| `np-lock.json`                  | not read or written | read and written                                             |
| Install scripts of dependencies | all run             | run only when approved in [`allowScripts`](allow-scripts.md) |

- The two added options count as command-line options: environment variables and config files (`np_lockfile`, `config.np.lockfile`, `npm_config_*`, `~/.nprc`, `.npmrc`, pnpm settings) cannot change them.
- To override them, pass `--lockfile` or `--frozen-lockfile`, or `--no-dangerously-allow-all-scripts`, on the command line.
- When an install script run by `np-x` calls `np` (including through `npm_execpath`), that call behaves as `np-x install` and does not get the two options.
