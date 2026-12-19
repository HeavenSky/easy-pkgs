# 用 np-x 子命令管理包

[English](../../docs/commands.md) · **简体中文**

[安装 easy-np](install.md) 后，用 `np-x` 管理包和审核安装脚本。执行前先核对命令会改动哪些文件，例如 `update` 会先删除 `node_modules` 再重装。

## 找到要用的命令

| 命令                                                     | 别名            | 作用                                                                  |
| -------------------------------------------------------- | --------------- | --------------------------------------------------------------------- |
| `np` / `np-x install`                                    | `i`、`add`      | 安装依赖；参数见[选择要安装的内容](install-options.md)                |
| `np-x uninstall`                                         | `remove`、`rm`  | 卸载包，清理没人用的提升链接，回收没人引用的包版本                    |
| `np-x update`                                            | `up`、`upgrade` | 定向更新已声明依赖；不指定 `--package` 时删除 `node_modules` 并重装   |
| `np-x link`                                              | `ln`            | 链接本地目录；不带参数时把当前包安装并链接到全局                      |
| `np-x fetch`                                             | 无              | 只下载并解压指定的包，不安装依赖，不执行脚本；不支持 git 包           |
| `np-x rebuild`                                           | 无              | 按依赖顺序重跑已安装依赖的 `preinstall`、`install` 与 `postinstall`   |
| `np-x approve-scripts`                                   | `approve`       | 把依赖写入 `package.json` 的 `allowScripts`，放行其安装脚本           |
| `np-x deny-scripts`                                      | `deny`          | 在 `allowScripts` 中写入拒绝条目，并删除同一包已有的放行条目          |
| `np-x prune`                                             | 无              | 回收无人引用的版本，也可按所选依赖字段清理                            |
| `np-x completions`                                       | 无              | 为 Bash、Zsh、Fish、PowerShell 或 Elvish 生成补全脚本                 |
| `np-x list` / `why <package>` / `deps`                   | 无              | 检查已安装依赖、引入链或本地依赖计划；`deps --only=prod` 筛选生产依赖 |
| `np-x view <spec>` / `ping`                              | 无              | 查询包版本或检测源；`view --offline` 仅读本地元数据                   |
| `np-x doctor` / `config` / `cache` / `migrate --dry-run` | 无              | 检查项目、配置、缓存或迁移候选，不修改安装                            |
| `np-x help <command>`                                    | 无              | 显示子命令的帮助，同 `np-x <command> -h`                              |

- 用 `-h, --help` 查看命令帮助，`np-x -h` 列出全部命令。`np -v` 和 `np-x -v` 显示各自版本；`list` 等只读查询命令不接受 `-v`。
- 在 workspace 目录中运行 `np`、`np-x uninstall`、`np-x update` 时以上层项目为根，只处理这个 workspace，与 npm 7+ 一致。
- 在 workspace 目录中运行 `np-x approve-scripts`、`np-x deny-scripts`、`np-x prune` 时作用于整个项目。

## 给其他命令传参数

| 命令                                   | 参数                                                                                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `np-x uninstall <pkg>[@<version>] ...` | `-g, --global`；`--prefix=<dir>`；`--ws, --workspaces`；`--write=<type>`：另外从 `<type>Dependencies` 删除；总会从四个标准依赖字段中移除该包    |
| `np-x update`                          | `--package=<name>` 只升级指定的已声明依赖，添加 `--dry-run` 可预览；不指定包时，`--clean-only` 只删除 `node_modules`，其余 install 参数传给重装 |
| `np-x link [<folder> ...]`             | `--prefix=<dir>`；写成 `--name` 或 `--name=value` 的 install 参数传给它执行的安装                                                               |
| `np-x fetch <pkg> ...`                 | `-r, --registry`、代理与证书参数、`--offline`、`--prefer-offline`、`--refresh-cache`、`--no-cache`                                              |
| `np-x rebuild [<pkg>[@<range>] ...]`   | install 参数（如 `--registry`、`--offline`、`--ignore-scripts`）同样生效                                                                        |
| `np-x approve-scripts <pkg> ...`       | `--all`：放行全部未审核的包；`--pending`：只列出；`--no-pin`：只写包名或不带 commit 的地址                                                      |
| `np-x deny-scripts <pkg> ...`          | `--all`：拒绝全部未审核的包                                                                                                                     |
| `np-x prune`                           | `--only=<type>[,...]`、`--prod`、`--dry-run`                                                                                                    |

## 按依赖字段清理已安装的包

修改 `package.json` 后，运行 `np-x prune --prod --dry-run`，预览将删除的包链接、命令入口和版本目录。运行 `np-x prune --prod`，清理范围覆盖根项目和所有 workspace。

`--prod` 等同于 `--only=prod`，选用 `dependencies`。用 `--only=prod,optional` 可同时选用 `optionalDependencies`。所选依赖树仍需的包保留当前安装版本，顶层实体包目录也会保留。如需重装并在声明范围内解析新版本，使用 `np-x update --prod`。
