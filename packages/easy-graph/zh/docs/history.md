# 在 Easy Graph 中编辑提交

[English](../../docs/history.md) · **简体中文**

[打开仓库的提交图](../README.md#快速开始)后，可以选择一组提交、查看可用操作，或完成中断的操作。rebase、squash 和 drop 会改写历史。开始前先核对当前分支，并与依赖这个分支的协作者确认。

## 选择多个提交

右键菜单里有哪些操作，取决于选中了哪些提交。

1. 用 **Filter Messages** 搜索提交信息，范围不限于已加载的提交。再用 **Authors** 或 **Paths** 缩小范围。
2. 按住 Ctrl（macOS 上用 Cmd）逐个单击提交，或按住 Shift 单击来选择一段连续的提交。
3. 右键单击选中的提交，核对可用操作后再确认。

如果看不到 **Squash Selected Commits**，请从 HEAD 开始向前连续选择提交，每个提交都必须恰好有一个父提交。批量执行 cherry-pick 或 revert 也有单个父提交的限制，合并提交要单独处理，以便选择父提交。只有选中的每个提交都允许丢弃时，才能批量执行 drop。

## 调整提交顺序

线性历史可以直接在图里编辑。如果这段历史包含合并提交，请使用预览时提供的终端入口。

1. 选择 **Rebase...**，再选 **Interactive Rebase (Todo Editor)**，预览要改写的范围。
2. 如果是线性历史，拖动提交调整顺序，逐项核对操作。要把 `fixup!` 提交并入目标提交，请在 Rebase 对话框里勾选 **Autosquash**。
3. 如果预览时检测到合并提交，选择 **Open Git Rebase in Terminal**，改用 Git 的交互式编辑器。此入口会加上 `--rebase-merges`。

## 完成中断的操作

rebase、merge、cherry-pick 或 revert 中断时，提交图上方的横幅会显示当前操作。

1. 解决冲突，暂存要保留的改动。
2. 选择当前操作的 **Continue** 按钮。如果再次遇到冲突，解决后再继续。

要放弃整个操作，选择 **Abort**。选择 **Skip Commit** 会丢弃当前提交的改动，再处理下一个提交。合并时没有这个选项。
