/**
 * impl npm install -g pkg1[, pkg2, ...]
 */

const path = require("node:path");
const fs = require("node:fs/promises");
const chalk = require("chalk");
const normalizeBin = require("npm-normalize-package-bin");
const { lock } = require("proper-lockfile");
const npa = require("./npa");
const installLocal = require("./local_install");
const utils = require("./utils");
const download = require("./download");
const bin = require("./bin");
const formatInstallOptions = require("./format_install_options");
const allowScripts = require("./allow_scripts");
const Context = require("./context");

module.exports = async (options, context = new Context()) => {
	const pkgs = options.pkgs || [];
	const globalTargetDir = options.targetDir;
	const globalBinDir = options.binDir;
	const opts = { ...options, pkgs: [], targetDir: null, binDir: null };

	const modules = path.join(globalTargetDir, "node_modules");
	await utils.mkdirp(modules);
	context.nested.update(pkgs.map(pkg => `${pkg.name}@${pkg.version}`));
	// 一个全局包失败不影响其余包, 结束时汇总
	const failures = [];
	for (const pkg of pkgs) {
		let tmpDir;
		let preserveBackup = false;
		try {
			const { name: pkgName, alias } = pkg;
			tmpDir = await fs.mkdtemp(path.join(modules, ".np-global-"));

			const installOptions = formatInstallOptions(
				Object.assign({}, opts, { storeDir: tmpDir, cache: {} })
			);

			const logName = alias ? `${alias}(${pkgName})` : `${pkgName}`;
			console.info(chalk.gray(`Downloading ${logName} to ${tmpDir}`));
			const p = npa(pkg.name ? `${pkg.name}@${pkg.version}` : pkg.version, {
				where: options.root,
				nested: context.nested,
			});
			const result = await download(p, installOptions);

			const realPkg = result.package;
			const targetDir = path.join(modules, alias || realPkg.name);
			utils.checkPackageRestrictions(realPkg, installOptions, logName);
			const pkgOptions = Object.assign({}, opts, {
				root: targetDir,
				// don't install devDeps
				production: true,
				// --only / --include / --omit 选的是用户项目的字段, 被装的包只装 dependencies 与 optionalDependencies
				rootFields: null,
				// allowScripts 汇总按它给出重装命令
				globalSpec: pkg.arg ? pkg.arg.raw : p.raw,
				global: true,
			});
			// 被装的包作为它的本地依赖的声明者: 身份取 registry 解析结果(包内 package.json 可以冒充其他包), 本地路径安装的包由用户指定, 保持受信
			const identity = allowScripts.identityOf(p.type, result.package, p.fetchSpec);
			if (identity) {
				pkgOptions.globalRootDeclarer = {
					where: targetDir,
					trustedLocal: false,
					scriptIdentity: identity,
				};
			}

			await replaceGlobal({
				modules,
				candidate: result.dir,
				targetDir,
				pkg: realPkg,
				options: pkgOptions,
				tmpDir,
				binDir: globalBinDir,
				context,
			});
		} catch (err) {
			preserveBackup = err.recoveryDir === tmpDir;
			if (err.code === utils.INSTALL_FAILURES_CODE) {
				failures.push(...err.failures);
			} else {
				failures.push({
					displayName: pkg.arg ? pkg.arg.raw : `${pkg.name}@${pkg.version}`,
					error: err,
				});
			}
		} finally {
			if (tmpDir && opts.mirror) {
				for (const dir of opts.mirror.binaryPackages.keys()) {
					if (dir.startsWith(tmpDir + path.sep)) opts.mirror.binaryPackages.delete(dir);
				}
			}
			if (tmpDir && !preserveBackup) await utils.rimraf(tmpDir);
		}
	}
	if (failures.length > 0) throw utils.installFailuresError(failures);
};

async function replaceGlobal({
	modules,
	candidate,
	targetDir,
	pkg,
	options,
	tmpDir,
	binDir,
	context,
}) {
	const realModules = await fs.realpath(modules);
	const unlock = await lock(realModules, {
		lockfilePath: path.join(realModules, ".np-global-install.lock"),
		retries: 0,
	});
	const oldDir = path.join(tmpDir, "previous-package");
	const binBackups = new Map();
	const affectedBins = new Set();
	let saved = false;
	let placed = false;
	let binsChanged = false;
	try {
		const oldBins = await utils.packageBins(targetDir, binDir);
		for (const file of oldBins) affectedBins.add(file);
		if (binDir) {
			for (const name of Object.keys(normalizeBin({ ...pkg }).bin || {})) {
				for (const ext of ["", ".cmd", ".ps1"]) {
					affectedBins.add(path.join(binDir, name + ext));
				}
			}
		}
		for (const file of affectedBins) {
			const stat = await fs.lstat(file).catch(ignoreMissing);
			if (!stat) continue;
			binBackups.set(
				file,
				stat.isSymbolicLink()
					? { link: await fs.readlink(file) }
					: { content: await fs.readFile(file), mode: stat.mode }
			);
		}
		await utils.mkdirp(path.dirname(targetDir));
		saved = await fs.rename(targetDir, oldDir).then(() => true, ignoreMissing);
		await fs.rename(candidate, targetDir);
		placed = true;
		const snapshots = options.mirror?.binaryPackages;
		if (snapshots?.has(candidate)) {
			snapshots.set(targetDir, snapshots.get(candidate));
			snapshots.delete(candidate);
		}

		// 在最终目录构建, 使 Windows junction 与脚本记录的绝对路径在安装后仍有效
		console.info(
			chalk.gray(`Installing ${pkg.name}'s dependencies to ${targetDir}/node_modules`)
		);
		await installLocal(options, context);

		options.binDir = binDir;
		binsChanged = true;
		for (const file of oldBins) await utils.rimraf(file);
		await bin(targetDir, pkg, targetDir, options);
	} catch (err) {
		try {
			if (placed) await utils.rimraf(targetDir);
			if (saved) await fs.rename(oldDir, targetDir);
			if (binsChanged) {
				for (const file of affectedBins) {
					await fs.rm(file, { force: true });
					const backup = binBackups.get(file);
					if (!backup) continue;
					if (backup.link !== undefined) await fs.symlink(backup.link, file);
					else await fs.writeFile(file, backup.content, { mode: backup.mode });
				}
			}
		} catch (rollbackErr) {
			const error = new Error(
				`Global install rollback failed. Previous package data may be in ${tmpDir}`,
				{ cause: rollbackErr }
			);
			error.recoveryDir = tmpDir;
			throw error;
		}
		throw err;
	} finally {
		if (placed && options.mirror) {
			for (const dir of options.mirror.binaryPackages.keys()) {
				if (dir === targetDir || dir.startsWith(targetDir + path.sep))
					options.mirror.binaryPackages.delete(dir);
			}
		}
		await unlock();
	}
}

function ignoreMissing(error) {
	if (error.code !== "ENOENT") throw error;
}
