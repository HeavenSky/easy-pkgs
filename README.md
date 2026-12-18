# easy-pkgs

这里维护独立发布的 npm 包和 VS Code 扩展。使用某个工具时，直接看下表的包文档；在本仓库开发、接手项目或发布版本时，按本页操作。

各包独立安装依赖、测试和发布。仓库不启用 npm workspaces，也不依赖根目录提升的依赖。上游项目和导入时的提交见 [upstreams.json](./upstreams.json)。

## 选择工具

### npm 包

- [easy-np](./packages/easy-np/zh/README.md) · [English](./packages/easy-np/README.md)：安装 npm 依赖，支持 workspaces，使用 `.np` 布局。
- [easy-npd](./packages/easy-npd/zh/README.md) · [English](./packages/easy-npd/README.md)：使用 `.npd` 扁平布局安装依赖，适合不使用 workspaces 的项目。
- [easy-comb](./packages/easy-comb/zh/README.md) · [English](./packages/easy-comb/README.md)：格式化 CSS、Less、Sass 和 SCSS，调整属性顺序。
- [easy-gonz](./packages/easy-gonz/zh/README.md) · [English](./packages/easy-gonz/README.md)：解析和改写样式表，保留未修改部分的原始格式。
- [easy-mok](./packages/easy-mok/zh/README.md) · [English](./packages/easy-mok/README.md)：在浏览器里切换开发服务器的 API 模拟响应。
- [easy-ie8](./packages/easy-ie8/zh/README.md) · [English](./packages/easy-ie8/README.md)：从文件、管道或字符串读取 ES5 脚本，改写 IE8 不支持的语法。

### VS Code 插件

[Easy Graph](./packages/easy-graph/zh/README.md) · [English](./packages/easy-graph/README.md)：在提交图中查看分支、标签和 stash，执行 rebase、merge 和 cherry-pick。试用未发布的代码，见[安装本地构建的扩展](./packages/easy-graph/zh/docs/setup.md#安装本地构建的扩展)。

## 开发

从仓库根目录用 Node.js 24 和 npm 验证一个包即可，不必先安装整个仓库。以 easy-ie8 为例：

1. 按包内的锁文件安装依赖：

    ```sh
    npm run install:all -- easy-ie8
    ```

2. 运行该包的测试，确认没有失败：

    ```sh
    npm test -- easy-ie8
    ```

3. 对有构建步骤的包执行构建。easy-ie8 直接使用源码，这一步会提示跳过：

    ```sh
    npm run build -- easy-ie8
    ```

省略 `-- easy-ie8` 时，[批量脚本](./scripts/each.mjs)会遍历所有包。每个发布包都要提供 `test`，按需提供 `typecheck` 和 `build`。有独立依赖的内部工具放在 `packages/_<名称>/`，声明 `"private": true`；通用 CI 跳过这些目录，发布流程拒绝 private 包。

### 更新依赖

只提交 npm 的 `package-lock.json`。根目录和每个包各有一份，CI 用 `npm ci` 检查它们是否与对应的 `package.json` 一致。

- 在依赖所属目录更新。若从镜像切回官方源，先清掉该目录的 `node_modules`，否则 npm 可能从隐藏锁文件沿用旧地址。使用 `npm i --registry=https://registry.npmjs.org/`，把清单和锁文件一起提交。
- easy-np 和 easy-npd 还要加 `--lockfile-version=2`，以便 Node.js 14 上的 npm 6 读取。不要在这两个包目录放 `.npmrc`，测试子进程会继承其中的设置，影响安装器行为。

### 提交前检查

根目录的 `npm ci` 安装仓库检查工具。先运行 `npm run lint:check` 和 `npm run fmt:check`，两者都不改文件。需要自动修复时再用 `npm run lint` 或 `npm run fmt`。

安装 Lefthook 后，在仓库根目录运行一次 `lefthook install`。[提交钩子](./lefthook.yml)会先修复暂存文件的 lint 问题，再格式化并重新暂存。CI 仍会检查整个仓库，警告也会导致失败。新增 npm 包沿用根目录的 [oxlint](./.oxlintrc.json) 和 [oxfmt](./.oxfmtrc.json) 配置，不另装一套工具。

### 测试数据

只提交测试用到且不能在运行时可靠生成的数据。新增包合入前，先把测试文件加入 Git 索引，再运行 `npm run budget`。[检查脚本](./scripts/test-budget.mjs)只统计 Git 跟踪的 `test/` 文件，未跟踪的新文件不会计入。

- 保留最小输入和预期输出、必须真实存在的路径与安装样例、排好序的已知失败基线。可生成的 tarball、符号链接等在测试时生成并忽略；有固定下载版本的第三方语料不要入库。
- 同一组按内容读取的小文本样例超过约 50 个时，合并后逐项核对。多个原样文件用 [HRX](./packages/easy-comb/test/helpers/hrx.ts)；输入和结构化期望值用[语料文本](./packages/easy-gonz/test/corpus.js)，提供 `--update` 来更新期望。各包独立维护读取器。
- 大文件先改成生成或下载。确需超出 [test-budget.json](./test-budget.json) 的单文件限制时，同时填写 `allow` 和 `reasons`。快照按每条记录一行保存。在 [.gitattributes](./.gitattributes) 中给必须保留原始换行的文件标 `-text`，给二进制文件标 `binary`。
- 用 `npm run budget -- --suggest` 查看建议值。放宽包预算时在同一提交更新预算并说明原因；缩减测试数据后同步收紧预算。

## 接手流程

先核实维护状态和再分发权限，再决定是否导入。已有活跃维护者时，优先向上游或活跃的 fork 贡献改动。

1. 用 GitHub CLI 查看上游最后发布和推送时间、开放的 issue 与 PR，以及各 fork 领先的提交。确认许可证允许分发衍生作品，否则只在本地使用。
2. 在本地 `dev` 分支用 `npm run adopt -- <名称> <来源> [--ref <引用>] [--upstream <owner/repo>]` 导入。来源可以是 GitHub 的 `owner/repo`、Git 地址或本地仓库路径。只导入指定提交的快照；本地未提交的改动不在内。非 GitHub 来源用 `--upstream` 指定需要跟踪的上游。
3. 核对 [upstreams.json](./upstreams.json) 的 `repo` 和 `base`。自研包没有上游，`repo` 填 `null`。包名保持简短；若原维护者未转让 npm 包名，请使用新名称或自己的 scope。
4. 移除过时依赖和重复的工具配置，移植有用的修复并补测试。后续工作记入本地 `.ai-ctx/TODO.md`，以包名开头，不要提交到仓库。破坏性变化写明迁移方法，沿用上游版本序列时升主版本。
5. 定期运行 `npm run upstream` 检查新提交、发布、PR 和 issue。核对完再用 `npm run upstream -- --mark` 更新检查日期。

## CI

[常规检查](./.github/workflows/ci.yml)自动发现发布包。通用任务在 Node.js 24 上安装依赖、检查类型、测试和构建；没有的可选脚本会跳过。easy-np 和 easy-npd 有独立的多版本、跨平台任务。新增运行时要求时，在工作流里补对应的兼容性检查。

[官方测试集](./.github/workflows/official.yml)单独验证 easy-comb 和 easy-gonz。测试集版本登记在 [suites.json](./packages/_official_style_suites/suites.json)，下载到 `.cache/official/`。不接受新的失败；修复已知失败后，在包目录运行 `npm run test:official -- --update`，把基线变化和修复一起提交。

## 发布

**推送版本标签会触发公开发布。** 各包单独发版。发布前先按下面的平台要求完成授权，再核对[发布工作流](./.github/workflows/release.yml)。

1. 同步包内 `package.json`、锁文件和中英文 CHANGELOG。英文版的版本标题使用 `## <版本>` 或 `## v<版本>`，后面可接日期和标题。处理完包内所有 `RELEASE-BLOCKER` 标记再合入 `main`。
2. 推送 `main`，把 `<包目录名>@<版本>` 标签打在同一提交上并推送。工作流核对版本并等待该提交的 CI 通过。
3. 在 [GitHub Actions](https://github.com/HeavenSky/easy-pkgs/actions/workflows/release.yml) 核对发布结果。GitHub Release 使用英文 CHANGELOG 的本版条目。[链接转换脚本](./scripts/rewrite-release-links.mjs)会把相对链接指向发布提交，不要在源文档中写死分支。

### npm 包

新包首次发布后，在 npm 包的 Settings → Trusted publishing 中选择 GitHub Actions。按[当前发布任务](./.github/workflows/release.yml)填写：

- Organization or user：`HeavenSky`，Repository：`easy-pkgs`。
- Workflow filename：`release.yml`，不加目录。Environment name 留空。
- Allowed actions：允许直接运行 `npm publish`。只允许 `npm stage publish` 无法执行当前工作流。

新连接要在两天内成功发布一次。请先确认包的 `repository.url` 与 GitHub 仓库一致，准备好对应的 `main` 提交和 CI，再建立连接。详见 [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)。

例如，确认本地 `main` 就是已经推送并通过 CI 的发布提交后，在仓库根目录运行以下命令会**发布 easy-ie8**。手动首发的 0.0.0 不需要另打标签。

```sh
version=$(node -p "require('./packages/easy-ie8/package.json').version")
git tag "easy-ie8@$version" main
git push origin "easy-ie8@$version"
```

工作流按需构建，再用 `npm pack --ignore-scripts` 打包。easy-np 和 easy-npd 的发布包还会带上[从锁文件生成](./scripts/shrinkwrap.mjs)的 `npm-shrinkwrap.json`。正式版本使用 `latest`，带预发布后缀的版本使用 `next`。

### VS Code 插件

在 [Marketplace](https://marketplace.visualstudio.com/manage) 创建与 `publisher` 一致的发布者，将 Marketplace (Manage) PAT 保存为 GitHub Actions Secret `VSCE_PAT`。如需同步发布到 Open VSX，先创建对应的命名空间并配置 `OVSX_PAT`。

插件版本不能带预发布后缀。工作流对声明了 `engines.vscode` 的包运行检查和打包，将同一份 VSIX 上传到已配置的市场并附到 GitHub Release。

## 分支

`main` 上每个提交对应一项完整工作，发布标签只打在 `main` 上。跨包修复分别提交。只有两个安装器共用构建期源码，发布物不得在运行时引用兄弟目录或依赖根目录的 `node_modules`。

`dev` 只用于本地开发，不推送。整理好后切到 `main`，执行 `git merge --squash dev`，核对结果并提交。确认 `dev` 的改动都已合入，再用 `git branch -f dev main` 对齐本地分支。

## easy-np 与 easy-npd

两个安装器可以同时全局安装，但不要混用同一个项目的 `node_modules`。默认用 `np-x install` 或 `npd-x install` 审批依赖脚本。简写 `np` 和 `npd` 默认跳过锁文件并允许所有依赖脚本。迁移前分别查看 [easy-np 指南](./packages/easy-np/zh/docs/migrate-from-npminstall.md)和 [easy-npd 指南](./packages/easy-npd/zh/docs/migrate-from-npminstall.md)。

### 共用缓存与配置

修改共享格式必须同步检查两个包，否则一个安装器可能读到另一个写入的不兼容数据。

- 共用 `~/.nprc`、项目的 `np-lock.json` 和磁盘缓存。缓存默认在 `~/.np_tarball`，可用 `np_cache` 或 `npm_config_cache` 调整。manifest、压缩包和测速结果的路径及缓存键必须一致。
- node-gyp 安装目录和项目依赖布局各自独立，不能按共享缓存处理。
- 两个包的生命周期脚本都要等依赖树链接完成，再按子依赖优先、根项目最后的顺序执行。改调度规则时同步检查两个包的 `lib/lifecycle_scripts.js`。

### 维护 Node.js 14 兼容性

**`engines.node >=14.19.3` 是两个安装器通过代码适配和 CI 验证的运行下限，不是依赖树中所有 npm 包声明的共同下限。** 例如 `tar@7.5.22` 声明需要 Node.js 18。不要因为这一项警告就提高安装器的下限，也不要为消除警告直接降级解包库。

- 两包的 `lib/utils.js` 必须先加载 `lib/runtime.js`，再加载 `tar`。新代码也要能被 Node.js 14.19.3 解析。补丁只能补齐运行时方法，不能修复不支持的语法或绕过 npm 的 `engine-strict` 检查。
- 升级依赖或改动解包、缓存、启动顺序后，核对两份锁文件及发布包的 `npm-shrinkwrap.json`，在 [CI](./.github/workflows/ci.yml) 的 `test-legacy-node` 用 Mocha 10 跑两包的 Node.js 14.19.3 和 16 测试，覆盖真实安装、解包和命令入口。开发用 Mocha 11 的要求不代表安装器的运行下限。
- 用户侧的警告、严格安装限制与原生构建工具选择见 [easy-np](./packages/easy-np/zh/docs/node-versions.md) 和 [easy-npd](./packages/easy-npd/zh/docs/node-versions.md)。

### 开发约定

[共用源码](./packages/_official_np_core/) 不是 npm 包，不单独安装依赖。新增模块时更新[构建脚本](./scripts/build-np-core.cjs)中的 `files`，用 `npm run test:scripts` 检查构建契约。不要手改各包生成的 `lib/_core/`。在根目录运行 `npm run build -- easy-np easy-npd` 后再直接运行 CLI 或 Mocha。`npm test` 和包内的 `npm run test-cov` 会先构建，用户安装发布包后不需要构建。

测试放在 `test/<目录>/`，辅助文件放在 `test/support/`。Mocha 的文件选择模式用 `test/*/*.test.js`，避免把样例依赖自带的测试也跑起来。不要把该模式写进 `.mocharc.js`，否则命令行指定单个文件时仍会合并整套测试。
