# 选择源、代理与缓存

[English](../../docs/registry.md) · **简体中文**

需要自动换源重试时，使用默认的公共源选择策略。安装私有包时，按下文配置私有源。代理和 CA 设置对 `np` 与 `np-x install` 都生效。

## 使用源与网络参数

| 参数                                         | 含义                                                                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `-r, --registry=<url>`                       | 指定安装源；未传时依次取 `npm_registry`、`~/.nprc`、`.npmrc` / `npm_config_registry`；5 个公共源仍自动测速切换，指定其他源时关闭切换 |
| `--probe-cache=<minutes>`                    | 复用上次测速结果的时长，默认 5，`0` 表示每次测速                                                                                     |
| `--proxy=<url>`、`--https-proxy=<url>`       | http / https 代理，同时传给安装脚本、node-gyp 与 git                                                                                 |
| `--noproxy=<host>[,<host>]`                  | 不走代理的 host                                                                                                                      |
| `--cafile=<file>`                            | https 请求使用的 CA 证书，相对路径按当前目录解析                                                                                     |
| `--strict-ssl`、`--no-strict-ssl`            | 是否校验证书，默认校验；`--strict-ssl` 覆盖环境中继承的 `npm_config_strict_ssl=false`                                                |
| `--registry-only`                            | 有包来自 git 或远程 URL 时失败                                                                                                       |
| `--forbidden-licenses=<license>[,<license>]` | 有包使用这些许可证时失败                                                                                                             |

未传代理参数时，依次读取 `npm_config_*`、`~/.nprc`、`HTTP_PROXY` 等变量（含小写形式）；见[配置 easy-np](configuration.md)。

## 使用缓存参数

| 参数               | 含义                                                               |
| ------------------ | ------------------------------------------------------------------ |
| `--offline`        | 只从缓存读取包；脚本仍可能联网；不支持 git 包与 tarball URL 等依赖 |
| `--prefer-offline` | 有缓存的 manifest 不联网校验，缓存中没有的包才联网                 |
| `--refresh-cache`  | 忽略已有的 manifest 与 tgz 缓存，重新下载并覆盖                    |
| `--no-cache`       | 不使用磁盘缓存与测速缓存；不能与 `--offline` 同用                  |

## 让 easy-np 切换公共源

未指定私有源时，easy-np 在以下 5 个公共源之间选择：npm（`registry.npmjs.org`）、yarn（`registry.yarnpkg.com`）、alibaba（`registry.npmmirror.com`）、tencent（`mirrors.tencent.com/npm`）、huawei（`mirrors.huaweicloud.com/repository/npm`）。

- 「指定」源的方式包括 `--registry`、`npm_registry`、`~/.nprc` 与 `.npmrc` / `npm_config_registry`；例如项目 `.npmrc` 写了私有源时，两个入口都改从私有源安装。
- 指定 5 个公共源之一时它排第一，其余 2 个仍按测速。
- 指定私有源时完全关闭切换；为某个 scope 单独指定源时只关闭这个 scope 的切换。
- 选源：每次运行开始时同时请求各源上的同一个小文件，按先后记住最先返回的 3 个源；不足 3 个时按上面的顺序补足。结果保存在 `~/.np_tarball/np-probe.json`（与 easy-npd 共用），默认 5 分钟内复用。
- 换源重试：manifest 或 tgz 请求失败时按这 3 个源的先后逐个重试，最多循环 2 轮，连同首次最多 6 次。
- 二进制源：只在 npmmirror 二进制镜像与官方地址之间选择，同样按测速决定先后。依赖的安装脚本下载二进制文件或 Node.js 头文件失败时两者交替重试，连同首次最多 4 次。因指定了公共源或离线而不测速时，二进制跟随排第一的源：npm 与 yarn 走官方地址，其余走镜像。
- 镜像同步滞后：镜像的 manifest 里没有要安装的版本时，改从 npm 官方源获取。

## 复用已经解压的文件

两个安装器默认使用 `archive` 模式：缓存元数据和压缩包，需要时从 `.tgz` 解压，不读写持久化解压树。切换模式不会删除旧缓存，也不会改变已安装的项目文件。easy-npd 只在安装过程中暂存构建依赖图所需的包内容，正常结束或安装报错后会清理本次暂存目录。

在支持共享索引的本地磁盘上，两个安装器共用缓存目录下的 `np.db`。由一个进程为较大的匿名公共源清单建立索引，记录公共镜像测速结果、符合条件的归档和原始树大小，以及最近使用的大致时间。各项目独立读取，索引不能替代文件校验或脚本审批。索引不可用时直接读取 JSON。

离线前请用当前版本在线安装一次。仅有旧 SHA-1 文件名的压缩包不能用于离线安装。

用 `np-x install --cache-mode=expanded` 开启解压缓存，或在 `~/.nprc` 中写入 `cache-mode=expanded`。命令行参数优先于环境变量 `np_cache_mode`，环境变量优先于 `~/.nprc`。用 `np-x config get cache-mode` 查看当前配置，用 `--cache-mode=archive` 临时切回默认模式。`--no-cache` 优先于两种模式，不能与 `--offline` 同用。

在 `expanded` 模式下，两个安装器共用缓存目录内的 `np-store/v1`。只有带强完整性摘要、来源可确认、文件树可隔离的公共源归档才会进入这一层。它会额外占用磁盘，**保留原有的 `.tgz` 文件**。请使用自己独占的缓存目录，不要从不可信的共享盘恢复缓存。

- 新项目优先尝试写时复制，不支持时使用独立复制。不会把缓存文件硬链接到项目。修改项目文件、应用二进制镜像或执行安装脚本不会改写共享树。脚本审批和执行结果仍属于各个项目。
- 私有源、需要认证的归档、带签名地址、弱摘要以及 Git、本地路径等不使用新共享层。归档丢失或内容记录失效时，仍按原来的校验和离线规则处理。
- 安装器可提前请求公共源包的必需依赖信息和归档。预取不安装依赖、不执行脚本、不决定最终版本。`--offline` 不发起预取，`--refresh-cache` 不用新共享层跳过原有刷新流程，`--no-cache` 禁用新共享层、预取和增量索引。

用 `np-x install --cache-mode=expanded --detail` 查看复用情况。`[store] miss` 表示未命中，命中时会显示复制方式；`clone` 表示文件系统确认克隆，`native` 表示使用系统复制工具（可能自动回退），`copy` 表示普通复制。`[graph]` 表示跳过锁、来源、安装状态和链接仍然匹配的分支。执行脚本、处理 peer 冲突或无法确认状态的分支仍走常规安装。无需提交 `node_modules` 中的 `state.db`。

## 缓存放在哪里

- easy-np 与 easy-npd 共用 `~/.nprc` 与磁盘缓存 `~/.np_tarball`；各公共源共用同一份缓存，换源不重复下载。
- 后台执行的依赖脚本失败时，命令与完整输出写入缓存目录下的 `np-script-logs/<time>-<name>@<version>-<random>.log`，报错末尾给出该路径。
- `--no-cache` 时，这些日志依次写入 `np_cache`、`npm_config_cache` 或 `~/.np_tarball`。
- 超过 7 天的日志在下次写入日志时删除。
- 缓存中损坏的 tgz 会被删除并重新下载。
