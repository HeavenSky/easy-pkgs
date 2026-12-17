# easy-np

[English](../README.md) · **简体中文**

npm 包页只显示英文版 README。

npm 依赖安装器：失败后断点续装，自动测速公共源，还能拦下依赖安装脚本等待你批准。

[![npm version](https://img.shields.io/npm/v/easy-np.svg)](https://www.npmjs.com/package/easy-np)
[![npm downloads](https://img.shields.io/npm/dm/easy-np.svg)](https://www.npmjs.com/package/easy-np)
[![license](https://img.shields.io/npm/l/easy-np.svg)](../LICENSE.txt)

项目已经使用 npm workspaces？easy-np 能沿用工作区和部分 npm、pnpm 配置。与 npminstall 8.0.1 不同，一个包失败后，easy-np 仍会安装其他包。用 `np-x install` 可以先审核依赖脚本，快捷命令 `np` 默认执行这些脚本。

## 看安装脚本如何被拦下待审

`np-x install` 跳过未经放行的 `postinstall`，并提示执行方法（输出节选）：

```console
$ np-x install esbuild
1 package(s) have install scripts that are not in allowScripts and were skipped:
  - esbuild@* (postinstall)
review them, then run: np-x approve-scripts esbuild && np-x rebuild esbuild
```

## 开始使用

在已有 `package.json` 的项目中，用以下命令安装 esbuild 并放行其脚本；需要 Node.js >= 14.19.3。

1. 安装 `np` 与 `np-x` 两个命令：`npm i -g easy-np`
2. 将 esbuild 加入项目并安装依赖：`np-x install esbuild`
3. 审核 esbuild，放行并执行它的脚本：`np-x approve-scripts esbuild && np-x rebuild esbuild`

全局命令 `np` 与 sindresorhus 的发布工具 [`np`](https://www.npmjs.com/package/np) 同名，全局已装其中一个时再装另一个会报 `EEXIST`，见[避免 np 命令重名](docs/install.md#避免-np-命令重名)。

想沿用 npminstall 的默认行为？`np` 就是 `np-x install --no-lockfile --dangerously-allow-all-scripts`，见[选择 np 还是 np-x install](docs/install.md#选择-np-还是-np-x-install)。

## 你能得到什么

- 从失败处继续：解决原因后再次运行同一条命令，已完成的阶段可以复用。[从失败的安装中恢复](docs/resume.md)
- 审核依赖脚本：`np-x install` 用 `allowScripts` 管控依赖安装脚本；根项目与本地项目脚本的规则不同。[放行脚本](docs/allow-scripts.md)
- 在公共源之间重试：easy-np 测速并在下载失败时换源重试；私有源单独处理。[选择源](docs/registry.md)
- 使用 npm workspaces 和部分 npm、pnpm 配置，并采用 `.np` 布局。[安装 workspaces](docs/workspaces.md)
- 用 `np-lock.json` 锁定解析出的版本，在 CI 中使用 `--frozen-lockfile`。需要认证的依赖请把凭据与依赖 URL 分开配置。[锁定版本](docs/lockfile.md)

## 什么时候换别的工具

想用扁平布局又不需要 workspaces，选 [easy-npd](../../easy-npd/zh/README.md)。团队需要持续更新 `package-lock.json` 或 `pnpm-lock.yaml` 时，请继续用 npm 或 pnpm。easy-np 能读取 `package-lock.json`，但只写 `np-lock.json`。

## 继续阅读

- [使用手册](docs/README.md)：按任务组织的全部命令、参数与配置文件。
- [从 npminstall 迁移](docs/migrate-from-npminstall.md)：改名的命令、移除的参数与行为差异。
- [故障排查](docs/troubleshooting.md)：报错信息与解决办法。
- [更新日志](CHANGELOG.md)：每个版本改了什么。

## 许可证

[MIT](../LICENSE.txt)；代码派生自 [cnpm/npminstall](https://github.com/cnpm/npminstall) 8.0.1，感谢 cnpm 团队。
