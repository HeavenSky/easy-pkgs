# 安装 npd 并选择入口

[English](../../docs/install.md) · **简体中文**

安装 easy-npd 需要 Node.js 14.19.3 或更高版本和 npm。用 `npd-x install` 可以先审核依赖脚本，`npd` 则默认全部执行。
最短路径见[快速开始](../README.md#快速开始)，本页讲完整的安装步骤。

## 安装命令

1. 运行 `npm i -g easy-npd`。预期：`npd -v` 输出 `npd v<version>`，`npd-x -v` 输出 `npd-x v<version>`。
2. 遇到 `EEXIST`，先用 `npm ls -g --depth=0` 检查是否有其他全局包（例如 [`npd`](https://www.npmjs.com/package/npd)）占用了命令。想保留原命令，可以用 `npm i -D easy-npd` 把安装器装到项目中，再运行 `npx npd-x`。只有确实想替换已有命令时才用 `--force`。

编译原生模块还需要 Python 3 与 C/C++ 编译工具链；npd 不自带 node-gyp，见[在旧版 Node.js 上运行与编译原生模块](node-versions.md)。

### 安装未发布的代码

1. 在本仓库的 `packages/easy-npd` 下运行 `npm run build && npm pack --ignore-scripts`。预期：生成 `easy-npd-<version>.tgz`。
2. 在同一目录用 POSIX shell 全局安装刚生成的包：`npm i -g "./easy-npd-$(node -p "require('./package.json').version").tgz"`。用 `npd-x -v` 核对版本号。

## 开启 Bash 或 Zsh 补全

在 Bash 3.2 或 Zsh 5.x 中，用 `npd-x` 为 `npd` 和 `npd-x` 同时开启 Tab 补全。安装包不会改动 Shell 启动文件。

1. 先运行 `npd-x completions bash` 查看脚本。用 Zsh 时把 `bash` 换成 `zsh`。
2. 在当前 Shell 加载脚本。Bash 用 `source <(npd-x completions bash)`。Zsh 先运行 `autoload -Uz compinit && compinit`（已初始化则跳过），再运行 `source <(npd-x completions zsh)`。
3. 输入 `npd-x ins` 后按 Tab，应补成 `install`。简写入口的 `npd ins` 只补包名。命令和选项直接在 Shell 中补全，包名和版本只查当前目录的清单、锁和已安装依赖，不联网，不运行项目脚本。文件过大或缺少可靠数据时可能没有候选。

升级后重新加载脚本。要停用补全，Bash 用 `complete -r npd npd-x`，Zsh 用 `compdef -d npd npd-x`。如果手动添加过启动命令，也要移除那一行。

Fish、PowerShell 和 Elvish 也可以生成脚本。先检查输出，再按需加载：Fish 用 `npd-x completions fish | source`；PowerShell 用 `npd-x completions powershell | Set-Content -Encoding utf8 ./npd-completion.ps1` 保存，检查后执行 `. ./npd-completion.ps1`；Elvish 把 `npd-x completions elvish` 的输出加入交互式 `rc.elv`。这些脚本不会随安装自动启用。

## 先检查，再改动项目

在项目目录中运行下列命令。查询可以加 `--json`，标准输出只返回一个带 `schemaVersion` 的文档。

1. 用 `npd-x list` 对照实际版本与锁定版本，`npd-x why lodash` 查看引入链、版本依据和冲突。用 `npd-x install --only=prod --dry-run` 预览生产依赖。预览和安装共用字段筛选、覆盖规则及显式 npm 锁解析器。预览不联网、不装包、不执行脚本；本地证据不足时，报告将下载、缓存复用、锁变化、脚本审批和最终布局标为未知；这些结果仍需解析或安装时确认。
2. 用 `npd-x update --package=lodash --dry-run` 预览，去掉 `--dry-run` 后仅在声明范围内更新这个直接依赖。可重复传 `--package`，仅支持无歧义的 registry 依赖。原有不带 `--package` 的 `update` 仍会清理并重装。
3. 用 `npd-x doctor` 检查锁冲突、损坏的链接、未完成的安装和跨卷复制。如果提示 `.np-lock-write`，请先等其他安装结束再重试。只有确认写入已中断且没有安装进程时，才检查并移除残留的写锁目录。用 `npd-x migrate --dry-run` 逐项检查 npm 锁中的直接依赖和 pnpm 配置，不转换或删除文件。用 `npd-x config list` 或 `npd-x config get registry` 查看非敏感配置。源地址只显示协议、主机和端口。
4. 用 `npd-x cache status` 查看各层大小、隔离和暂存文件占用。分配的磁盘块可能共享，不能当作可回收空间。`npd-x cache verify` 校验归档摘要并逐文件对比共享原始树，可能耗时较长，不验证来源真实性。`npd-x cache clean --dry-run` 只预览，不删除缓存。
5. 只有显式运行 `npd-x ping` 或 `npd-x view lodash@^4` 才会查询源。给 `view` 加 `--offline` 只读本地元数据，缺失时会报错。

`pnpm-workspace.yaml` 或根清单的 `pnpm` 字段可定义 `catalog` 和 `catalogs`。例如用 `catalog: { lodash: "^4" }` 定义范围，依赖声明写 `"lodash": "catalog:"`；用 `catalog:stable` 引用 `catalogs.stable`。安装保留原引用，按实际范围查锁，缺少条目或循环引用会报错。

`npd-x` 只处理根项目。要安装单个成员，请在干净副本中使用 `np-x install --workspace=web`。

## 选择 npd 还是 npd-x install

**`npd` 就是 `npd-x install` 加上 `--no-lockfile --dangerously-allow-all-scripts`**，其余行为完全相同，同样读取 `.npmrc` 与 pnpm 设置。

| 默认行为       | `npd`    | `npd-x install`                                        |
| -------------- | -------- | ------------------------------------------------------ |
| `np-lock.json` | 不读写   | 读写，见[用 np-lock.json 锁定版本](lockfile.md)        |
| 依赖的安装脚本 | 全部执行 | 放行后才执行，见[放行依赖的安装脚本](allow-scripts.md) |

- 这两个参数视同命令行参数：环境变量与配置文件（`np_lockfile`、`config.np.lockfile`、`npm_config_*`、`~/.nprc`、`.npmrc`、pnpm 设置）都改不了它们。
- 要覆盖它们，在命令行传 `--lockfile` / `--frozen-lockfile` 或 `--no-dangerously-allow-all-scripts`。
- `npd-x` 执行的安装脚本里再调用 `npd`（含经由 `npm_execpath`）时，这次调用按 `npd-x install` 处理，不补上这两个参数。

## 按任务找命令

| 命令                                                      | 别名            | 作用                                                                  |
| --------------------------------------------------------- | --------------- | --------------------------------------------------------------------- |
| `npd` / `npd-x install`                                   | `i`、`add`      | 安装依赖，见[安装包](install-packages.md)                             |
| `npd-x uninstall`                                         | `remove`、`rm`  | 卸载包，并清掉没人用的提升链接和没有链接指向的版本目录                |
| `npd-x update`                                            | `up`、`upgrade` | 定向更新已声明依赖；不指定 `--package` 时删除 `node_modules` 并重装   |
| `npd-x link`                                              | `ln`            | 链接本地目录；不带参数时把当前包安装并链接到全局                      |
| `npd-x fetch`                                             | 无              | 只下载并解压包，不装依赖，不执行脚本；不支持 git 包                   |
| `npd-x rebuild`                                           | 无              | 重跑已安装依赖的 preinstall / install / postinstall                   |
| `npd-x approve-scripts`                                   | `approve`       | 把依赖写进 `package.json` 的 `allowScripts`，放行其安装脚本           |
| `npd-x deny-scripts`                                      | `deny`          | 在 `allowScripts` 中写入拒绝条目，并删除同一包已有的放行条目          |
| `npd-x prune`                                             | 无              | 回收无人引用的版本，也可按所选依赖字段清理                            |
| `npd-x completions`                                       | 无              | 为 Bash、Zsh、Fish、PowerShell 或 Elvish 生成补全脚本                 |
| `npd-x list` / `why <package>` / `deps`                   | 无              | 检查已安装依赖、引入链或本地依赖计划；`deps --only=prod` 筛选生产依赖 |
| `npd-x view <spec>` / `ping`                              | 无              | 查询包版本或检测源；`view --offline` 仅读本地元数据                   |
| `npd-x doctor` / `config` / `cache` / `migrate --dry-run` | 无              | 检查项目、配置、缓存或迁移候选，不修改安装                            |
| `npd-x help <command>`                                    | 无              | 显示子命令的帮助，同 `npd-x <command> -h`                             |

- 用 `-h, --help` 查看命令帮助，`npd-x -h` 列出全部子命令。`npd -v` 和 `npd-x -v` 显示各自版本；`list` 等只读查询命令不接受 `-v`。
- 安装以外各命令的参数见[管理已安装的包](manage-packages.md)。
- npd 不支持 npm workspaces：根 `package.json` 有 `workspaces` 时告警，并只安装根目录的依赖；需要 workspaces 时用 [easy-np](../../../easy-np/zh/README.md)。
