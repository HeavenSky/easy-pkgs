"use strict";

const path = require("path");
const fs = require("fs/promises");
const chalk = require("chalk");
const npa = require("npm-package-arg");
const utils = require("../utils");
const allowScripts = require("../allow_scripts");
const npLock = require("../np_lock");

const { cloneSpec, resolvedUrl } = require("../_core/registry/git")(utils, "NPD");

const CNPM_DEP_FIELDS = ["clientDependencies", "buildDependencies", "isomorphicDependencies"];
const PREPARE_TIMEOUT = 30 * 60 * 1000;
// 记录当前安装链上正在准备的仓库; 互相依赖的 git 仓库不靠它会无限递归启动子进程
const NO_PREPARE_ENV = "_NPD_NO_PREPARE_";
module.exports = async (pkg, options) => {
	const { name, raw, displayName } = pkg;
	// np-lock.json 锁定了解析出的 commit 时直接检出它, 不再按分支, tag 或 semver 重新解析
	const locked = npLock.lookup(options.cache.dependenciesTree, raw);
	const lockedSha = locked && /#([a-f0-9]{40})$/.exec(locked._resolved || "")?.[1];
	if (!lockedSha && options.frozenLockfile) throw utils.notLockedError(raw);
	const installed =
		lockedSha && (await utils.getLockedInstall(locked, options, utils.gitSource(lockedSha)));
	if (installed) {
		options.remoteNames[raw] = installed.package.name;
		if (options.lockPackages) options.lockPackages[raw] = installed.package;
		return installed;
	}
	if (options.offline) {
		throw new Error(
			utils.redactUrl(
				`Can't install ${pkg.raw} in offline mode: git packages are always fetched from the network`
			)
		);
	}

	options.gitPackages++;
	options.console.warn(
		chalk.yellow(
			`[${displayName}] install ${name || ""} from git ${raw}, may be very slow, please be patient`
		)
	);
	const tmpDir = await utils.makeSourceWorkDir(options);
	const repoDir = path.join(tmpDir, "repo");
	const packageDir = path.join(tmpDir, "package");
	try {
		const spec = npa(raw);
		if (lockedSha) {
			spec.gitCommittish = lockedSha;
			spec.gitRange = undefined;
		}
		const sha = await cloneSpec(spec, repoDir);
		const resolved = resolvedUrl(spec, sha);
		await prepareRepo(repoDir, resolved, options);
		await utils.copyPackFiles(repoDir, packageDir);
		const res = await utils.copyInstall(packageDir, options, utils.gitSource(sha), {
			_from: raw,
			_resolved: resolved,
		});
		if (name && name !== res.package.name) {
			options.console.warn(
				chalk.yellow(
					`[${displayName}] Package name unmatched: expected ${name} but found ${res.package.name}`
				)
			);
			res.package.name = name;
		}
		// record package name
		options.remoteNames[raw] = res.package.name;
		if (options.lockPackages) options.lockPackages[raw] = res.package;
		return res;
	} catch (err) {
		// git 与子进程的错误只在 stderr 里带真实原因, 附上末尾便于定位
		const stderr = err.stderr
			? `\n${String(err.stderr).trim().split("\n").slice(-5).join("\n")}`
			: "";
		throw new Error(utils.redactUrl(`[${displayName}] ${err.message}${stderr}`), {
			cause: err,
		});
	} finally {
		// clean up
		try {
			await utils.rimraf(tmpDir);
		} catch (err) {
			options.console.warn(
				chalk.yellow(`rmdir git clone dir: ${tmpDir} error: ${err}, ignore it`)
			);
		}
	}
};

module.exports.runPrepareChild = args => require("../cli/install")(args, { gitPrepareChild: true });

// 经审批后，专用子进程安装构建依赖并运行仓库的 prepublish 与 prepare。
async function prepareRepo(dir, resolved, options) {
	const pkgFile = path.join(dir, "package.json");
	const content = await fs.readFile(pkgFile, "utf8");
	const pkg = JSON.parse(content);
	const triggers = allowScripts.gitBuildScripts(pkg);
	if (triggers.length === 0) {
		return;
	}
	if (options.ignoreScripts) {
		return;
	}
	// 构建会安装 devDependencies 并执行仓库内的脚本, 不论触发它的是哪个脚本都要先在 allowScripts 中放行, 未放行时直接按仓库内容打包
	const info = { displayName: pkg.name || resolved, name: pkg.name, scripts: triggers };
	if (!allowScripts.allow(options, { git: resolved }, info)) {
		return;
	}
	const noPrepare = process.env[NO_PREPARE_ENV] ? process.env[NO_PREPARE_ENV].split("\n") : [];
	if (noPrepare.includes(resolved)) {
		options.console.info(
			"[npd:git] skip prepare %s, already preparing in the install chain",
			resolved
		);
		return;
	}
	noPrepare.push(resolved);

	// NODE_ENV=production 会让子进程按 --production 跳过 devDependencies, 构建脚本通常依赖它们;
	// 依赖的安装脚本不执行(与 npm 12 默认不执行未授权的依赖脚本一致), 否则只用于测试的 devDependencies(例如 phantomjs-prebuilt)下载失败也会让整个 git 依赖装不上
	const env = { ...process.env, [NO_PREPARE_ENV]: noPrepare.join("\n") };
	delete env.NODE_ENV;
	const args = [
		"-e",
		"require(process.argv[1]).runPrepareChild(process.argv.slice(2))",
		__filename,
		"--ignore-scripts",
		"--no-lockfile",
	];
	if (options.registry) {
		args.push(`--registry=${options.registry}`);
	}
	// npd 让 buildDependencies 等 cnpm 专有字段覆盖 devDependencies, 仓库里过期的这类字段会装出错误的构建依赖
	// (例如 nunjucks 的 buildDependencies 把 webpack 5 换成 3); npm 忽略这些字段, 安装期间去掉, 打包前写回原文件
	const npmPkg = { ...pkg };
	for (const field of CNPM_DEP_FIELDS) delete npmPkg[field];
	await fs.writeFile(pkgFile, JSON.stringify(npmPkg, null, 2));
	try {
		await utils.spawnWithTimeout(process.execPath, args, {
			cwd: dir,
			env,
			timeout: PREPARE_TIMEOUT,
			name: "git dep preparation",
		});
	} finally {
		await fs.writeFile(pkgFile, content);
	}
}
