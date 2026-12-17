# easy-npd

[English](../README.md) · **简体中文**

npm 包页只显示英文版 README。

安装 npm 依赖时，公共源下载失败可自动换源重试，安装中断后可以续装。还能先审核依赖脚本，再决定是否放行。

[![npm version](https://img.shields.io/npm/v/easy-npd.svg)](https://www.npmjs.com/package/easy-npd)
[![npm downloads](https://img.shields.io/npm/dm/easy-npd.svg)](https://www.npmjs.com/package/easy-npd)
[![license](https://img.shields.io/npm/l/easy-npd.svg)](../LICENSE.txt)

easy-npd 延续自 [cnpm/npminstall](https://github.com/cnpm/npminstall) 6.8.0，保留其扁平的版本目录布局，放在 `node_modules/.npd` 中。一个包失败后仍继续安装其余包，重试时还能切换公共源。

## 看看装完留下什么

安装 `debug` 后，查看它和依赖包的目录。下面节选了输出，省略了部分来源标识，实际标识可能不同。

```console
$ npd-x install debug@4.3.4
✔ Installed 1 packages
✔ Linked 2 latest versions
$ ls node_modules/.npd
_debug@4.3.4+registry.7601d5af…@debug
_ms@2.1.2+registry.547cea22…@ms
```

## 快速开始

在已有项目中操作，需要 Node.js 14.19.3 或更高版本。以下命令将 `debug` 加入项目并展示安装目录。

1. 安装命令：`npm i -g easy-npd`
2. 安装示例包：`npd-x install debug@4.3.4`
3. 查看布局：`ls node_modules/.npd`

全局命令 `npd` 与 npm 包 [`npd`](https://www.npmjs.com/package/npd) 同名；已全局安装它时，见[安装 npd 并选择入口](docs/install.md)。
`npd-x install` 在适用时使用锁文件并管控依赖脚本。`npd` 快捷命令则默认不使用锁文件，且会执行所有依赖安装脚本。

## easy-npd 替你处理的事

- 从失败处继续：解决原因后再次运行同一条命令，已完成的阶段可以复用。[从失败的安装中恢复](docs/resume.md)
- 在公共源之间重试：npd 测速并在下载失败时换源重试；私有源单独处理。[选择源](docs/registry.md)
- 审核依赖脚本：`npd-x install` 用 `allowScripts` 管控依赖安装脚本；根项目与本地项目脚本的规则不同。[放行脚本](docs/allow-scripts.md)
- 使用部分 npm、pnpm 配置，包括 `.npmrc` 与 `onlyBuiltDependencies`。[配置 npd](docs/configuration.md)
- 用 `np-lock.json` 锁定解析出的版本，或用 `--offline` 安装缓存中的包；安装脚本仍可能联网。需要认证的依赖请把凭据与依赖 URL 分开配置。[锁定版本](docs/lockfile.md) · [离线缓存](docs/offline-and-cache.md)

## 什么时候该换别的工具

easy-npd 不支持 npm workspaces：有 `workspaces` 字段时只安装根目录的依赖。
需要 workspaces 或 `node_modules/.np` 布局时用 [easy-np](../../easy-np/zh/README.md)；它与 easy-npd 共用 `~/.nprc`、磁盘缓存和 `np-lock.json`，两者可以同时全局安装。

## 进一步阅读

- [使用指南](docs/README.md)：一页一个任务，从安装参数到故障排查
- [从 npminstall 迁移](docs/migrate-from-npminstall.md)：改名的命令、移除的参数与行为差异
- [更新日志](CHANGELOG.md)

## License

MIT，见 [LICENSE.txt](../LICENSE.txt)；代码起源于 [cnpm/npminstall](https://github.com/cnpm/npminstall) 6.8.0。
