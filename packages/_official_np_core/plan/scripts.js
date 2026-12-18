// 依赖安装脚本的放行策略: 与 npm 12 相同读取根 package.json 的 allowScripts, 未放行的依赖脚本默认跳过并在结束时列出
const path = require("node:path");
const { readFileSync } = require("node:fs");
const chalk = require("chalk");
const npa = require("npm-package-arg");
const semver = require("semver");

module.exports = (BIN, utils, npConfig, foreignConfig) => {
	const api = {};
	// 取第一个有配置的来源, 低优先级来源整体忽略:
	// --allow-scripts > 根 package.json 的 allowScripts > pnpm 构建策略 > ~/.nprc 的 allow-scripts
	// global: 全局安装没有项目 package.json, 跳过项目内的来源
	// pnpm: 调用方已读取的 pnpm 设置, 不传时按 root 读取
	api.load = ({ root, global = false, argv = {}, pnpm, logger = console }) => {
		if (!pnpm) pnpm = !global && root ? foreignConfig.pnpm(root, logger) : {};
		// 命令行 > npm_config_* > ~/.nprc > .npmrc > pnpm; 简写入口的默认值已作为命令行参数传入
		const flag = (name, pnpmKey) => {
			const candidates = [
				argv[name],
				process.env[`npm_config_${name.replace(/-/g, "_")}`],
				npConfig.get(name),
				foreignConfig.npmrcFlag(name),
				pnpm[pnpmKey],
			];
			for (const value of candidates) {
				if (value === true || value === "true" || value === "") return true;
				if (value === false || value === "false") return false;
			}
			return false;
		};
		let policy = null;
		let source = null;
		let allowUnreviewed = false;
		const cli = parseList(argv["allow-scripts"]);
		if (cli) {
			[policy, source] = [cli, "--allow-scripts"];
		} else if (!global && root) {
			const pkg = readPackage(root);
			if (
				pkg.allowScripts &&
				typeof pkg.allowScripts === "object" &&
				Object.keys(pkg.allowScripts).length
			) {
				[policy, source] = [pkg.allowScripts, "package.json allowScripts"];
			} else {
				const fromPnpm = foreignConfig.pnpmScriptPolicy(pnpm);
				if (fromPnpm.policy || fromPnpm.allowUnreviewed) {
					[policy, source, allowUnreviewed] = [
						fromPnpm.policy,
						"pnpm build settings",
						fromPnpm.allowUnreviewed,
					];
				}
			}
		}
		if (!policy && !source) {
			const rc = parseList(npConfig.get("allow-scripts"));
			if (rc) [policy, source] = [rc, "~/.nprc allow-scripts"];
		}
		return {
			policy: policy && validate(policy, source, logger),
			source,
			allowAll: flag("dangerously-allow-all-scripts", "dangerouslyAllowAllBuilds"),
			allowUnreviewed,
			strict: flag("strict-allow-scripts", "strictDepBuilds"),
			// 被跳过的依赖: { displayName, name, version, scripts, key, denied }
			skipped: [],
		};
	};

	api.empty = () => ({
		policy: null,
		source: null,
		allowAll: false,
		allowUnreviewed: false,
		strict: false,
		skipped: [],
	});

	// 未经 CLI 入口(API 调用, 测试)时按 options.root 懒加载
	api.ensure = options => {
		if (!options.scriptPolicy) {
			options.scriptPolicy = api.load({
				root: options.root,
				global: options.global,
				logger: options.console,
			});
		}
		return options.scriptPolicy;
	};

	function readPackage(root) {
		try {
			return JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
		} catch {
			return {};
		}
	}

	// 命令行重复传入时 minimist 给出数组
	function parseList(value) {
		const names = []
			.concat(value)
			.filter(item => typeof item === "string")
			.flatMap(item => item.split(/[,\s]+/))
			.filter(Boolean);
		if (!names.length) return null;
		const policy = {};
		for (const name of names) policy[name] = true;
		return policy;
	}

	const isExactVersionDisjunction = spec =>
		spec
			.split("||")
			.every(
				part => !!semver.valid(part.trim()) && semver.valid(part.trim()) === part.trim()
			);

	// 与 npm 一致: 只接受包名, name@*, 精确版本及其 || 组合, git 与 tarball url; 范围与 dist-tag 告警后忽略
	function validate(policy, source, logger) {
		const cleaned = {};
		for (const [key, value] of Object.entries(policy)) {
			let parsed;
			try {
				parsed = npa(key);
			} catch {
				logger.warn(
					chalk.yellow('%s WARN %s: ignoring unparseable entry "%s"'),
					BIN,
					source,
					key
				);
				continue;
			}
			const nameOnly = parsed.rawSpec === "" || parsed.rawSpec === "*";
			// 不带版本的包名被 npa 解析为 tag latest, 按名称处理
			if (
				!nameOnly &&
				(parsed.type === "tag" ||
					(parsed.type === "range" && !isExactVersionDisjunction(parsed.fetchSpec)))
			) {
				logger.warn(
					chalk.yellow(
						'%s WARN %s: ignoring "%s", use the package name or exact versions joined by "||"'
					),
					BIN,
					source,
					key
				);
				continue;
			}
			if (value !== true && value !== false) continue;
			cleaned[key] = value;
		}
		return Object.keys(cleaned).length ? cleaned : null;
	}

	// identity: { name, version } 来自 registry; { git } 为 git 依赖解析出的地址(含 #sha); { url } 为 tarball url
	// 返回 true 放行, false 明确拒绝, null 未审核; 同时命中放行与拒绝时拒绝优先
	api.check = (policy, identity) => {
		if (!policy) return null;
		let allowed = false;
		for (const [key, value] of Object.entries(policy)) {
			if (!matches(key, identity)) continue;
			if (value === false) return false;
			allowed = true;
		}
		return allowed || null;
	};

	// git 与 url 两侧都先去掉凭据: 新写入的键不带凭据, 已写入的旧键与依赖声明可能带
	function matches(key, identity) {
		let parsed;
		try {
			parsed = npa(utils.stripUrlAuth(key));
		} catch {
			return false;
		}
		if (identity.git) {
			if (parsed.type !== "git") return false;
			const target = npa(utils.stripUrlAuth(identity.git));
			if (repoId(parsed) !== repoId(target)) return false;
			return !parsed.gitCommittish || parsed.gitCommittish === target.gitCommittish;
		}
		if (identity.url) {
			return (
				parsed.type === "remote" && parsed.fetchSpec === utils.stripUrlAuth(identity.url)
			);
		}
		if (!["version", "range", "tag"].includes(parsed.type) || parsed.name !== identity.name)
			return false;
		if (parsed.rawSpec === "" || parsed.rawSpec === "*") return true;
		return parsed.fetchSpec.split("||").some(version => version.trim() === identity.version);
	}

	function repoId(parsed) {
		if (parsed.hosted)
			return `${parsed.hosted.domain}/${parsed.hosted.user}/${parsed.hosted.project}`.toLowerCase();
		return String(parsed.fetchSpec)
			.replace(/^git\+/, "")
			.replace(/\.git$/, "")
			.toLowerCase();
	}

	// 按依赖声明与 package.json 推出比对用的身份; 本地目录与 tarball 文件由用户控制, 不受策略限制, 返回 null
	api.identityOf = (originType, realPkg, originSpec) => {
		if (["file", "directory"].includes(originType)) return null;
		if (originType === "git") return { git: realPkg._resolved || originSpec };
		if (originType === "remote") return { url: originSpec };
		return { name: realPkg.name, version: realPkg.version };
	};

	// 写入 allowScripts 与 _scriptsOwner 时使用的键; 不能带凭据, package.json 会被提交
	api.keyOf = (identity, pin = true) => {
		if (identity.git) {
			const git = utils.stripUrlAuth(identity.git);
			return pin ? git : git.replace(/#.*$/, "");
		}
		if (identity.url) return utils.stripUrlAuth(identity.url);
		return pin ? `${identity.name}@${identity.version}` : identity.name;
	};

	// 依赖的脚本是否可以执行; 不能执行时记入 skipped, 由 report 在安装结束时汇总
	api.allow = (options, identity, { displayName, name, scripts }) => {
		if (!identity) return true;
		const state = api.ensure(options);
		if (state.allowAll) return true;
		const result = api.check(state.policy, identity);
		if (result === true || (result === null && state.allowUnreviewed)) return true;
		const key = api.keyOf(identity);
		// git 依赖的构建与它自身的安装脚本各审核一次, 合并成一条
		const existing = state.skipped.find(item => item.key === key && item.name === name);
		if (existing) {
			existing.scripts = [...new Set(existing.scripts.concat(scripts))];
		} else {
			state.skipped.push({ displayName, name, scripts, key, denied: result === false });
		}
		return false;
	};

	// 双引号在 POSIX shell, PowerShell 与 cmd.exe 中都能括住空格与 ^ < > | , = 等字符
	const shellArg = arg => (/^[\w@:./~-]+$/.test(arg) ? arg : `"${arg}"`);

	// 打印并清空本次跳过的列表; 严格模式下有未审核的包时返回错误, 由调用方计入失败
	api.report = options => {
		const state = options.scriptPolicy;
		if (!state || state.skipped.length === 0) return null;
		const pending = state.skipped.filter(item => !item.denied);
		state.skipped.length = 0;
		if (pending.length === 0) return null;
		const logger = options.console;
		const print = state.strict ? logger.error : logger.warn;
		print(
			chalk.yellow(
				"%s package(s) have install scripts that are not in allowScripts and were %s:"
			),
			pending.length,
			state.strict ? "blocked" : "skipped"
		);
		for (const item of pending) {
			print(chalk.yellow("  - %s (%s)"), item.displayName, item.scripts.join(", "));
		}
		if (options.globalSpec) {
			// approve-scripts 与 rebuild 不支持 -g; 命令行的 --allow-scripts 整体覆盖 ~/.nprc, 重装时要带上已放行的条目
			const allowed = Object.keys(state.policy || {}).filter(
				key => state.policy[key] === true
			);
			const keys = [...new Set([...allowed, ...pending.map(item => item.key)])].join(",");
			print(
				chalk.yellow("review them, then reinstall with: %s-x install -g %s %s"),
				BIN,
				shellArg(`--allow-scripts=${keys}`),
				shellArg(options.globalSpec)
			);
		} else {
			const names = [...new Set(pending.map(item => item.name))].join(" ");
			print(
				chalk.yellow("review them, then run: %s-x approve-scripts %s && %s-x rebuild %s"),
				BIN,
				names,
				BIN,
				names
			);
		}
		if (!state.strict) return null;
		const err = new Error(
			`install scripts of ${pending.length} package(s) are not reviewed in allowScripts`
		);
		err.code = "EALLOWSCRIPTS";
		return err;
	};

	const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall"];
	// 与 pacote 一致: 声明了这些脚本或 workspaces 的 git 仓库才先安装依赖再打包
	const GIT_PREPARE_SCRIPTS = [
		"postinstall",
		"build",
		"preinstall",
		"install",
		"prepack",
		"prepare",
	];

	// 本地子依赖沿用 Git 声明者的审批身份, 但不会执行仓库的构建阶段.
	api.installedBuildScripts = (pkg, identity) =>
		identity.git && identity.git === pkg._resolved ? api.gitBuildScripts(pkg) : [];

	api.gitBuildScripts = pkg => {
		const scripts = pkg.scripts || {};
		const triggers = GIT_PREPARE_SCRIPTS.filter(script => scripts[script]);
		if (triggers.length) return triggers;
		return pkg.workspaces ? ["workspaces"] : [];
	};

	// 包会执行的安装脚本; 没有 install 但有 binding.gyp 时与 npm 一致隐式执行 node-gyp rebuild
	api.pendingScripts = async (realPkg, dir) => {
		const scripts = realPkg.scripts || {};
		const pending = INSTALL_SCRIPTS.filter(script => scripts[script]);
		if (!pending.includes("install") && (await utils.exists(path.join(dir, "binding.gyp"))))
			pending.push("install");
		return pending;
	};

	return api;
};
