# 安装与选择入口

[English](../../docs/install.md) · **简体中文**

全局安装一次就同时得到 `np` 与 `np-x`；需要 Node.js >= 14.19.3 与 npm。最短路径见 README 的[开始使用](../README.md#开始使用)。

## 安装本包

1. 全局安装：`npm i -g easy-np`。应看到：`np -v` 打印 `np v<version>`。
2. 需要编译原生模块时，另外安装 Python 3 与 C/C++ 编译工具链。node-gyp 不随包安装，见[在老版本 Node.js 上运行与编译原生模块](node-versions.md)。

安装尚未发布的代码：

1. 克隆仓库：`git clone https://github.com/HeavenSky/easy-pkgs.git`。
2. 在 `packages/easy-np` 下执行 `npm run build && npm pack --ignore-scripts`。应看到：该目录下生成 `easy-np-<version>.tgz`。
3. 在同一目录用 POSIX shell 全局安装刚生成的包：`npm i -g "./easy-np-$(node -p "require('./package.json').version").tgz"`。用 `np-x -v` 核对版本号。

## 避免 np 命令重名

发布工具 [`np`](https://www.npmjs.com/package/np) 也提供 `np` 命令。遇到 `EEXIST`，先用 `npm ls -g --depth=0` 确认哪个全局包占用了这个命令。要保留两种工具，可以用 `npm i -D easy-np` 把安装器装到项目中，再运行 `npx np-x`。只有确实想替换已有命令时才用 `--force`。

## 开启 Bash 或 Zsh 补全

在 Bash 3.2 或 Zsh 5.x 中，用 `np-x` 为 `np` 和 `np-x` 同时开启 Tab 补全。安装包不会改动 Shell 启动文件。

1. 先运行 `np-x completions bash` 查看脚本。用 Zsh 时把 `bash` 换成 `zsh`。
2. 在当前 Shell 加载脚本。Bash 用 `source <(np-x completions bash)`。Zsh 先运行 `autoload -Uz compinit && compinit`（已初始化则跳过），再运行 `source <(np-x completions zsh)`。
3. 输入 `np-x ins` 后按 Tab，应补成 `install`。简写入口的 `np ins` 只补包名。命令和选项直接在 Shell 中补全，包名和版本只查当前目录的清单、锁和已安装依赖，不联网，不运行项目脚本。文件过大或缺少可靠数据时可能没有候选。

升级后重新加载脚本。要停用补全，Bash 用 `complete -r np np-x`，Zsh 用 `compdef -d np np-x`。如果手动添加过启动命令，也要移除那一行。

Fish、PowerShell 和 Elvish 也可以生成脚本。先检查输出，再按需加载：Fish 用 `np-x completions fish | source`；PowerShell 用 `np-x completions powershell | Set-Content -Encoding utf8 ./np-completion.ps1` 保存，检查后执行 `. ./np-completion.ps1`；Elvish 把 `np-x completions elvish` 的输出加入交互式 `rc.elv`。这些脚本不会随安装自动启用。

## 先检查，再改动项目

在项目目录中运行下列命令。查询可以加 `--json`，标准输出只返回一个带 `schemaVersion` 的文档。

1. 用 `np-x list` 对照实际版本与锁定版本，`np-x why lodash` 查看引入链、版本依据和冲突。用 `np-x install --only=prod --dry-run` 预览生产依赖。预览和安装共用字段筛选、覆盖规则及显式 npm 锁解析器。预览不联网、不装包、不执行脚本；本地证据不足时，报告将下载、缓存复用、锁变化、脚本审批和最终布局标为未知；这些结果仍需解析或安装时确认。
2. 用 `np-x update --package=lodash --dry-run` 预览，去掉 `--dry-run` 后仅在声明范围内更新这个直接依赖。可重复传 `--package`，仅支持无歧义的 registry 依赖。原有不带 `--package` 的 `update` 仍会清理并重装。
3. 用 `np-x doctor` 检查锁冲突、损坏的链接、未完成的安装和跨卷复制。如果提示 `.np-lock-write`，请先等其他安装结束再重试。只有确认写入已中断且没有安装进程时，才检查并移除残留的写锁目录。用 `np-x migrate --dry-run` 逐项检查 npm 锁中的直接依赖和 pnpm 配置，不转换或删除文件。用 `np-x config list` 或 `np-x config get registry` 查看非敏感配置。源地址只显示协议、主机和端口。
4. 用 `np-x cache status` 查看各层大小、隔离和暂存文件占用。分配的磁盘块可能共享，不能当作可回收空间。`np-x cache verify` 校验归档摘要并逐文件对比共享原始树，可能耗时较长，不验证来源真实性。`np-x cache clean --dry-run` 只预览，不删除缓存。
5. 只有显式运行 `np-x ping` 或 `np-x view lodash@^4` 才会查询源。给 `view` 加 `--offline` 只读本地元数据，缺失时会报错。

`pnpm-workspace.yaml` 或根清单的 `pnpm` 字段可定义 `catalog` 和 `catalogs`。例如用 `catalog: { lodash: "^4" }` 定义范围，依赖声明写 `"lodash": "catalog:"`；用 `catalog:stable` 引用 `catalogs.stable`。安装保留原引用，按实际范围查锁，缺少条目或循环引用会报错。

用 `np-x install --workspace=web` 只安装指定成员，也可以重复指定或使用 `np-x install '--workspace=packages/*'`。没有匹配项时停止，不退回根目录。`--ws` 仍表示全部成员。

## 选择 np 还是 np-x install

`np` 就是 `np-x install` 加上 `--no-lockfile --dangerously-allow-all-scripts`，其余行为完全相同。

| 默认行为       | `np`     | `np-x install`                                       |
| -------------- | -------- | ---------------------------------------------------- |
| `np-lock.json` | 不读写   | 读写                                                 |
| 依赖的安装脚本 | 全部执行 | 只执行在 [`allowScripts`](allow-scripts.md) 中放行的 |

- 补上的两个参数视同命令行参数：环境变量与配置文件（`np_lockfile`、`config.np.lockfile`、`npm_config_*`、`~/.nprc`、`.npmrc`、pnpm 设置）都改变不了它们。
- 要覆盖它们，在命令行传 `--lockfile` 或 `--frozen-lockfile`，或者 `--no-dangerously-allow-all-scripts`。
- 在 `np-x` 执行的安装脚本里再调用 `np`（含经 `npm_execpath` 调用）时，按 `np-x install` 处理，不补上这两个参数。
