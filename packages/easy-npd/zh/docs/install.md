# 安装 npd 并选择入口

[English](../../docs/install.md) · **简体中文**

安装 easy-npd 需要 Node.js 14.19.3 或更高版本和 npm。用 `npd-x install` 可以先审核依赖脚本，`npd` 则默认全部执行。
最短路径见[快速开始](../README.md#快速开始)，本页讲完整的安装步骤。

## 安装命令

1. 运行 `npm i -g easy-npd`。预期：`npd -v` 输出 `npd v<version>`，`npd-x -v` 输出 `npd-x v<version>`。
2. 遇到 `EEXIST`，先用 `npm ls -g --depth=0` 检查是否有其他全局包（例如 [`npd`](https://www.npmjs.com/package/npd)）占用了命令。想保留原命令，可以用 `npm i -D easy-npd` 把安装器装到项目中，再运行 `npx npd-x`。只有确实想替换已有命令时才用 `--force`。

编译原生模块还需要 Python 3 与 C/C++ 编译工具链；npd 不自带 node-gyp，见[在旧版 Node.js 上运行与编译原生模块](node-versions.md)。

### 安装未发布的代码

1. 在本仓库的 `packages/easy-npd` 下运行 `npm pack`。预期：生成 `easy-npd-<version>.tgz`。
2. 在同一目录用 POSIX shell 全局安装刚生成的包：`npm i -g "./easy-npd-$(node -p "require('./package.json').version").tgz"`。用 `npd-x -v` 核对版本号。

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

| 命令                    | 别名            | 作用                                                         |
| ----------------------- | --------------- | ------------------------------------------------------------ |
| `npd` / `npd-x install` | `i`、`add`      | 安装依赖，见[安装包](install-packages.md)                    |
| `npd-x uninstall`       | `remove`、`rm`  | 卸载包，并清掉没人用的提升链接和没有链接指向的版本目录       |
| `npd-x update`          | `up`、`upgrade` | 删除 `node_modules` 后重装，忽略 `np-lock.json` 锁定的版本   |
| `npd-x link`            | `ln`            | 链接本地目录；不带参数时把当前包安装并链接到全局             |
| `npd-x fetch`           | 无              | 只下载并解压包，不装依赖，不执行脚本；不支持 git 包          |
| `npd-x rebuild`         | 无              | 重跑已安装依赖的 preinstall / install / postinstall          |
| `npd-x approve-scripts` | `approve`       | 把依赖写进 `package.json` 的 `allowScripts`，放行其安装脚本  |
| `npd-x deny-scripts`    | `deny`          | 在 `allowScripts` 中写入拒绝条目，并删除同一包已有的放行条目 |
| `npd-x prune`           | 无              | 回收无人引用的版本，也可按所选依赖字段清理                   |
| `npd-x help <command>`  | 无              | 显示子命令的帮助，同 `npd-x <command> -h`                    |

- 全部命令都支持 `-v, --version` 与 `-h, --help`；`npd-x -h` 列出全部子命令。
- 安装以外各命令的参数见[管理已安装的包](manage-packages.md)。
- npd 不支持 npm workspaces：根 `package.json` 有 `workspaces` 时告警，并只安装根目录的依赖；需要 workspaces 时用 [easy-np](../../../easy-np/zh/README.md)。
