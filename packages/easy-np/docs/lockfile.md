# Lock versions with np-lock.json

**English** · [简体中文](../zh/docs/lockfile.md)

`np-lock.json` makes installs reproducible, including CI runs that must not drift; use `np-x install`, because `np` turns the lockfile off ([Choose np or np-x install](install.md#choose-np-or-np-x-install)).

## Lock a project in CI

If the project has another package manager's lockfile but no `np-lock.json`, this install does not create one; see [What np-lock.json records](#what-np-lockjson-records).

1. Install once with `np-x install`, which has the lockfile on by default. You should see: the output ending with `np np-lock.json updated`, and `np-lock.json` in the project root.
2. Commit `np-lock.json` together with `package.json`.
3. In CI install only from the lockfile: `np-x install --frozen-lockfile`. You should see: any dependency without an entry fails with `<pkg> is not in np-lock.json, run np-x install to update it`.

## Use the lockfile options

| Option                        | Meaning                                                                                                                                  |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--lockfile`, `--no-lockfile` | Read and write `np-lock.json` or not; on by default, `np` always adds `--no-lockfile`                                                    |
| `--frozen-lockfile`           | Install only from `np-lock.json`, fail on a missing entry, never write back; cannot be combined with package names                       |
| `--from-package-lock=<file>`  | Install the versions locked in a `package-lock.json` or `npm-shrinkwrap.json` (lockfileVersion >= 2), ignoring its optional dependencies |

## What np-lock.json records

- After a successful install, `np-lock.json` is written to the project root (the workspace root in a workspace project) and records the version each dependency declaration (`name@spec`) resolved to; the next install reuses it.
- easy-npd reads and writes the same file.
- Whether the lockfile is on is decided by the first of these that is set: `--lockfile` / `--no-lockfile` > `--frozen-lockfile` (counts as on) > `np_lockfile` > `config.np.lockfile` > `lockfile` and `package-lock` from pnpm and `.npmrc` > on. The `--no-lockfile` that `np` adds counts as a command-line option.
- A full install keeps only the entries it used.
- Partial installs only add entries: installs with `<pkg>`, run inside a workspace directory, run with `--workspaces`/`--only`/`--omit`, or that skip non-standard fields.
- When an installed version differs from the locked one, easy-np replaces it with the locked version; `np-x update` ignores the locked versions, resolves the ranges again and writes the result back.
- `np <pkg>` records the declaration it saves into `package.json`; a tag, `*`, or no version on the command line is resolved again on every install.
- When the project already has another package manager's lockfile and no `np-lock.json`, no `np-lock.json` is created.
- When the project has an `npm-shrinkwrap.json` or `package-lock.json` and `np-lock.json` is not read (it is missing, or the lockfile is off, which includes `np`), the install warns that the npm lockfile is not used and suggests `--from-package-lock`.
- When `np-lock.json` and another package manager's lockfile both exist, the install warns that they are updated separately and may drift apart.
- With `--from-package-lock` or `-g`, `np-lock.json` is neither read nor written.
- Git dependencies are locked to a commit, tarball URL dependencies to a sha512 integrity; local folder dependencies are not locked.

## Migrate authenticated dependency URLs

Dependency declarations accept URLs without embedded credentials. To migrate an existing project, move authentication out of the URLs before regenerating its lockfile.

1. For private registries and direct HTTPS tarballs, use a stable address and configure credentials in a private `.npmrc`. Scope the setting to the source host and path, for example `//registry.example.com/team/:_authToken=<token>`. For a private Git dependency, use an HTTPS URL with Git's credential helper, or use SSH.
2. Replace a signed URL in a dependency declaration with a registry package specifier or a stable authenticated endpoint. If a registry returns a signed archive URL, the installer fetches a fresh URL from the configured registry when it needs to download the archive and verifies the archive against the locked digest. Offline installs can use a verified local copy.
3. If the installer reports `np-lock.json contains legacy URL credentials`, rotate any previously shared credentials and remove the affected entries from your local lockfile. Run `np-x install` online without `--frozen-lockfile`, then review and commit the regenerated lockfile.

## Install from an npm package-lock.json

`--from-package-lock=<file>` installs the versions an npm `package-lock.json` or `npm-shrinkwrap.json` locked, which helps when you move a project from npm.

- The file must have lockfileVersion 2 or later (npm 7+); an older file fails with a hint to regenerate it with npm 7 or later. easy-np ignores the optional dependencies it lists.
- In a workspace project it reads npm's workspace lockfile, and each workspace gets the versions locked there.
- If the file cannot be loaded, the install exits with an error instead of resolving from the network.
