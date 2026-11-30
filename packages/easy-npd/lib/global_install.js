"use strict";

/**
 * impl npm install -g pkg1[, pkg2, ...]
 */

const path = require("path");
const fs = require("fs/promises");
const chalk = require("chalk");
const normalizeBin = require("npm-normalize-package-bin");
const npa = require("./npa");
const installLocal = require("./local_install");
const utils = require("./utils");
const download = require("./download");
const bin = require("./bin");
const formatInstallOptions = require("./format_install_options");
const allowScripts = require("./allow_scripts");
const { checkPackage } = require("./install");

module.exports = async (options, context) => {
	const pkgs = options.pkgs || [];
	const globalTargetDir = options.targetDir;
	const globalBinDir = options.binDir;
	options.pkgs = [];
	options.targetDir = null;
	options.binDir = null;

	const opts = Object.assign({}, options);
	const globalModules = path.join(globalTargetDir, "node_modules");
	if (pkgs.length) await utils.mkdirp(globalModules);
	context.nested.update(pkgs.map(pkg => `${pkg.name}@${pkg.version}`));
	// 一个全局包失败不影响其余包, 结束时汇总
	const failures = [];
	for (const pkg of pkgs) {
		let workDir;
		let keepBackup = false;
		try {
			const { name: pkgName, alias, version } = pkg;

			workDir = await fs.mkdtemp(path.join(globalModules, ".npd-global-"));
			const tmpDir = path.join(workDir, "download");

			const installOptions = formatInstallOptions(
				Object.assign({}, opts, { storeDir: tmpDir, cache: {} })
			);

			const logName = alias ? `${alias}(${pkgName})` : pkgName || utils.redactUrl(version);
			console.info(chalk.gray(`Downloading ${logName} to ${tmpDir}`));
			const p = npa(pkg.name ? `${pkg.name}@${pkg.version}` : pkg.version, {
				where: options.root,
				nested: context.nested,
			});
			const result = await download(p, installOptions);
			checkPackage(result.package, p.raw, installOptions);

			// read the real package.json and get the pakcage's name
			const realPkg = await utils.readJSON(path.join(result.dir, "package.json"));
			// add `node_modules` in the last to ensure `module.paths` contains storeDir
			const targetDir = path.join(globalModules, alias || realPkg.name);

			console.info(
				chalk.gray(`Installing ${realPkg.name}'s dependencies to ${targetDir}/node_modules`)
			);
			const pkgOptions = Object.assign({}, opts, {
				root: targetDir,
				// don't install devDeps
				production: true,
				// --only / --include / --omit 选的是用户项目的字段, 被装的包只装 dependencies 与 optionalDependencies
				rootFields: null,
				// allowScripts 汇总按它给出重装命令
				globalSpec: pkg.arg ? pkg.arg.raw : p.raw,
			});
			// 被装的包不是用户的项目: 它声明的本地依赖与 overrides 按不受信处理, 脚本要放行它本身(registry 身份)才执行; 用户指定的本地目录除外
			const identity = allowScripts.identityOf(p.type, result.package, p.fetchSpec);
			if (identity) {
				pkgOptions.rootDeclarer = {
					where: targetDir,
					trustedLocal: false,
					scriptIdentity: identity,
				};
			}

			await replaceGlobalPackage({
				globalModules,
				workDir,
				targetDir,
				candidate: result.dir,
				binDir: globalBinDir,
				pkg: realPkg,
				pkgOptions,
				context,
			});
		} catch (err) {
			keepBackup = err.globalRollbackFailed;
			if (err.code === utils.INSTALL_FAILURES_CODE) {
				failures.push(...err.failures);
			} else {
				failures.push({
					displayName: pkg.arg ? pkg.arg.raw : `${pkg.name}@${pkg.version}`,
					error: err,
				});
			}
		} finally {
			if (workDir && !keepBackup) await utils.rimraf(workDir);
		}
	}
	if (failures.length > 0) throw utils.installFailuresError(failures);
};

async function replaceGlobalPackage({
	globalModules,
	workDir,
	targetDir,
	candidate,
	binDir,
	pkg,
	pkgOptions,
	context,
}) {
	const lockFile = path.join(globalModules, ".npd-global-install.lock");
	const lock = await fs.open(lockFile, "wx").catch(err => {
		if (err.code !== "EEXIST") throw err;
		throw utils.userError(`another global install is using ${globalModules}`);
	});
	const previous = path.join(workDir, "previous");
	let oldMoved = false;
	let newPlaced = false;
	try {
		const realTarget = await fs.realpath(targetDir).catch(err => {
			if (err.code !== "ENOENT") throw err;
		});
		const oldBins = realTarget
			? await utils.findBinsPointingTo(binDir, [targetDir, realTarget])
			: [];
		await utils.mkdirp(path.dirname(targetDir));
		oldMoved = await moveIfPresent(targetDir, previous);
		console.info(chalk.gray(`Copying ${candidate} to ${targetDir}`));
		await fs.rename(candidate, targetDir);
		newPlaced = true;

		// 在最终路径安装依赖。Windows junction 和脚本记录的绝对路径都保持有效。
		await installLocal(pkgOptions, context);
		await replaceGlobalBins(pkg, targetDir, binDir, oldBins, pkgOptions);
	} catch (error) {
		try {
			if (newPlaced) await utils.rimraf(targetDir);
			if (oldMoved) await fs.rename(previous, targetDir);
		} catch (restoreError) {
			throw rollbackError(error, restoreError, workDir);
		}
		throw error;
	} finally {
		await lock.close();
		await fs.rm(lockFile, { force: true });
	}
}

async function replaceGlobalBins(pkg, targetDir, binDir, oldBins, options) {
	const names = Object.keys(normalizeBin({ ...pkg }).bin || {});
	const changed = new Set(oldBins);
	for (const name of names) {
		for (const suffix of ["", ".cmd", ".ps1"]) {
			changed.add(path.join(binDir, name + suffix));
		}
	}
	if (!changed.size) return;
	await utils.mkdirp(binDir);
	const backup = await fs.mkdtemp(path.join(binDir, ".npd-bins-"));
	const processed = new Map();
	let keepBackup = false;
	try {
		for (const file of changed) {
			const saved = path.join(backup, path.basename(file));
			processed.set(file, (await moveIfPresent(file, saved)) ? saved : undefined);
		}
		await bin(targetDir, pkg, targetDir, { ...options, binDir });
	} catch (error) {
		try {
			for (const [file, saved] of processed) {
				await utils.rimraf(file);
				if (saved) await fs.rename(saved, file);
			}
		} catch (restoreError) {
			keepBackup = true;
			throw rollbackError(error, restoreError, backup);
		}
		throw error;
	} finally {
		if (!keepBackup) await utils.rimraf(backup);
	}
}

async function moveIfPresent(source, target) {
	try {
		await fs.rename(source, target);
		return true;
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		return false;
	}
}

function rollbackError(error, restoreError, backup) {
	return Object.assign(
		utils.userError(`global installation failed and could not be restored, backup: ${backup}`, {
			cause: new AggregateError([error, restoreError]),
		}),
		{ globalRollbackFailed: true }
	);
}
