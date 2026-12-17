# 安装与选择入口

[English](../../docs/install.md) · **简体中文**

全局安装一次就同时得到 `np` 与 `np-x`；需要 Node.js >= 14.19.3 与 npm。最短路径见 README 的[开始使用](../README.md#开始使用)。

## 安装本包

1. 全局安装：`npm i -g easy-np`。应看到：`np -v` 打印 `np v<version>`。
2. 需要编译原生模块时，另外安装 Python 3 与 C/C++ 编译工具链。node-gyp 不随包安装，见[在老版本 Node.js 上运行与编译原生模块](node-versions.md)。

安装尚未发布的代码：

1. 克隆仓库：`git clone https://github.com/HeavenSky/easy-pkgs.git`。
2. 在 `packages/easy-np` 下执行 `npm pack`。应看到：该目录下生成 `easy-np-<version>.tgz`。
3. 在同一目录用 POSIX shell 全局安装刚生成的包：`npm i -g "./easy-np-$(node -p "require('./package.json').version").tgz"`。用 `np-x -v` 核对版本号。

## 避免 np 命令重名

发布工具 [`np`](https://www.npmjs.com/package/np) 也提供 `np` 命令。遇到 `EEXIST`，先用 `npm ls -g --depth=0` 确认哪个全局包占用了这个命令。要保留两种工具，可以用 `npm i -D easy-np` 把安装器装到项目中，再运行 `npx np-x`。只有确实想替换已有命令时才用 `--force`。

## 选择 np 还是 np-x install

`np` 就是 `np-x install` 加上 `--no-lockfile --dangerously-allow-all-scripts`，其余行为完全相同。

| 默认行为       | `np`     | `np-x install`                                       |
| -------------- | -------- | ---------------------------------------------------- |
| `np-lock.json` | 不读写   | 读写                                                 |
| 依赖的安装脚本 | 全部执行 | 只执行在 [`allowScripts`](allow-scripts.md) 中放行的 |

- 补上的两个参数视同命令行参数：环境变量与配置文件（`np_lockfile`、`config.np.lockfile`、`npm_config_*`、`~/.nprc`、`.npmrc`、pnpm 设置）都改变不了它们。
- 要覆盖它们，在命令行传 `--lockfile` 或 `--frozen-lockfile`，或者 `--no-dangerously-allow-all-scripts`。
- 在 `np-x` 执行的安装脚本里再调用 `np`（含经 `npm_execpath` 调用）时，按 `np-x install` 处理，不补上这两个参数。
