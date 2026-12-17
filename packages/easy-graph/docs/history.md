# Edit commits in Easy Graph

**English** · [简体中文](../zh/docs/history.md)

With a repository [open in the graph](../README.md#get-started), you can select a range of commits, check which actions apply and finish an interrupted operation. Rebase, squash and drop rewrite history. Check the current branch and coordinate with anyone who depends on it first.

## Select several commits

The context menu depends on the commits you select.

1. Use **Filter Messages** to search beyond the commits already loaded. Narrow the results with **Authors** or **Paths**.
2. Ctrl-click (Cmd-click on macOS) to select individual commits or Shift-click to select a range.
3. Right-click the selection and review the available actions before confirming one.

If **Squash Selected Commits** is missing, select a continuous chain ending at HEAD. Each commit must have exactly one parent. Batch cherry-pick and revert also require single-parent commits; handle merge commits individually to choose a parent. Drop is available only when every selected commit can be dropped.

## Reorder commits

For linear history, use the graph's todo editor. For a range that includes merges, use the terminal action offered by the preview.

1. Choose **Rebase...** and select **Interactive Rebase (Todo Editor)** to preview the range.
2. For a linear range, drag commits into order and review the action for each. To fold a `fixup!` commit into its target, enable **Autosquash** in the Rebase dialog.
3. If the preview detects merges, choose **Open Git Rebase in Terminal** to use Git's interactive editor with `--rebase-merges` instead.

## Finish a stopped operation

The banner above the graph shows what Git is waiting for during a rebase, merge, cherry-pick or revert.

1. Resolve conflicts and stage the changes you want to keep.
2. Choose **Continue** for the current operation. If another conflict appears, resolve it before continuing again.

To abandon the operation, choose **Abort**. **Skip Commit** discards the current commit's changes and continues with the next commit. It is not available during a merge.
