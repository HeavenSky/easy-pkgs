# 离线安装与管理缓存

[English](../../docs/offline-and-cache.md) · **简体中文**

`--offline` 从磁盘缓存安装包，安装器不发网络请求；离线安装前，所需的包必须已在缓存里。安装脚本仍可能联网。其他参数控制 npd 如何使用缓存。

## 离线安装

1. 联网时用 `npd` 或 `npd-x install` 把项目装一次。预期：manifest 与 tarball 进入磁盘缓存。
2. 断网后运行 `npd-x install --offline`。预期：从磁盘缓存读取包，安装器不发请求，连源的测速也不做。

- manifest 或 tarball 不在缓存中时立即失败，不重试。
- git 包与 tarball url 依赖离线时总会失败。
- npd 传给安装脚本的二进制镜像设置（`binary-mirror-config` 包）平时从源获取；离线时使用随 npd 安装的那一份。
- `--offline` 不能与 `--no-cache` 同用。

## 选择缓存的使用方式

npd 默认使用磁盘缓存，并联网校验已缓存的 manifest；下面的参数改变这一行为。

| 参数               | 作用                                                 |
| ------------------ | ---------------------------------------------------- |
| `--offline`        | 从缓存读取包，安装器不发请求；见上文                 |
| `--prefer-offline` | 已缓存的 manifest 不再联网校验；缓存里没有的包才联网 |
| `--refresh-cache`  | 忽略已缓存的 manifest 与 tarball，重新下载并覆盖     |
| `--no-cache`       | 既不用磁盘缓存，也不用测速缓存                       |

- `--production` 与其他安装一样使用磁盘缓存。
- 缓存中损坏的 tarball 会删掉后重新下载。

## 复用已经解压的文件

两个安装器默认使用 `archive` 模式：缓存元数据和压缩包，需要时从 `.tgz` 解压，不读写持久化解压树。切换模式不会删除旧缓存，也不会改变已安装的项目文件。easy-npd 只在安装过程中暂存构建依赖图所需的包内容，正常结束或安装报错后会清理本次暂存目录。

在支持内置 SQLite 的本地磁盘环境中，两个安装器共用缓存目录下的 `np.db`，为较大的匿名公共源元数据建立版本索引。同一时间只有一个进程写入，其他项目独立读取。索引不可用时直接读取 JSON。离线前请用当前版本在线安装一次：仅有旧 SHA-1 文件名的压缩包不能用于离线安装。

用 `npd-x install --cache-mode=expanded` 开启解压缓存，或在 `~/.nprc` 中写入 `cache-mode=expanded`。命令行参数优先于环境变量 `np_cache_mode`，环境变量优先于 `~/.nprc`。用 `npd-x config get cache-mode` 查看当前配置，用 `--cache-mode=archive` 临时切回默认模式。`--no-cache` 优先于两种模式，不能与 `--offline` 同用。

在 `expanded` 模式下，两个安装器共用缓存目录内的 `np-store/v1`。只有带强完整性摘要、来源可确认、文件树可隔离的公共源归档才会进入这一层。它会额外占用磁盘，**保留原有的 `.tgz` 文件**。请使用自己独占的缓存目录，不要从不可信的共享盘恢复缓存。

- 新项目优先尝试写时复制，不支持时使用独立复制。不会把缓存文件硬链接到项目。修改项目文件、应用二进制镜像或执行安装脚本不会改写共享树。脚本审批和执行结果仍属于各个项目。
- 私有源、需要认证的归档、带签名地址、弱摘要以及 Git、本地路径等不使用新共享层。归档丢失或内容记录失效时，仍按原来的校验和离线规则处理。
- 安装器可提前请求公共源包的必需依赖信息和归档。预取不安装依赖、不执行脚本、不决定最终版本。`--offline` 不发起预取，`--refresh-cache` 不用新共享层跳过原有刷新流程，`--no-cache` 禁用新共享层、预取和增量索引。

用 `npd-x install --cache-mode=expanded --detail` 查看复用情况。`[store] miss` 表示未命中，命中时会显示复制方式；`clone` 表示文件系统确认克隆，`native` 表示使用系统复制工具（可能自动回退），`copy` 表示普通复制。`[graph]` 表示跳过锁、来源、安装状态和链接仍然匹配的分支。执行脚本、处理 peer 冲突或无法确认状态的分支仍走常规安装。无需提交 `node_modules` 中的 `.np-graph-v1.json`。

## 找到缓存位置

缓存目录默认是 `~/.np_tarball`；`np_cache` 或 `npm_config_cache` 可以改变它，两者都设置时以 `np_cache` 为准。

- easy-np 使用同一份 `~/.nprc` 与同一个缓存目录。
- 公共源的 manifest 以 npm 官方源地址为缓存键，各公共源共用。
- `np-probe.json` 保存源的测速结果，见[选择源与网络设置](registry.md#让-npd-自动切换公共源)。
- `npd-node-gyp/` 存放按需安装的 node-gyp，见[在旧版 Node.js 上运行与编译原生模块](node-versions.md)。
- `np-script-logs/<time>-<name>@<version>-<random>.log` 保存每个失败的后台安装脚本的命令与完整输出；报错末尾给出 `script output: <path>`。
- 用 `--no-cache` 时，脚本日志仍写入 `np_cache`、`npm_config_cache` 或 `~/.np_tarball` 指向的目录。
- 超过 7 天的脚本日志在下次写入日志时删除。
