"use strict";

const debug = require("debug")("npd:download:npm");
const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { Transform } = require("stream");
const semver = require("semver");
const get = require("../get");

const { MIRROR_ATTEMPTS } = get;
const utils = require("../utils");
const getExpectedDigest = require("../_core/registry/digest");
const schedule = require("../_core/registry/schedule");
const raw = require("../_core/store/raw");
const binary = require("../_core/store/binary");
const origin = require("../_core/store/origin");
const installState = require("../install_state");
const prefetch = require("../_core/registry/prefetch");
const config = require("../np_config");
const foreignConfig = require("../foreign_config");

module.exports = async (pkg, options) => {
	const ui = options.progresses?.ui;
	const end = ui?.begin("Resolving", pkg.subSpec || pkg);
	let realPkg;
	try {
		realPkg = pkg.packageLock
			? { ...pkg.packageLock.manifest, _npdPackageLockPath: pkg.packageLock.pkgPath }
			: await resolve(pkg.subSpec || pkg, options);
	} finally {
		end?.();
	}
	ui?.resolve(realPkg);
	const ready = ui?.begin("Preparing", realPkg);
	// download tarball and unzip
	try {
		const info = await download(realPkg, options);
		ui?.resolve(realPkg, true);
		info.package = realPkg;
		return info;
	} finally {
		ready?.();
	}
};

module.exports.resolve = resolve;

async function resolve(pkg, options) {
	const dependenciesTree = options.cache.dependenciesTree;
	// check cache first
	const locked = dependenciesTree[pkg.raw];
	if (locked) {
		if (
			options.frozenLockfile &&
			(locked.name !== pkg.name ||
				!semver.valid(locked.version) ||
				(pkg.type !== "tag" && !semver.satisfies(locked.version, pkg.fetchSpec)) ||
				!locked.dist?.tarball ||
				!getExpectedDigest(locked.dist).digest)
		) {
			throw utils.notLockedError(`${pkg.raw} (missing valid registry resolution)`);
		}
		debug("resolve hit dependencies cache: %s", pkg.raw);
		if (options.lockPackages) options.lockPackages[pkg.raw] = locked;
		return locked;
	}
	if (options.frozenLockfile) {
		throw utils.notLockedError(`[${pkg.displayName}] ${pkg.raw}`);
	}

	return select(pkg, options);
}

const source = require("../_core/registry/identity").createSource({
	config,
	foreignConfig,
	utils,
	trimSlash: true,
});
const { registryFor, identity: registryOrigin, mirrorFor: _getMirror } = source;
const { select, validate, getFullPackageMeta, getTarballStream, closeStream, mergePackageMeta } =
	require("../_core/registry/client")({
		source,
		get,
		utils,
		mirrors: require("../mirror"),
		debug,
		label: "[npd:download:npm]",
	});

module.exports.matchesRegistry = async (dir, pkg, options) => {
	const record = await installState.origin(dir);
	return record?.registry === registryOrigin(pkg.name, options);
};

function archiveIdentity(registry, pkg, lockPath) {
	const input = [
		registry,
		utils.stripUrlAuth(pkg.dist.tarball),
		getExpectedDigest(pkg.dist),
		lockPath,
	];
	return crypto.createHash("sha256").update(JSON.stringify(input)).digest("hex");
}
module.exports.archive = (pkg, options, lockPath) =>
	archiveIdentity(registryOrigin(pkg.name, options), pkg, lockPath);

async function download(pkg, options) {
	await validate(pkg);
	const registry = registryOrigin(pkg.name, options);
	const identity = archiveIdentity(registry, pkg, pkg._npdPackageLockPath);
	const source = `registry.${identity.slice(0, 32)}`;
	const ungzipDir = options.ungzipDir || utils.getPackageStorePath(options.storeDir, pkg, source);

	// 复用下载结果, 状态写入等步骤失败时也会唤醒所有等待方
	const key = `download:${ungzipDir}:${identity}`;
	if (options.cache[key]) {
		const result = await options.cache[key];
		if (options.pristineContent) await mergePackageMeta(pkg, ungzipDir, options);
		return { ...result, exists: true, stage: undefined };
	}
	const pending = schedule.run(options, "archive", registry, () =>
		downloadToStore(pkg, options, ungzipDir, registry, identity)
	);
	options.cache[key] = pending;
	try {
		return await pending;
	} catch (err) {
		delete options.cache[key];
		throw err;
	}
}

async function downloadToStore(pkg, options, ungzipDir, registry, identity) {
	const record = origin.record(pkg, registry, identity);
	if (!options.pristineContent && (await matchesArchive(ungzipDir, identity))) {
		// 上次中断留下的阶段由第一个调用方推进, 复用时仍从磁盘读取脚本与依赖。
		const stage = await utils.getResumeStage(ungzipDir, options);
		await mergePackageMeta(pkg, ungzipDir, options);
		return { exists: true, dir: ungzipDir, stage, origin: record };
	}

	const parent = path.dirname(ungzipDir);
	await utils.mkdirp(parent);
	const stagingRoot = options.ungzipDir ? parent : utils.getPackagesDir(options.storeDir);
	const workDir = await utils.makeWorkDir(stagingRoot, ".d-");
	try {
		const stagedDir = await extractTarball(pkg, options, workDir);
		await mergePackageMeta(pkg, stagedDir, options);
		await binary.prepare(pkg, stagedDir, options);
		// 构图暂存目录只在本次会话中使用. 脚本阶段随最终实例一起登记.
		if (options.pristineContent) {
			await fs.rename(stagedDir, ungzipDir);
		} else if (
			await publishTarball(stagedDir, ungzipDir, path.join(workDir, "previous"), identity)
		) {
			await utils.setInstallDone(ungzipDir, utils.FIRST_INSTALL_STAGE, {
				archive: identity,
				origin: record,
			});
		}
		options.registryPackages++;
		return { exists: false, dir: ungzipDir, origin: record };
	} finally {
		await fs.rm(workDir, { recursive: true, force: true, maxRetries: 3 });
	}
}

async function extractTarball(pkg, options, workDir) {
	prefetch.children(pkg, options, {
		registryFor,
		identity: registryOrigin,
		mirrorFor: _getMirror,
		get,
		getFullPackageMeta,
		utils,
		sources: require("../mirror").DEFAULT_SOURCES,
	});
	let lastErr;
	let count = 0;
	const pkgMirror = !pkg.dist.runtimeTarball && _getMirror(pkg.name, options);
	const mirrorUrls = pkgMirror && pkgMirror.expand(pkg.dist.tarball);
	const tarballUrls = mirrorUrls || utils.parseTarballUrls(pkg.dist.tarball);
	const maxCount = mirrorUrls ? MIRROR_ATTEMPTS : 3;
	let tarballUrlIndex = 0;
	let tarballUrl;
	while (count < maxCount) {
		tarballUrl = tarballUrls[tarballUrlIndex++];
		if (!tarballUrl) {
			tarballUrlIndex = 1;
			tarballUrl = tarballUrls[0];
		}
		let stream;
		try {
			const stagedDir = path.join(workDir, String(count));
			const extract = async () => {
				await utils.mkdirp(stagedDir);
				stream = await getTarballStream(tarballUrl, pkg, options, !!mirrorUrls);
				const size = await checkShasumAndUngzip(stagedDir, stream, pkg, options);
				if (!stream.tarballFile) options.totalTarballSize += size;
			};
			if (utils.isSudo() || get.authenticated(pkg.dist.tarball, options)) await extract();
			else
				await raw.prepare(
					pkg,
					options,
					registryFor(pkg.name, options),
					require("../mirror").DEFAULT_SOURCES,
					stagedDir,
					extract
				);
			return stagedDir;
		} catch (err) {
			if (err.code === "ABORT_ERR") throw err;
			lastErr = err;
			// 离线时缓存缺失不会因重试而改变, 直接失败
			if (err.code === "EOFFLINE") break;
			count++;
			options.console.warn(
				`[${pkg.name}@${pkg.version}] download %s %s: %s, fail count: %s`,
				utils.redactUrl(tarballUrl),
				err.name,
				utils.redactUrl(err.message),
				count
			);
			// 缓存中的 tgz 校验或解压失败时删除, 否则之后每次重试都读到同一个损坏文件
			if (stream && stream.tarballFile) {
				// Windows 上删除仍被打开的文件会留下待删除状态, 之后访问该路径都报 EPERM, 必须先关闭读取流
				await closeStream(stream);
				await fs.rm(stream.tarballFile, { force: true });
			}
			// retry download on any error
			// 换到下一个地址时直接重试, 所有地址都试过一轮才等待
			if (count < maxCount && tarballUrlIndex >= tarballUrls.length) {
				await utils.sleep(count * 500);
			}
		}
	}
	throw lastErr;
}

async function matchesArchive(dir, identity) {
	if (!(await utils.exists(path.join(dir, "package.json")))) return false;
	const state = await installState.get(dir);
	return (
		state?.done &&
		state.archive === identity &&
		!!(await utils.readJSON(path.join(dir, "package.json"))).name
	);
}

async function publishTarball(stagedDir, target, backup, identity) {
	try {
		await fs.rename(stagedDir, target);
		return true;
	} catch (err) {
		if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(err.code)) throw err;
	}
	if (await matchesArchive(target, identity)) return false;
	await fs.rename(target, backup);
	try {
		await fs.rename(stagedDir, target);
	} catch (err) {
		await fs.rename(backup, target);
		throw err;
	}
	return true;
}

async function checkShasumAndUngzip(ungzipDir, readstream, pkg, options) {
	const transfer = schedule.transfer(options);
	const expected = getExpectedDigest(pkg.dist);
	const hash = crypto.createHash(expected.algorithm);
	let size = 0;
	const ui = options.progresses?.ui;
	const finish = !readstream.tarballFile && ui?.transfer(pkg, () => size);
	const extracted = ui?.begin("Extracting", pkg);
	const checkDigest = new Transform({
		transform(chunk, encoding, callback) {
			size += chunk.length;
			transfer.add(chunk.length);
			hash.update(chunk);
			callback(null, chunk);
		},
	});
	try {
		await utils.unpack(
			readstream,
			ungzipDir,
			pkg,
			checkDigest,
			...(options.offline ? [] : [{ onExtractBytes: transfer.add }])
		);
	} finally {
		if (finish) finish(readstream.readableEnded);
		extracted?.();
		transfer.release();
	}
	const digest = hash.digest(expected.encoding);
	if (digest !== expected.digest) {
		const err = new Error(
			`real ${expected.algorithm}:${digest} not equal to remote:${expected.digest}, download url ${utils.redactUrl(readstream.tarballUrl || "")}, download size ${size} (${pkg.name}@${pkg.version})`
		);
		err.name = "ShasumNotMatchError";
		throw err;
	}
	return size;
}
