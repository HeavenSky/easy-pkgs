"use strict";

const debug = require("debug")("npd:cli:install");
const chalk = require("chalk");
const path = require("path");
const os = require("os");
const util = require("util");
const fs = require("fs/promises");
const { writeFileSync } = require("fs");
const { installLocal, installGlobal, fetchOnly, rebuild } = require("..");
const npa = require("../npa");
const utils = require("../utils");
const { TYPE_FIELDS, fieldOf, parseDepTypes } = require("../dependency_types");
const globalConfig = require("../config");
const { parsePackageName } = require("../alias");
const { LOCAL_TYPES, REMOTE_TYPES, ALIAS_TYPES } = require("../npa_types");
const Context = require("../context");
const mirror = require("../mirror");
const { createResolver: createPackageLockResolver } = require("../lockfile_resolver");
const npLock = require("../np_lock");
const project = require("../_core/spec/project");
const lockUrl = require("../lock_url");
const proxy = require("../proxy");
const runtime = require("../runtime");
const allowScripts = require("../allow_scripts");
const foreignConfig = require("../foreign_config");
const npConfig = require("../np_config");
const cliProfile = require("./profile");
const help = require("./help");

const { parse, getSkippedDepFields, getVersionSavePrefix, getIgnoreScripts } =
	require("../_core/cli/install")("npd", cliProfile, require("./options"), utils, debug);

// mode: install, 或由 npd-x fetch / npd-x rebuild 转入的 fetch, rebuild
module.exports = async function install(args, { rethrow = false, ...options } = {}) {
	try {
		await require("../_core/registry/schedule").cli(signal =>
			main(args, { ...options, signal })
		);
	} catch (err) {
		if (err.code === "ABORT_ERR" && process.exitCode)
			return utils.exitAfterFlush(process.exitCode);
		if (rethrow) throw err;
		utils.exitWithError("npd", err);
	}
};

async function main(
	args,
	{
		ignorePkgNames = false,
		signal,
		targets = [],
		ignoreLockfile = false,
		mode = "install",
		beforeInstall,
		gitPrepareChild = false,
	} = {}
) {
	const originalArgv = args;

	const argv = parse(originalArgv);

	if (argv.version) {
		console.log(`${cliProfile.bin()} v${require("../../package.json").version}`);
		process.exit(0);
	}

	if (argv.help) {
		console.log(
			mode === "fetch" ? help.fetch() : mode === "rebuild" ? help.rebuild() : help.install()
		);
		process.exit(0);
	}

	const cacheMode = require("./options").cacheMode(argv["cache-mode"], npConfig).value;
	const { only, include, omit, omitted, installTypes, rootFields, omitTreeOptional, omitPeers } =
		project.dependencyPlan(argv, { parseDepTypes, fieldOf });
	// minimist 把 --no-write 解析为 write: false, 它只表示不保存
	const write =
		argv.write === undefined || argv.write === false
			? null
			: parseDepTypes(argv.write, "--write");
	if (write && write.length !== 1)
		throw utils.userError("--write takes one type, e.g. --write=dev");
	if (write && argv._.length === 0)
		throw utils.userError("--write needs package names, e.g. npd foo --write=dev");

	// 首个网络请求与子进程启动之前写入, 安装脚本, node-gyp 与 git 通过环境变量继承
	proxy.configure(argv);
	// 下面按 argv 生成的 npm_config_* 会覆盖给安装脚本, 必须用 proxy 转换后的绝对路径
	if (argv.cafile) argv.cafile = process.env.npm_config_cafile;
	runtime.warnIfDegraded();

	const pkgs = [];

	if (ignorePkgNames) {
		// ignore all package names on update
		argv._ = [];
	}

	const context = new Context();
	for (const name of argv._) {
		context.nested.update([name]);
		const [aliasPackageName] = parsePackageName(name, context.nested);
		const p = npa(name, { nested: context.nested });
		// `mozilla/nunjucks#0f8b21b8df7e8e852b2e1889388653b7075f0d09` should be rawSpec
		// `npd foo` 未写版本时 npa 补成 latest tag, 改传 `*` 以便选版时与显式的 `foo@latest` 区分并检查 engines
		let version = p.fetchSpec || p.rawSpec;
		if (p.type === "git") version = p.rawSpec;
		if (p.type === "tag" && !p.rawSpec) version = "*";
		const spec = p.type === ALIAS_TYPES ? p.subSpec : p;
		pkgs.push({
			// alias 与 package.json 里的声明一样拆成真实包名与版本(dependencies.js), 安装时记录的锁键才与 npLock.keyOf 一致
			name: spec.name,
			version: p.type === ALIAS_TYPES ? spec.fetchSpec : version,
			type: p.type,
			alias: aliasPackageName,
			arg: p,
			lockKey: cliLockKey(p, version),
			// 命令行显式写的 tag 与 * 要取最新版本: 不复用锁文件, 也不把这个键写进锁文件
			floating: spec.type === "tag" || spec.fetchSpec === "*",
		});
	}
	if (argv["frozen-lockfile"] && pkgs.length > 0 && !argv.global && mode === "install") {
		throw utils.userError(
			"--frozen-lockfile can not be used with package arguments, they would change np-lock.json"
		);
	}
	if (argv["frozen-lockfile"] && (argv.global || argv.lockfile === false)) {
		throw utils.userError("--frozen-lockfile requires an enabled local np-lock.json");
	}

	const root = process.cwd();
	// 与 npm 一致: 没有 package.json 又没有指定包时报错退出, 不创建 node_modules 与锁文件
	if (
		!argv.global &&
		mode === "install" &&
		pkgs.length === 0 &&
		!(await utils.exists(path.join(root, "package.json")))
	) {
		throw utils.userError(
			`no package.json in ${root}, run ${cliProfile.bin()} inside a project folder or name the packages to install`
		);
	}
	// pnpm-workspace.yaml 与 package.json 的 pnpm 字段; 全局安装没有项目配置
	const pnpmSettings = !argv.global ? foreignConfig.pnpm(root) : {};
	if (targets.length || pnpmSettings.catalog || pnpmSettings.catalogs) {
		const manifest = project.expand(
			await utils.readJSON(path.join(root, "package.json")),
			pnpmSettings,
			rootFields
		);
		if (targets.length) pkgs.push(...project.targets(targets, manifest, rootFields));
	}
	const production = !installTypes.includes("dev");
	let cacheDir = argv.cache === false ? "" : null;
	// support npm_config_cache to change default cache dir
	if (cacheDir === null && process.env.npm_config_cache) {
		cacheDir = process.env.npm_config_cache;
	}
	// --no-cache 优先于 np_cache
	if (process.env.np_cache && argv.cache !== false) {
		cacheDir = process.env.np_cache;
	}
	// 测速缓存与磁盘缓存一样只在 --no-cache 时停用
	const probeCacheDir =
		argv.cache === false
			? ""
			: process.env.np_cache ||
				process.env.npm_config_cache ||
				path.join(os.homedir(), ".np_tarball");
	const offline = !!argv.offline;
	// rebuild 优先用磁盘缓存中的 manifest 与 tgz, 缓存缺失时才联网
	const preferOffline = (mode === "rebuild" || !!argv["prefer-offline"]) && !offline;
	if (offline && cacheDir === "") {
		console.error(
			chalk.red(
				"npd ERROR --offline needs the disk cache, it can not be used with --no-cache"
			)
		);
		process.exit(1);
	}

	let forbiddenLicenses = argv["forbidden-licenses"];
	forbiddenLicenses = forbiddenLicenses ? forbiddenLicenses.split(",") : null;

	// --registry > npm_registry > ~/.nprc > .npmrc
	let registry =
		argv.registry ||
		process.env.npm_registry ||
		npConfig.get("registry") ||
		foreignConfig.registry();
	// 未指定 registry 或指定的是 5 个公共源之一时自动换源, 指定私有源时全部关闭; 指定公共源时它排第一, 其余名次仍按测速
	const preferSource = registry ? mirror.sourceOf(registry) : null;
	const autoMirror = !registry || !!preferSource;
	// for env.npm_config_registry
	registry = registry || "https://registry.npmjs.com";

	const env = {
		npm_config_registry: registry,
		// set npm_config_argv
		// see https://github.com/cnpm/npminstall/issues/121#issuecomment-247836741
		npm_config_argv: JSON.stringify({
			remain: [],
			cooked: originalArgv,
			original: originalArgv,
		}),
		// user-agent
		npm_config_user_agent: globalConfig.userAgent,
	};
	// https://github.com/npm/npm/blob/2005f4ce11f6cdf142f8a77f4f7ee4996000fb57/lib/utils/lifecycle.js#L67
	env.npm_node_execpath = env.NODE = process.env.NODE || process.execPath;
	// 固定为 npd 命令入口: 经 npd-x 分派时 require.main 是 x.js, 依赖脚本用 npm_execpath 执行 install 会被当作子命令解析
	env.npm_execpath = path.join(__dirname, "../../bin/i.js");

	// package's npm script can get root from `env.npm_rootpath`
	env.npm_rootpath = process.env.npm_rootpath || root;

	// npm cli will auto set options to npm_xx env.
	for (const key in argv) {
		const value = argv[key];
		if (value && typeof value === "string") {
			env["npm_config_" + key] = value;
		}
	}

	debug("argv: %j, env: %j", utils.redact(argv), utils.redact(env));

	let binaryMirrors = {};
	let mirrorState;

	if (autoMirror) {
		// offline 与 rebuild 优先离线时不测速, 但仍按公共源处理, 使缓存键与在线时一致
		const probed =
			offline || preferOffline
				? mirror.defaultOrder({ prefer: preferSource })
				: await mirror.probe({
						prefer: preferSource,
						globalOptions: { console },
						cacheDir: probeCacheDir,
						cacheMinutes: mirror.parseProbeCacheMinutes(
							argv["probe-cache"] ?? process.env.np_probe_cache
						),
					});
		binaryMirrors = probed.binaryMirrorConfig?.mirrors?.china;
		if (!binaryMirrors) {
			try {
				binaryMirrors = await utils.getBinaryMirrors(registry, { offline, preferOffline });
			} catch (err) {
				console.warn(
					chalk.yellow("npd WARN load binary mirror config error: %s"),
					err.message
				);
				binaryMirrors = {};
			}
		}
		const binaryEnvs = { ...binaryMirrors.ENVS };
		mirrorState = mirror.create({
			probe: probed.probe,
			order: probed.order,
			binaryOrder: probed.binaryOrder,
			binaryEnvs,
		});
		if (!preferSource) {
			registry = mirrorState.registry;
			env.npm_config_registry = registry;
		}
		if (probed.binaryOrder[0] === "mirror") {
			Object.assign(env, binaryEnvs);
		}
		console.info(
			chalk.gray("npd registry: %s, binary: %s%s"),
			probed.order.join(" > "),
			probed.binaryOrder.join(" > "),
			probed.cached ? " (cached)" : ""
		);
	}

	const config = {
		signal,
		cacheMode,
		root,
		catalogSettings: pnpmSettings,
		registry,
		pkgs,
		production,
		cacheDir,
		refreshCache: argv["refresh-cache"],
		offline,
		preferOffline,
		mirror: mirrorState,
		env,
		binaryMirrors,
		forbiddenLicenses,
	};
	config.ignoreScripts = gitPrepareChild || argv["ignore-scripts"] || getIgnoreScripts();
	config.gitPrepareChild = gitPrepareChild;
	config.scriptPolicy = gitPrepareChild
		? allowScripts.empty()
		: allowScripts.load({ root, global: !!argv.global, argv, pnpm: pnpmSettings });
	config.rebuild = mode === "rebuild";
	config.foregroundScripts = argv["foreground-scripts"];
	config.ignoreOptionalDependencies = omitTreeOptional;
	config.ignoreRootOptionalDependencies = omitted.has("optional");
	config.detail = argv.detail;
	config.trace = argv.trace;
	config.engineStrict = argv["engine-strict"];
	config.legacyPeerDeps = omitPeers;
	config.registryOnly = argv["registry-only"];
	if (argv.global) {
		// make sure show detail on global install
		config.detail = true;
	}
	config.rootFields = rootFields;

	process.on("exit", code => {
		if (code !== 0) {
			writeFileSync(
				path.join(root, "npd-debug.log"),
				util.inspect(utils.redact(config), { depth: 2 })
			);
		}
	});

	const lockfilePath = argv["from-package-lock"];
	if (lockfilePath) {
		if (argv.global || mode !== "install" || pkgs.length > 0 || argv["frozen-lockfile"]) {
			throw utils.userError("--from-package-lock requires a full local installation");
		}
		// 加载失败必须中止: 回退到联网解析会装出与 lockfile 不一致的版本且退出码为 0
		try {
			const lockfileData = await fs.readFile(lockfilePath, "utf8");
			config.packageLock = createPackageLockResolver(JSON.parse(lockfileData));
		} catch (error) {
			throw utils.userError(`load lockfile from ${lockfilePath} error: ${error.message}`, {
				cause: error,
			});
		}
	}

	// 默认读写 <root>/np-lock.json; --from-package-lock 与 -g 有各自的版本来源, 不使用它
	let lockState = null;
	// 与 easy-np 共用同一份锁文件, 开关也读同一个 config.np.lockfile
	const rootPkg = await utils.readJSON(path.join(root, "package.json"));
	lockUrl.assertManifest(rootPkg, true);
	const rootConfig = rootPkg.config?.np || {};
	// 取第一个有配置的来源: --lockfile / --no-lockfile > --frozen-lockfile > 环境变量 np_lockfile > config.np.lockfile > npm 与 pnpm 配置; npd 入口的 --no-lockfile 已作为命令行参数传入
	const lockfileEnabled =
		[
			argv.lockfile,
			argv["frozen-lockfile"] || undefined,
			foreignConfig.toBool(process.env.np_lockfile),
			rootConfig.lockfile,
			foreignConfig.lockfile(pnpmSettings),
		].find(value => typeof value === "boolean") ?? true;
	const foreign = argv.global || lockfilePath ? [] : await npLock.foreignLockfiles(root);
	let npLockUsed = false;
	if (!argv.global && !lockfilePath && lockfileEnabled) {
		const lockExists = await npLock.exists(root);
		if (argv["frozen-lockfile"] && !lockExists) {
			throw utils.userError(`--frozen-lockfile requires ${npLock.LOCKFILE_NAME} in ${root}`);
		}
		npLockUsed = lockExists;
		if (lockExists && foreign.length > 0 && mode === "install") {
			console.warn(
				chalk.yellow(
					"npd WARN both %s and %s exist, they are updated separately and may lock different versions"
				),
				npLock.LOCKFILE_NAME,
				foreign.join(", ")
			);
		}
		if (lockExists || foreign.length === 0) {
			const snapshot = { text: null };
			const previous = lockExists ? await npLock.read(root, snapshot) : {};
			// npd-x update 要升级到范围内的最新版本, 不复用已锁定的版本
			config.dependenciesTree =
				ignoreLockfile && !argv["frozen-lockfile"] ? {} : { ...previous };
			for (const pkg of pkgs) {
				if (targets.length)
					delete config.dependenciesTree[npLock.keyOf(pkg.name, pkg.version)];
				else if (pkg.floating && pkg.lockKey) delete config.dependenciesTree[pkg.lockKey];
			}
			config.lockPackages = {};
			config.frozenLockfile = !!argv["frozen-lockfile"];
			// 锁文件与 easy-np 共用, easy-np 在 workspace 根记录全部成员的依赖; 按完整安装覆盖会删掉它们
			// np-x 还把 pnpm-workspace.yaml 的 packages 当作 workspaces, 这里不论入口都要识别
			const pnpmPackages = foreignConfig.pnpm(root).packages;
			lockState = {
				previous,
				snapshot,
				workspaces:
					!!rootPkg.workspaces ||
					(Array.isArray(pnpmPackages) && pnpmPackages.length > 0),
			};
		}
	}
	// 没读 np-lock.json(不存在, 或锁文件关闭, 包括 npd 默认带的 --no-lockfile)时, npm 的锁文件同样没被使用
	const npmLock =
		mode === "install" &&
		!npLockUsed &&
		foreign.find(name => name === "npm-shrinkwrap.json" || name === "package-lock.json");
	if (npmLock) {
		console.warn(
			chalk.yellow(
				"npd WARN %s is not used, pass --from-package-lock=%s to install the versions it locks"
			),
			npmLock,
			npmLock
		);
	}
	if (rootPkg.workspaces && !argv.global) {
		console.warn(
			chalk.yellow(
				"npd WARN workspaces are not supported, only dependencies of %s are installed"
			),
			path.join(root, "package.json")
		);
	}

	if (mode === "fetch") {
		if (argv.global || pkgs.length === 0) {
			throw utils.userError("npd-x fetch needs at least one package and does not support -g");
		}
		await fetchOnly(config, context);
		return;
	}

	if (mode === "rebuild" && pkgs.length > 0) {
		if (argv.global) {
			throw utils.userError("npd-x rebuild <pkg> does not support -g");
		}
		config.rebuildSpecs = pkgs.map(pkg => {
			// 只接受包名与版本范围: <name>, <name>@<version>, <name>@<range>
			const bare = pkg.type === "tag" && !pkg.arg.rawSpec;
			if (!pkg.name || (!bare && pkg.type !== "version" && pkg.type !== "range")) {
				throw utils.userError(
					`npd-x rebuild only accepts <name>[@<version range>], got ${pkg.arg.raw}`
				);
			}
			return { raw: pkg.arg.raw, name: pkg.name, range: bare ? null : pkg.version };
		});
		config.env.npm_rootpath = process.env.npm_rootpath || root;
		config.env.INIT_CWD = process.env.INIT_CWD || root;
		await rebuild(config);
		return;
	}

	// -g install to npm's global prefix
	if (argv.global) {
		// support custom prefix for global install
		const meta = utils.getGlobalInstallMeta(argv.prefix);
		config.targetDir = meta.targetDir;
		config.binDir = meta.binDir;
		await installGlobal(config, context);
	} else {
		if (pkgs.length === 0) {
			if (config.production) {
				// warning when `${root}/node_modules` exists
				const nodeModulesDir = path.join(root, "node_modules");
				if (await utils.exists(nodeModulesDir)) {
					const dirs = await fs.readdir(nodeModulesDir);
					// ignore [ '.bin', 'node' ], it will install first by https://github.com/cnpm/nodeinstall
					if (
						!(
							dirs.length === 2 &&
							dirs.indexOf(".bin") >= 0 &&
							dirs.indexOf("node") >= 0
						)
					) {
						console.error(
							chalk.yellow(
								`npd WARN node_modules exists: ${nodeModulesDir}, contains ${dirs.length} dirs`
							)
						);
					}
				}
			}
			const pkgFile = path.join(root, "package.json");
			const exists = await utils.exists(pkgFile);
			if (!exists) {
				console.warn(chalk.yellow(`npd WARN package.json does not exist: ${pkgFile}`));
			}
		}
		// npd --only foo 会把本想安装的包名 foo 当作类型: 自定义类型在 package.json 中没有对应字段时报错
		if (pkgs.length === 0) {
			for (const type of new Set([...only, ...include, ...omit])) {
				if (!TYPE_FIELDS[type] && !rootPkg[fieldOf(type)]) {
					throw utils.userError(`no ${fieldOf(type)} in package.json for type "${type}"`);
				}
			}
		}
		// 只在没有 --only 的完整安装时提示; 有跳过的字段时锁文件按部分安装只追加, 保留用 --include 安装时记下的条目
		const skippedDepFields =
			pkgs.length === 0 && only.length === 0 ? getSkippedDepFields(rootPkg, rootFields) : [];
		if (skippedDepFields.length > 0) {
			console.warn(
				chalk.yellow(
					"npd WARN %s in package.json are not installed, pass --include=%s to install them"
				),
				skippedDepFields.join(", "),
				skippedDepFields.map(field => field.replace(/Dependencies$/, "")).join(",")
			);
		}
		await beforeInstall?.();
		await installLocal(config, context);
		const saved = [];
		// 默认保存到 dependencies, --write=<type> 保存到对应字段, --no-save 不修改 package.json
		if (pkgs.length > 0 && !targets.length && !argv["no-save"]) {
			const field = write ? fieldOf(write[0]) : "dependencies";
			saved.push(
				...(await updateDependencies(
					root,
					pkgs,
					field,
					argv["write-exact"],
					config.remoteNames
				))
			);
		}
		if (saved.length)
			require("../_core/plan/graph")(utils.getPackagesDir(config.storeDir), config, []);
		relockSavedPackages(lockState, config, pkgs, saved);
		await writeLockfile(root, lockState, config, {
			full:
				pkgs.length === 0 &&
				only.length === 0 &&
				omitted.size === 0 &&
				skippedDepFields.length === 0,
		});
	}
}

// 必须等于安装时记录锁文件条目所用的键, 否则保存后改挂锁键时静默找不到条目
function cliLockKey(p, version) {
	if (LOCAL_TYPES.includes(p.type)) return null;
	if (!p.name) return version;
	if (p.type === ALIAS_TYPES) return npLock.keyOf(p.name, p.rawSpec);
	return npLock.keyOf(p.name, version);
}

function relockSavedPackages(lockState, config, pkgs, saved) {
	if (!lockState) return;
	const { lockPackages } = config;
	const moved = new Map();
	for (const { item, saveName, saveSpec } of saved) {
		const key = saveName && npLock.keyOf(saveName, saveSpec);
		if (key && item.lockKey) moved.set(item.lockKey, key);
	}
	// 非浮动的旧键保留: 传递依赖可能也用到它, 删掉后下次 --frozen-lockfile 会报缺失; 下次完整安装自然清掉
	for (const [from, to] of moved) {
		if (from === to || !lockPackages[from]) continue;
		lockPackages[to] = lockPackages[from];
	}
	for (const item of pkgs) {
		if (!item.floating || !item.lockKey || moved.get(item.lockKey) === item.lockKey) continue;
		delete lockPackages[item.lockKey];
		delete lockState.previous[item.lockKey];
	}
}

// 完整安装用本次实际用到的条目覆盖锁文件; 部分安装(指定包, --production 等)只追加, 保留其余条目
async function writeLockfile(root, lockState, config, { full }) {
	if (!lockState || config.frozenLockfile) return;
	const packages =
		full && !lockState.workspaces
			? config.lockPackages
			: { ...lockState.previous, ...config.lockPackages };
	if (await npLock.write(root, packages, lockState.snapshot)) {
		console.info(chalk.gray("npd %s updated"), npLock.LOCKFILE_NAME);
	}
}

async function updateDependencies(root, pkgs, propName, saveExact, remoteNames) {
	const pkgFile = path.join(root, "package.json");
	const pkg = await utils.readJSON(pkgFile);
	const deps = (pkg[propName] = pkg[propName] || {});
	const saved = [];
	let savePrefix = saveExact ? "" : undefined;
	for (const item of pkgs) {
		let saveName;
		let saveSpec;
		if (REMOTE_TYPES.includes(item.type)) {
			// if install from remote or git and don't specified name
			// get package's name from `remoteNames`
			saveName = item.name || remoteNames[item.version];
			saveSpec = item.version;
		} else if (item.type === "file") {
			saveName = remoteNames[item.version];
			saveSpec = item.arg.saveSpec;
		} else if (item.type === ALIAS_TYPES) {
			saveName = item.alias;
			saveSpec = item.arg.rawSpec;
		} else {
			let version;
			if (LOCAL_TYPES.includes(item.type)) {
				const itemPkg = await utils.readJSON(path.join(item.version, "package.json"));
				saveName = itemPkg.name;
				version = itemPkg.version;
			} else {
				// registry 包的名字与版本取自 registry 解析结果(store 目录名); tarball 里的 package.json 可以自称任意包
				saveName = item.name;
				const pkgDir = path.join(root, "node_modules", item.name);
				const stored = utils.parsePackageStorePath(
					await fs.realpath(pkgDir).catch(() => pkgDir)
				);
				version = stored
					? stored.version
					: (await utils.readJSON(path.join(pkgDir, "package.json"))).version;
			}

			// If install with `npd foo`, the type is tag but rawSpec is empty string
			if (item.arg.type === "tag" && item.arg.rawSpec) {
				saveSpec = item.arg.rawSpec;
			} else {
				savePrefix = savePrefix ?? getVersionSavePrefix();
				saveSpec = `${savePrefix}${version}`;
			}
		}
		if (!saveName || !saveSpec) {
			throw utils.userError(
				`could not determine how to save ${utils.redactUrl(item.arg.raw)}`
			);
		}
		deps[saveName] = saveSpec;
		saved.push({ item, saveName, saveSpec });
	}
	// sort pkg[propName]
	const newDeps = {};
	for (const key of Object.keys(deps).sort()) {
		newDeps[key] = deps[key];
	}
	pkg[propName] = newDeps;
	await fs.writeFile(pkgFile, JSON.stringify(pkg, null, 2) + "\n");
	return saved;
}

module.exports.parseOptions = require("./options").install;
