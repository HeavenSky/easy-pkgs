# Easy Graph

[English](../README.md) · **简体中文**

扩展详情页与市场页只显示英文版 README。

在 VS Code 的同一张提交图里查看 Git 历史、逐个评审文件并执行 Git 操作。提交图支持简体中文和英文，跟随 VS Code 的显示语言。

[![VS Marketplace](https://vsmarketplacebadges.dev/version-short/heavensky.easy-graph.svg?label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=heavensky.easy-graph)
[![Installs](https://vsmarketplacebadges.dev/installs-short/heavensky.easy-graph.svg)](https://marketplace.visualstudio.com/items?itemName=heavensky.easy-graph)

要把一处修复带到另一个分支时，在图上找到提交、核对改动的文件，直接执行 cherry-pick。不用把提交哈希复制到终端，也不用在日志和差异比较工具之间来回切换。

![不同颜色的线条标出分支走向，下方列出所选提交改动的文件](../media/screenshots/graph.png)

## 快速开始

用 VS Code 1.101 或更高版本打开一个至少有一次提交的 Git 仓库。

1. 安装 [Easy Graph](https://marketplace.visualstudio.com/items?itemName=heavensky.easy-graph)。它可以和 Git Graph、Git Graph 2 共存。
2. 在命令面板里运行 **Easy Graph: 查看 Easy Graph（git log）**，提交图会显示分支和提交。
3. 选中提交，点击**在 VS Code 中查看全部更改**，在同一个编辑器中对比所有文件的差异。右键单击提交可查看 Git 操作。

## 在提交图里处理改动

- 从右上角工具栏[管理仓库](./docs/setup.md#管理仓库)。**重新扫描工作区**会查找已初始化的子模块和 `easy-graph.repositories` 中列出的仓库。批量禁用临时仓库后，后续扫描会跳过它们，仓库设置仍会保留。
- 分次评审大提交。在提交详情中点击**开始评审**，逐个打开文件差异即可记录进度。右键单击文件可调整评审状态。下次在命令面板运行 **Easy Graph: 恢复工作区内指定的代码评审...** 即可继续。
- 查找改过某个文件的提交。在资源管理器里右键单击文件，选择**在 Easy Graph 中按此路径筛选**，再按作者或提交信息缩小范围。
- 一次应用多处修复。选中多个各自只有一个父提交的提交，一起执行 cherry-pick 或 revert。
- 调整线性历史的提交顺序。在交互式 rebase 编辑器中拖动提交即可。如果所选范围包含合并提交，图上会提示改用 Git 的终端编辑器，以保留合并关系。

想边写代码边看历史，可以运行 **Easy Graph: 在面板中查看 Easy Graph**，在面板中另开一个提交图。面板标签默认隐藏。

## 不适用的场景

如果只想浏览历史，可以用 VS Code 内置的源代码管理图。如果想用上游扩展，请安装 [Git Graph 2](https://marketplace.visualstudio.com/items?itemName=hansu.git-graph-2)。

## 延伸阅读

[配置 Easy Graph](./docs/setup.md) · [编辑提交与处理冲突](./docs/history.md) · [更新日志](./CHANGELOG.md)

## 许可证

[MIT](../LICENSE.txt)
