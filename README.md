# easy-pkgs

这里维护独立发布的 npm 包和 VS Code 扩展。使用某个工具时，直接看下表的包文档；在本仓库开发、接手项目或发布版本时，按本页操作。

仓库使用 pnpm workspace。各包自行声明依赖、测试和发布版本，不依赖根目录提升的依赖。上游项目和导入时的提交见 [upstreams.json](./upstreams.json)。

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

使用 Node.js 24 和根 `package.json` 指定的 pnpm。首次从 npm 工作树切换时，请用干净的检出目录，避免混用旧的 `node_modules`。

```sh
pnpm install --frozen-lockfile
pnpm run check:repo
pnpm --filter easy-ie8 test
```

全仓检查用 `pnpm run check:packages`，按依赖顺序构建、检查类型、测试并执行包内专属检查。每个发布包必须提供 `test`，插件另需 `check` 和 `package`。内部工具的目录名和包名都以 `_` 开头，声明 `private: true`。内部应用放在 `apps/`。

### 更新依赖

在包目录用 pnpm 更新依赖，一起提交包清单和根 `pnpm-lock.yaml`。两个安装器的 npm v2 锁只用来生成发布包里的 shrinkwrap，不能用 pnpm 锁替代。变更生产依赖或版本时，同步更新这两份锁中对应的记录。在安装器目录不要放 `.npmrc`，以免影响子进程。

### 提交前检查

安装 Lefthook 后，在仓库根运行 `lefthook install`。[提交钩子](./lefthook.yml)按暂存路径检查工作区文件，不会改写或重新暂存。CI 检查全仓，警告也会失败。需要修复时依次运行 `pnpm run lint`、`pnpm run fmt`。子包共享根目录的 [oxlint](./.oxlintrc.json) 和 [oxfmt](./.oxfmtrc.json) 配置。

### 测试数据

只提交测试用到且不能在运行时可靠生成的数据。新增包合入前，先把测试文件加入 Git 索引，再运行 `pnpm run budget`。[检查脚本](./scripts/check/test-budget.mjs)只统计 Git 跟踪的 `test/` 文件，未跟踪的新文件不会计入。

- 保留最小输入和预期输出、必须真实存在的路径与安装样例、排好序的已知失败基线。可生成的 tarball、符号链接等在测试时生成并忽略；有固定下载版本的第三方语料不要入库。
- 同一组按内容读取的小文本样例超过约 50 个时，合并后逐项核对。多个原样文件用 [HRX](./packages/easy-comb/test/helpers/hrx.ts)；输入和结构化期望值用[语料文本](./packages/easy-gonz/test/corpus.js)，提供 `--update` 来更新期望。各包独立维护读取器。
- 大文件先改成生成或下载。确需超出 [test-budget.json](./test-budget.json) 的单文件限制时，同时填写 `allow` 和 `reasons`。快照按每条记录一行保存。在 [.gitattributes](./.gitattributes) 中给必须保留原始换行的文件标 `-text`，给二进制文件标 `binary`。
- 用 `pnpm run budget --suggest` 查看建议值。放宽包预算时在同一提交更新预算并说明原因；缩减测试数据后同步收紧预算。

## 接手流程

先核实维护状态和再分发权限，再决定是否导入。已有活跃维护者时，优先向上游或活跃的 fork 贡献改动。

1. 用 GitHub CLI 查看上游最后发布和推送时间、开放的 issue 与 PR，以及各 fork 领先的提交。确认许可证允许分发衍生作品，否则只在本地使用。
2. 在本地 `dev` 分支用 `pnpm run adopt <名称> <来源> [--ref <引用>] [--upstream <owner/repo>]` 导入。来源可以是 GitHub 的 `owner/repo`、Git 地址或本地仓库路径。只导入指定提交的快照；本地未提交的改动不在内。非 GitHub 来源用 `--upstream` 指定需要跟踪的上游。
3. 核对 [upstreams.json](./upstreams.json) 的 `repo` 和 `base`。自研包没有上游，`repo` 填 `null`。包名保持简短；若原维护者未转让 npm 包名，请使用新名称或自己的 scope。
4. 移除过时依赖和重复的工具配置，移植有用的修复并补测试。后续工作记入本地 `.ai-ctx/TODO.md`，以包名开头，不要提交到仓库。破坏性变化写明迁移方法，沿用上游版本序列时升主版本。
5. 定期运行 `pnpm run upstream` 检查新提交、发布、PR 和 issue。核对完再用 `pnpm run upstream --mark` 更新检查日期。

## CI

在 Actions → [CI](./.github/workflows/ci.yml) → Run workflow 中，`target` 填 `all` 跑全仓，填包目录名（如 `easy-ie8`）只跑该包。两种手动方式都覆盖完整版本矩阵。[安装器基准](./.github/workflows/installer-bench.yml)单独手动运行。

推送到 `main` 或向它提 PR 时，只有 `packages/`、`apps/` 下的非文档改动触发仓库检查和对应项目测试。共享安装器核心和官方语料分别触发使用它们的两个包。超过三个版本的 Node.js 矩阵只跑最低、最高和随机一个中间版本，Windows 只跑其中受支持的版本。只改根配置、锁文件或工作流时，请手动运行 CI。

[官方测试集](./.github/workflows/official.yml)单独验证 easy-comb 和 easy-gonz。测试集版本登记在 [suites.json](./packages/_official_style_suites/suites.json)，下载到 `.cache/official/`。不接受新的失败；修复已知失败后，在包目录运行 `pnpm run test:official -- --update`，把基线变化和修复一起提交。

## 发布

**推送版本标签会触发公开发布。** 各包单独发版。发布前先按下面的平台要求完成授权，再核对[发布工作流](./.github/workflows/release.yml)。

1. 同步包内 `package.json`、锁文件和中英文 CHANGELOG。英文版的版本标题使用 `## <版本>` 或 `## v<版本>`，后面可接日期和标题。处理完包内所有 `RELEASE-BLOCKER` 标记再合入 `main`。
2. 推送 `main`，确认该提交的成功 CI 覆盖每个待发布包。缺少的包可在同一提交的 `main` 上手动补跑。把 `<包目录名>@<版本>` 标签打在同一提交上并推送。
3. 在 [GitHub Actions](https://github.com/HeavenSky/easy-pkgs/actions/workflows/release.yml) 核对发布结果。GitHub Release 使用英文 CHANGELOG 的本版条目。[链接转换脚本](./scripts/release/links.mjs)会把相对链接指向发布提交，不要在源文档中写死分支。

推送 main 只检查，不发布。不想自己打标签时，从 main 手动运行 Release，`targets` 填单个包目录、逗号分隔的目录列表或 `all`（未打标签的版本）。默认只预演，取消 `dry_run` 后才会自动创建缺少的标签，并按依赖顺序发布。也可在本地用 `TARGET=easy-ie8 pnpm run release:dry` 检查打包和安装。

仅在确认可以接受未通过 CI 的风险时，才从 `main` 手动勾选 `skip_ci`（默认关闭）。`targets` 必须指定单个版本，例如 `easy-ie8@0.0.3`。已有标签绑定原提交；没有标签时，版本必须与当前提交的包清单一致。跳过 CI 不会关闭预演或产物校验。

归档先保存在 GitHub Release 草稿，渠道成功后公开。部分失败时先重跑失败任务，或从 main 输入一个已有完整标签补发。补发检查标签指向的提交，复用已保存的附件，不要移动标签。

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

工作流按需构建，再用 `pnpm pack` 打包。easy-np 和 easy-npd 的发布包还会带上[从锁文件生成](./scripts/build/shrinkwrap.mjs)的 `npm-shrinkwrap.json`。正式版本使用 `latest`，带预发布后缀的版本使用 `next`。

### VS Code 插件

在 [Marketplace](https://marketplace.visualstudio.com/manage) 创建与 `publisher` 一致的发布者，将 Marketplace (Manage) PAT 保存为 GitHub Actions Secret `VSCE_PAT`。如需同步发布到 Open VSX，先创建对应的命名空间并配置 `OVSX_PAT`。

插件版本不能带预发布后缀。标签使用 `easy-graph@1.2.3`（正式）或 `easy-graph@1.2.3-pre`（预览），同版本不能跨渠道。工作流对声明了 `engines.vscode` 的包运行检查和打包，将同一份 VSIX 上传到已配置的市场并附到 GitHub Release。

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

### Node.js 兼容性

- **运行时兼容性：Node.js >= 14.19.3。** 这是两个安装器自身的运行下限。两包的 `lib/utils.js` 在加载 `tar` 前先加载 `lib/runtime.js`，用代码补齐旧版 Node.js 缺少的方法，不代表所有 npm 包都支持 Node.js 14。
- **严格安装兼容性：Node.js >= 18.0.0。** npm 启用 `engine-strict` 时会在安装阶段检查整棵依赖树。当前锁定的生产依赖中，`tar@7.5.24` 等要求 Node.js 18，安装器的运行时补丁不能改变这些声明。

升级依赖或改动解包、缓存和启动顺序时，分别核对发布包的 `npm-shrinkwrap.json` 与各依赖的 `engines.node`，并在 Node.js 14.19.3 和 16 上运行安装、解包和命令入口测试。开发用 Mocha 11 的要求不代表安装器的运行下限。详见 [easy-np](./packages/easy-np/zh/docs/node-versions.md) 和 [easy-npd](./packages/easy-npd/zh/docs/node-versions.md)。

### 开发约定

[共用源码](./packages/_official_np_core/) 不是 npm 包，不单独安装依赖。新增模块时更新[构建脚本](./scripts/build/np-core.cjs)中的 `files`，用 `pnpm run test:scripts` 检查构建契约。不要手改各包生成的 `lib/_core/`。在根目录运行 `pnpm --filter easy-np --filter easy-npd run build` 后再直接运行 CLI 或 Mocha。包内的 `pnpm test` 和 `pnpm run test-cov` 会先构建，用户安装发布包后不需要构建。

测试放在 `test/<目录>/`，包内辅助文件放在 `test/support/`，两包共用的测试工具放在 `packages/_official_np_core/test/`，不加入构建清单。Mocha 的文件选择模式用 `test/*/*.test.js`，避免把样例依赖自带的测试也跑起来。不要把该模式写进 `.mocharc.js`，否则命令行指定单个文件时仍会合并整套测试。
