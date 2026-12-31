# 配置 Easy Graph

[English](../../docs/setup.md) · **简体中文**

在 VS Code 1.101 或更高版本中配置 Easy Graph 时，按需选择下面的步骤。从扩展市场安装请看[快速开始](../README.md#快速开始)。

## 安装本地构建的扩展

想试用还没发布的改动，请在仓库的 `packages/easy-graph` 目录下使用 Node.js 24 和 pnpm。

1. 按锁文件安装依赖：

    ```sh
    pnpm install --frozen-lockfile
    ```

2. 构建扩展，在输出的 `artifact:` 一行找到 VSIX 文件路径。

    ```sh
    pnpm run package
    ```

3. 在扩展视图里打开“更多操作”菜单，选择从 VSIX 安装（**Install from VSIX...**），选中上一步生成的文件。安装后，在已安装的扩展中查找 Easy Graph。

## 沿用 Git Graph 的设置

Easy Graph 有独立的设置，修改它们不会影响 Git Graph 或 Git Graph 2。

1. 打开 `settings.json`，复制要保留的 Git Graph 设置，把副本的前缀从 `git-graph.` 改成 `easy-graph.`。
2. 在扩展详情页的 **Feature Contributions** 中核对可用的命令和设置。已经替换的设置见[切换前须知](../CHANGELOG.md#切换前须知)。

要调整签名、快进等 Git 行为，先检查 `easy-graph.builtin`。非空值只在 Easy Graph 中覆盖 Git 配置。没有指定或设为 `null` 的键沿用 Git 配置。设置这个对象会整体替换默认值，请把想保留的覆盖项一并写上。

想每次都在面板中打开提交图，把 `easy-graph.viewLocation` 设为 `panel`。提交图跟随 VS Code 显示语言。中文环境下使用简体中文，其他语言使用英文。

## 管理仓库

点击提交图右上角的**管理仓库**图标，或运行 **Easy Graph: 管理仓库...**。按名称或路径筛选仓库，勾选多项后直接点击弹窗右上角的操作按钮，也可以用每行的按钮单独操作。移除和禁用都不会删除磁盘文件。

- **禁用**保留仓库设置，后续扫描也会跳过该仓库。即使列表已空，也能选择**启用**来恢复。
- **移除**清除仓库的视图设置，下次扫描可能重新加入。
- **添加**可选择当前工作区内的文件夹。要在扫描时跳过自动生成的目录，可以在 `easy-graph.repoSearchExclude` 中添加 `**/.ai-ctx/cache` 这样的匹配规则。

## 配置 GitLab.com 头像

打开 `easy-graph.repository.commits.fetchAvatars` 后，可以在扩展宿主的启动环境中设置可选变量 `EASY_GRAPH_GITLAB_COM_TOKEN`，为 GitLab.com 头像查询提供认证。修改后请重启 VS Code。没有令牌时，扩展会尝试匿名查询，必要时改用 Gravatar。
