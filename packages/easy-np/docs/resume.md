# Resume a failed install

**English** · [简体中文](../zh/docs/resume.md)

After fixing the cause of an interrupted install, rerun the original command without deleting `node_modules`. Both entry points support resuming, including workspaces and multi-package global installs.

## Continue after a failure

1. Read the summary at the end of the failed run. You should see: `✖ Install finished with <n> failed package(s)`, the list of failed packages, and exit code 1.
2. Fix the cause, for example the network or a missing build tool.
3. Rerun the original command with the same flags. If you used `np-x install`, don't switch to `np`: it changes the lockfile and script policy. Look for `[np:resume] continued <n> package(s) left unfinished by the previous run`. Add `--detail` for a per-package list.

## What happens on a failure

- One failed package (download, sub-dependency or script) does not stop the install: the other packages are installed, and the end of the run lists every failed package.
- When any dependency failed, the root package's own lifecycle scripts are skipped and run after the next successful install.
- The next run reuses intact packages and skips dependency script stages recorded as complete. If a process stops after a script takes effect but before the installer records completion, that script may run again. Check any external changes before retrying.
- A failed optional dependency, or a failure in its sub-dependencies, only skips that optional dependency, as in npm (when a script of one of its sub-dependencies fails, the already linked optional dependency is removed again); the end of the run lists them with the `np-x rebuild <pkg>` command to rerun their scripts.
- The installer stores package origins, dependency edges and script stages in `node_modules/.np/state.db`, without adding tracking fields to dependency manifests. Binary mirrors can still change download URLs in the project copy. If the disk fills up, free space, keep the database and its journal together, then retry the original command.
- Each package progresses through `deps`, `preinstall`, `install`, `postinstall` and `finish`. A successful run clears the stage markers.
- After you switch Node.js versions, run `np-x rebuild` to recompile native modules; an ordinary failure or interruption does not need a rebuild.
