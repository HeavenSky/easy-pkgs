# 选项与环境变量

[English](../../docs/options.md) · **简体中文**

调用 `createMock()` 或 `mockVitePlugin()` 时，按下表设置选项。省略选项时，如果表中列出了对应的环境变量，工具会读取它的值。类型见 [src/server/index.ts](../../src/server/index.ts) 中的 `MockOptions`，`npx easy-mok` 的参数见[独立运行 mock 服务](standalone.md#从命令行启动)。

| 选项             | 环境变量                   | 默认值                                    | 说明                                                                                                                                                                                                           |
| ---------------- | -------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cwd`            |                            | `process.cwd()`                           | 解析 `folder`、`stateFile` 等相对路径的基准目录；jiti 转译缓存放在其下的 `node_modules/.cache/easy-mok/jiti`                                                                                                   |
| `folder`         |                            | `src/mocks`                               | mock 目录，相对 `cwd`                                                                                                                                                                                          |
| `debugDir`       |                            | `<folder>/__debug__`                      | 调试页的存储目录（请求、环境组、快照、历史），相对 `cwd`；见[手写与排查调试页的数据文件](debug-storage.md)                                                                                                     |
| `ui`             | `MOCK_UI=0` 关闭           | 开启                                      | 管理页与管理接口 `/__mock/`                                                                                                                                                                                    |
| `float`          | `MOCK_FLOAT=0` 关闭        | 开启                                      | 悬浮条入口 `/__mock/float.js`；`ui` 关闭时恒为关闭（悬浮条依赖管理接口），此时 `floatScript` 为 `null`                                                                                                         |
| `lan`            | `MOCK_LAN=1`               | 关闭                                      | 局域网开关的初始值：允许私有网段访问管理接口，并允许私有网段 IP 上的页面跨域读取 mock 响应。运行中可在管理页页头切换，见[放行其他主机、局域网与跨域页面](security.md#从其他机器打开管理页)                     |
| `hosts`          | `MOCK_HOSTS=a.test,b.test` | 无（Vite 插件沿用 `server.allowedHosts`） | 额外信任的主机名，以 `.` 开头时同时匹配子域名。用于管理接口与 mock 路由的 Host 校验，以及 mock 响应的跨域放行。写 `*` 时 mock 路由不校验 Host，管理接口仍校验。见[放行其他主机、局域网与跨域页面](security.md) |
| `builtin`        |                            | 无                                        | 先于 mock 文件加载的内置路由                                                                                                                                                                                   |
| `ignore`         |                            | 无                                        | 追加的请求忽略规则（字符串数组），见[给请求日志降噪](ignore-rules.md)                                                                                                                                          |
| `ignoreDefaults` |                            | `true`                                    | 为 `false` 时关闭内置忽略规则                                                                                                                                                                                  |
| `logSize`        |                            | 500                                       | 请求日志保留条数；另有全部条目请求体与响应体合计 32 MB 的上限，超出时淘汰最旧的条目                                                                                                                            |
| `stateFile`      |                            | `node_modules/.cache/easy-mok/state.json` | 运行状态文件，相对 `cwd`，见[提交管理页写入的文件](files.md)                                                                                                                                                   |
| `watch`          |                            | `true`                                    | 为 `false` 时不监听 mock 文件与依赖的变化，不自动重载，适合测试与一次性脚本                                                                                                                                    |

显式传入的选项总是优先于对应的环境变量。
