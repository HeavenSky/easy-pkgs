# Manage packages with np-x commands

**English** · [简体中文](../zh/docs/commands.md)

After you [install easy-np](install.md), use `np-x` to manage packages and review install scripts. Check what each command changes before running it: `update`, for example, removes `node_modules` before reinstalling.

## Find the command

| Command                                                  | Aliases         | What it does                                                                                                            |
| -------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `np` / `np-x install`                                    | `i`, `add`      | Installs dependencies; options are in [Choose what gets installed](install-options.md)                                  |
| `np-x uninstall`                                         | `remove`, `rm`  | Removes packages, the hoisted links nothing uses any more, and package versions nothing references                      |
| `np-x update`                                            | `up`, `upgrade` | Update selected declared dependencies; without `--package`, remove `node_modules` and reinstall                         |
| `np-x link`                                              | `ln`            | Links local folders; without arguments installs the current package and links it globally                               |
| `np-x fetch`                                             | none            | Only downloads and extracts the given packages: no dependencies, no scripts; git packages are not supported             |
| `np-x rebuild`                                           | none            | Reruns `preinstall`, `install` and `postinstall` of installed dependencies, dependencies first                          |
| `np-x approve-scripts`                                   | `approve`       | Adds dependencies to `allowScripts` in `package.json` so their install scripts run                                      |
| `np-x deny-scripts`                                      | `deny`          | Adds deny entries to `allowScripts` and removes allow entries of the same package                                       |
| `np-x prune`                                             | none            | Reclaims unused versions and can prune to selected dependency fields                                                    |
| `np-x completions`                                       | none            | Generate Bash, Zsh, Fish, PowerShell or Elvish completion scripts                                                       |
| `np-x list` / `why <package>` / `deps`                   | none            | Inspect installed dependencies, dependency chains or the local plan; `deps --only=prod` selects production dependencies |
| `np-x view <spec>` / `ping`                              | none            | Query a package version or check a registry; `view --offline` only reads local metadata                                 |
| `np-x doctor` / `config` / `cache` / `migrate --dry-run` | none            | Inspect project, settings, cache or migration candidates without modifying the installation                             |
| `np-x help <command>`                                    | none            | Shows the help of a command, same as `np-x <command> -h`                                                                |

- Use `-h, --help` for command help and `np-x -h` to list commands. `np -v` and `np-x -v` show their versions; read-only query commands such as `list` do not accept `-v`.
- In a workspace directory, `np`, `np-x uninstall` and `np-x update` use the project above it as the root and handle only that workspace, as npm 7+ does.
- In a workspace directory, `np-x approve-scripts`, `np-x deny-scripts` and `np-x prune` act on the whole project.

## Pass options to the other commands

| Command                                | Options                                                                                                                                                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `np-x uninstall <pkg>[@<version>] ...` | `-g, --global`; `--prefix=<dir>`; `--ws, --workspaces`; `--write=<type>`: also remove from `<type>Dependencies`; the package is always removed from the four standard dependency fields                 |
| `np-x update`                          | `--package=<name>` updates only the declared dependency; add `--dry-run` to preview. Without `--package`, `--clean-only` only deletes `node_modules`; other install options are passed to the reinstall |
| `np-x link [<folder> ...]`             | `--prefix=<dir>`; install options written as `--name` or `--name=value` are passed to the install it runs                                                                                               |
| `np-x fetch <pkg> ...`                 | `-r, --registry`, proxy and certificate options, `--offline`, `--prefer-offline`, `--refresh-cache`, `--no-cache`                                                                                       |
| `np-x rebuild [<pkg>[@<range>] ...]`   | install options such as `--registry`, `--offline` and `--ignore-scripts` apply as well                                                                                                                  |
| `np-x approve-scripts <pkg> ...`       | `--all`: approve every unreviewed package; `--pending`: only list them; `--no-pin`: write only the name or the address without a commit                                                                 |
| `np-x deny-scripts <pkg> ...`          | `--all`: deny every unreviewed package                                                                                                                                                                  |
| `np-x prune`                           | `--only=<type>[,...]`, `--prod`, `--dry-run`                                                                                                                                                            |

## Prune to selected dependency fields

After editing `package.json`, run `np-x prune --prod --dry-run` to preview the links, bin entries and package versions that would be removed. Run `np-x prune --prod` to apply the cleanup across the project and all its workspaces.

`--prod` is shorthand for `--only=prod`, which selects `dependencies`. Use `--only=prod,optional` to also select `optionalDependencies`. Packages still needed by the selected dependency tree keep their installed versions. Top-level package directories on disk are kept. To reinstall and resolve newer versions within the declared ranges, use `np-x update --prod`.
