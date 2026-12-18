# 从失败的安装继续

[English](../../docs/resume.md) · **简体中文**

排除安装中断的原因后，保留 `node_modules` 并重跑原命令。两个入口都支持续装，包括工作区安装和一次全局安装多个包。

## 失败后继续安装

1. 读失败那次运行末尾的汇总。应看到：`✖ Install finished with <n> failed package(s)`、失败包的列表，退出码为 1。
2. 排除原因，例如网络问题或缺少编译工具。
3. 用原来的参数重跑安装命令。原来用 `np-x install` 时，不要改用 `np`，否则锁文件和脚本策略都会变化。看到 `[np:resume] continued <n> package(s) left unfinished by the previous run` 就表示已续装。加 `--detail` 可逐个列出包名。

## 失败时会发生什么

- 一个包失败（下载、子依赖或脚本失败）不中止整次安装：其余包照常安装，结束时列出全部失败的包。
- 有依赖失败时跳过根包自身的生命周期脚本，下次安装成功后再执行。
- 再次运行时不重新下载解压，已成功的脚本不再执行。
- 可选依赖本身或它的子依赖失败时与 npm 一样只跳过这个可选依赖（它的子依赖的脚本失败时，已链接的可选依赖会被撤掉）；结束时列出它们和重跑脚本的 `np-x rebuild <pkg>` 命令。
- 每个包的进度记录在 `node_modules/.np/.np-state.json`，依次经过 `deps`、`preinstall`、`install`、`postinstall`、`finish` 阶段；本次运行没有失败时统一清除。
- 安装器把包来源保存在项目的 `node_modules/.np/state.db` 或安装状态文件中，不往依赖的 `package.json` 添加管理字段。二进制镜像仍可能改写项目副本中的下载地址。
- 切换 Node.js 版本后用 `np-x rebuild` 重新编译原生模块；普通的失败或中断不需要 rebuild。
