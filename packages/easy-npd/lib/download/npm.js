"use strict";

const debug = require("debug")("npd:download:npm");
const bytes = require("bytes");
const { randomUUID } = require("crypto");
const { createWriteStream, createReadStream } = require("fs");
const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { Transform } = require("stream");
const destroy = require("destroy");
const chalk = require("chalk");
const dayjs = require("dayjs");
const os = require("os");
const semver = require("semver");
const utility = require("utility");
const { family: getLibcFamily } = require("detect-libc");
const get = require("../get");

const { MIRROR_ATTEMPTS } = get;
const utils = require("../utils");
const lockUrl = require("../lock_url");
const config = require("../np_config");
const foreignConfig = require("../foreign_config");

module.exports = async (pkg, options) => {
	const realPkg = pkg.packageLock
		? { ...pkg.packageLock.manifest, _npdPackageLockPath: pkg.packageLock.pkgPath }
		: await resolve(pkg.subSpec || pkg, options);
	// download tarball and unzip
	const info = await download(realPkg, options);
	info.package = realPkg;
	return info;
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

	const packageMetaKey = `npm:resolve:package:${pkg.name}`;
	let packageMeta = options.cache[packageMetaKey];
	if (!packageMeta) {
		// add a lock to make sure fetch full meta once
		packageMeta = { done: false };
		options.cache[packageMetaKey] = packageMeta;
		let err;
		try {
			const fullMeta = await getFullPackageMeta(pkg.name, options);
			Object.assign(packageMeta, fullMeta);
			packageMeta.done = true;
			packageMeta.allVersions = Object.keys(packageMeta.versions);
		} catch (e) {
			err = e;
			// clean cache
			options.cache[packageMetaKey] = null;
		}

		if (err) {
			options.events.emit(packageMetaKey, err);
			throw err;
		} else {
			options.events.emit(packageMetaKey);
		}
	} else if (!packageMeta.done) {
		debug("await %s", packageMetaKey);
		const err = await options.events.await(packageMetaKey);
		if (err) throw err;
	}

	let spec = pkg.fetchSpec;
	// 未写版本(`npd i foo`)或写 `*` 时按 latest 取, 但 latest 的 engines 不兼容当前 Node.js 时改选兼容的版本
	const implicitTag = spec === "*" || pkg.rawSpec === "";
	if (spec === "*") {
		spec = "latest";
	}

	let distTags = packageMeta["dist-tags"];
	const pickVersion = () =>
		utils.findMaxSatisfyingVersion(spec, distTags, packageMeta.allVersions, {
			versions: packageMeta.versions,
			implicitTag,
		});

	let realPkgVersion = pickVersion();
	// preferOffline 直接用了缓存的 manifest: 缓存里没有需要的版本时联网重新校验一次
	if (
		(!realPkgVersion || !packageMeta.versions[realPkgVersion]) &&
		options.preferOffline &&
		!options.offline &&
		!packageMeta.revalidated
	) {
		try {
			const fullMeta = await getFullPackageMeta(pkg.name, options, { revalidate: true });
			Object.assign(packageMeta, fullMeta, {
				revalidated: true,
				allVersions: Object.keys(fullMeta.versions),
			});
			distTags = packageMeta["dist-tags"];
			realPkgVersion = pickVersion();
		} catch (err) {
			debug("[%s] revalidate cached manifests error: %s", pkg.name, err.message);
		}
	}
	// 镜像同步滞后时新版本只在官方源上: 找不到版本时绕过缓存向官方源重拉一次
	const missing = !realPkgVersion || !packageMeta.versions[realPkgVersion];
	if (missing && !options.offline && _getMirror(pkg.name, options) && !packageMeta.fromOfficial) {
		try {
			const fullMeta = await getFullPackageMeta(pkg.name, options, { officialOnly: true });
			Object.assign(packageMeta, fullMeta, {
				fromOfficial: true,
				allVersions: Object.keys(fullMeta.versions),
			});
			distTags = packageMeta["dist-tags"];
			realPkgVersion = pickVersion();
		} catch (err) {
			debug("[%s] refetch manifests from official registry error: %s", pkg.name, err.message);
		}
	}
	let fixDependencies;
	let fixScripts;

	if (!realPkgVersion) {
		// remove disk cache
		await removeCacheInfo(pkg.name, options);
		throw new Error(`[${pkg.displayName}] Can't find package ${pkg.name}@${pkg.rawSpec}`);
	}

	if (options.autoFixVersion) {
		const fixVersion = options.autoFixVersion(pkg.name, realPkgVersion);
		if (fixVersion) {
			if (fixVersion.version && fixVersion.version !== realPkgVersion) {
				options.console.warn(
					`[${pkg.name}@${realPkgVersion}] use ${pkg.name}@${chalk.green(fixVersion.version)} instead, reason: ${chalk.yellow(fixVersion.reason)}`
				);
				realPkgVersion = fixVersion.version;
			}
			if (fixVersion.dependencies) {
				options.console.warn(
					`[${pkg.name}@${realPkgVersion}] use dependencies: ${chalk.green(JSON.stringify(fixVersion.dependencies))} instead, reason: ${chalk.yellow(fixVersion.reason)}`
				);
				fixDependencies = fixVersion.dependencies;
			}
			// https://github.com/npm/rfcs/pull/488/files
			// merge custom scripts
			// {
			//   "foo": {
			//     "1.0.0": {
			//       "scripts": { "postinstall": "" },
			//       "reason": "some description message"
			//     }
			//   }
			// }
			if (fixVersion.scripts) {
				options.console.warn(
					`[${pkg.name}@${realPkgVersion}] use scripts: ${chalk.green(JSON.stringify(fixVersion.scripts))} instead, reason: ${chalk.yellow(fixVersion.reason)}`
				);
				fixScripts = fixVersion.scripts;
			}
		}
	}

	const realPkg = packageMeta.versions[realPkgVersion];
	if (!realPkg) {
		// remove disk cache
		await removeCacheInfo(pkg.name, options);
		throw new Error(
			`[${pkg.displayName}] Can't find package ${pkg.name}'s version: ${realPkgVersion}`
		);
	}

	if (fixDependencies) {
		realPkg.__fixDependencies = fixDependencies;
	}
	if (fixScripts) {
		realPkg.__fixScripts = fixScripts;
	}

	debug(
		"[%s@%s] spec: %s, real version: %s, dist-tags: %j",
		pkg.name,
		pkg.rawSpec,
		pkg.fetchSpec,
		realPkg.version,
		distTags
	);

	// cache resolve result
	dependenciesTree[pkg.raw] = realPkg;
	if (options.lockPackages) options.lockPackages[pkg.raw] = realPkg;
	return realPkg;
}

function _getScope(name) {
	if (name[0] === "@") return name.slice(0, name.indexOf("/"));
}

// ~/.nprc 优先, npd-x 再读 .npmrc 的 @scope:registry
function scopeRegistryOf(scope) {
	return config.get(scope + ":registry") || foreignConfig.registry(scope + ":registry");
}

// scope 单独指定 registry 时该 scope 不换源
function _getMirror(name, options) {
	const scope = _getScope(name);
	if (scope && scopeRegistryOf(scope)) return null;
	return options.mirror || null;
}

function registryOrigin(name, options) {
	const scope = _getScope(name);
	const registry =
		(scope && scopeRegistryOf(scope)) ||
		options.mirror?.officialRegistry ||
		options.registry ||
		"";
	return crypto
		.createHash("sha256")
		.update(utils.stripUrlAuth(registry).replace(/\/+$/, ""))
		.digest("hex");
}

module.exports.matchesRegistry = (pkg, options) =>
	!!pkg._npdRegistry && pkg._npdRegistry === registryOrigin(pkg.name, options);

async function _getCacheInfo(fullname, globalOptions, { officialOnly = false } = {}) {
	// check name has scope
	let registry = globalOptions.registry;
	const scope = _getScope(fullname);
	if (scope) {
		registry = scopeRegistryOf(scope) || globalOptions.registry;
	}
	// 换源时缓存键统一取官方源地址, 使各公共源共用缓存
	const mirror = _getMirror(fullname, globalOptions);
	const info = {
		pkgUrl: utils.formatPackageUrl(mirror ? mirror.officialRegistry : registry, fullname),
		mirrorUrls: null,
		cacheFile: "",
		cache: null,
	};
	if (mirror) {
		info.mirrorUrls = officialOnly ? [info.pkgUrl] : mirror.expand(info.pkgUrl);
	}
	if (!globalOptions.cacheDir) {
		return info;
	}
	const hash = utility.md5(info.pkgUrl);
	// hash 区分同名包在不同 registry 的 manifest, 按包名分目录便于定位与清理
	const parentDir = path.join(globalOptions.cacheDir, "np-manifests", fullname);
	// { etag, age, headers, manifests }
	info.cacheFile = path.join(parentDir, `${hash}.json`);
	// --refresh-cache 与回官方源重拉时不读旧缓存, 拉取后覆盖写入
	const exists =
		(globalOptions.offline || (!globalOptions.refreshCache && !officialOnly)) &&
		(await utils.exists(info.cacheFile));
	// cache not exists
	if (!exists) {
		await utils.mkdirp(parentDir);
		return info;
	}
	// cache exists
	const cacheContent = await fs.readFile(info.cacheFile);
	try {
		const parsed = JSON.parse(cacheContent);
		const manifests = lockUrl.cachePackument(parsed.manifests);
		if (manifests) info.cache = { ...parsed, manifests };
	} catch {
		globalOptions.console.warn(
			"[npd:download:npm] Ignore invalid cache file %s",
			info.cacheFile
		);
	}
	return info;
}

async function removeCacheInfo(fullname, globalOptions) {
	const info = await _getCacheInfo(fullname, globalOptions);
	if (info.cache) {
		await fs.rm(info.cacheFile, { force: true });
	}
}

async function getFullPackageMeta(fullname, globalOptions, fetchOptions = {}) {
	const info = await _getCacheInfo(fullname, globalOptions, fetchOptions);
	if (globalOptions.offline && !info.cache) {
		throw new Error(`Can't find package ${fullname} manifests in offline mode`);
	}

	if (!info.cacheFile) {
		const result = await _fetchFullPackageMeta(
			info.pkgUrl,
			globalOptions,
			null,
			info.mirrorUrls
		);
		return result.data;
	}
	// cache file not exists
	if (!info.cache) {
		return await _fetchFullPackageMetaWithCache(
			info.pkgUrl,
			globalOptions,
			info.cacheFile,
			null,
			info.mirrorUrls
		);
	}
	// check is expired or not
	// offline should force to use cache manifests, preferOffline uses them until a version is missing
	const preferCache = globalOptions.preferOffline && !fetchOptions.revalidate;
	if (globalOptions.offline || preferCache || info.cache.expired > Date.now()) {
		globalOptions.totalCacheJSONCount += 1;
		return info.cache.manifests;
	}
	// use etag to request
	return await _fetchFullPackageMetaWithCache(
		info.pkgUrl,
		globalOptions,
		info.cacheFile,
		info.cache,
		info.mirrorUrls
	);
}

async function _fetchFullPackageMetaWithCache(pkgUrl, globalOptions, cacheFile, cache, mirrorUrls) {
	const etag = cache && cache.etag;
	let result;
	try {
		result = await _fetchFullPackageMeta(pkgUrl, globalOptions, etag, mirrorUrls);
	} catch (err) {
		if (cache) {
			globalOptions.console.warn(
				"[npd:download:npm] Request %s error, use cache instead",
				utils.redactUrl(pkgUrl)
			);
			return cache.manifests;
		}
		throw err;
	}
	// < etag: "14A082C35C551D6A94A29E064E32BDA5"
	// < cache-control: public, max-age=300
	const headers = result.headers;
	const cacheControl = headers["cache-control"];
	let maxAge = 120;
	if (cacheControl) {
		const cacheControlMatch = /max-age=(\d{1,100})/.exec(cacheControl);
		if (cacheControlMatch) {
			maxAge = parseInt(cacheControlMatch[1]);
			// >= 1min & <= 30mins
			if (maxAge > 1800) {
				maxAge = 1800;
			} else if (maxAge < 60) {
				maxAge = 60;
			}
		}
	}
	debug("GET %s with etag: %j, status: %s, maxAge: %s", pkgUrl, etag, result.status, maxAge);
	const expired = Date.now() + maxAge * 1000;
	// etag match
	if (result.status === 304) {
		cache.expired = expired;
		delete cache.headers;
		cache.manifests = lockUrl.cachePackument(cache.manifests);
		if (cache.manifests) await fs.writeFile(cacheFile, JSON.stringify(cache));
		globalOptions.totalEtagHitCount += 1;
		globalOptions.totalCacheJSONCount += 1;
		return cache.manifests;
	}
	// 200 status
	const manifests = lockUrl.cachePackument(result.data);
	if (manifests) {
		await fs.writeFile(cacheFile, JSON.stringify({ etag: headers.etag, expired, manifests }));
	}
	if (etag) {
		globalOptions.totalEtagMissCount += 1;
	}
	return result.data;
}

async function _fetchFullPackageMeta(pkgUrl, globalOptions, etag, mirrorUrls = null) {
	const headers = {
		accept: "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*",
	};
	if (etag) {
		headers["if-none-match"] = etag;
	}
	const result = await get(
		pkgUrl,
		{
			headers,
			timeout: globalOptions.timeout,
			followRedirect: true,
			gzip: true,
			dataType: "json",
			mirrorUrls,
		},
		globalOptions
	);
	if (result.status === 200) {
		globalOptions.totalJSONSize += result.res.size;
		globalOptions.totalJSONCount += 1;
	}
	return result;
}

async function download(pkg, options) {
	lockUrl.assertManifest(pkg);
	pkg.dist = lockUrl.registryDist(pkg.dist);
	// dont download pkg in not matched os
	if (!utils.matchPlatform(process.platform, pkg.os)) {
		const errMsg = `[${pkg.name}@${pkg.version}] skip download because ${pkg.os.join(", ")} does not include your platform ${process.platform}`;
		const err = new Error(errMsg);
		err.name = "UnSupportedPlatformError";
		throw err;
	}
	// dont download pkg in not matched cpu
	if (!utils.matchPlatform(process.arch, pkg.cpu)) {
		const errMsg = `[${pkg.name}@${pkg.version}] skip download because ${pkg.cpu.join(", ")} does not include your arch ${process.arch}`;
		const err = new Error(errMsg);
		err.name = "UnSupportedPlatformError";
		throw err;
	}
	// dont download pkg in not matched libc
	if (Array.isArray(pkg.libc)) {
		const currentLibc = await getLibcFamily();
		if (currentLibc && !utils.matchPlatform(currentLibc, pkg.libc)) {
			const errMsg = `[${pkg.name}@${pkg.version}] skip download because ${pkg.libc.join(", ")} does not include your libc ${currentLibc}`;
			const err = new Error(errMsg);
			err.name = "UnSupportedPlatformError";
			throw err;
		}
	}

	const registry = registryOrigin(pkg.name, options);
	const expected = getExpectedDigest(pkg.dist);
	const identity = crypto
		.createHash("sha256")
		.update(
			JSON.stringify([
				registry,
				utils.stripUrlAuth(pkg.dist.tarball),
				expected,
				pkg._npdPackageLockPath,
			])
		)
		.digest("hex");
	const source = `registry.${identity.slice(0, 32)}`;
	const ungzipDir = options.ungzipDir || utils.getPackageStorePath(options.storeDir, pkg, source);

	// 复用下载结果, 状态写入等步骤失败时也会唤醒所有等待方
	const key = `download:${ungzipDir}:${identity}`;
	if (options.cache[key]) {
		await options.cache[key];
		if (options.pristineContent) await mergePackageMeta(pkg, ungzipDir, options);
		return { exists: true, dir: ungzipDir };
	}
	const pending = downloadToStore(pkg, options, ungzipDir, registry, identity);
	options.cache[key] = pending;
	try {
		return await pending;
	} catch (err) {
		delete options.cache[key];
		throw err;
	}
}

async function downloadToStore(pkg, options, ungzipDir, registry, identity) {
	const installed = await utils.readJSON(path.join(ungzipDir, "package.json"));
	if (
		installed._npdRegistryIdentity === identity &&
		(await utils.isInstallDone(ungzipDir)) &&
		(!options.pristineContent || (!options.offline && !options.refreshCache))
	) {
		// 上次中断留下的阶段由第一个调用方推进, 复用时仍从磁盘读取脚本与依赖。
		const stage = await utils.getResumeStage(ungzipDir, options);
		await mergePackageMeta(pkg, ungzipDir, options);
		return { exists: true, dir: ungzipDir, stage };
	}

	const parent = path.dirname(ungzipDir);
	await utils.mkdirp(parent);
	const stagingRoot = options.ungzipDir ? parent : utils.getPackagesDir(options.storeDir);
	const workDir = await utils.makeWorkDir(stagingRoot, ".d-");
	try {
		const stagedDir = await extractTarball(pkg, options, workDir);
		await finishTarball(pkg, options, stagedDir, registry, identity);
		const published = await publishTarball(
			stagedDir,
			ungzipDir,
			path.join(workDir, "previous"),
			identity
		);
		if (published || !(await utils.isInstallDone(ungzipDir))) {
			await utils.setInstallDone(ungzipDir, utils.FIRST_INSTALL_STAGE);
		}
		options.registryPackages++;
		return { exists: false, dir: ungzipDir };
	} finally {
		await fs.rm(workDir, { recursive: true, force: true, maxRetries: 3 });
	}
}

async function extractTarball(pkg, options, workDir) {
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
			await utils.mkdirp(stagedDir);
			stream = await getTarballStream(tarballUrl, pkg, options, !!mirrorUrls);
			await checkShasumAndUngzip(stagedDir, stream, pkg);
			return stagedDir;
		} catch (err) {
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

async function finishTarball(pkg, options, ungzipDir, registry, identity) {
	await fs.access(path.join(ungzipDir, "package.json"));
	await mergePackageMeta(pkg, ungzipDir, options);

	const pkgMeta = {
		_from: `${pkg.name}@${pkg.version}`,
		_resolved: utils.stripUrlAuth(pkg.dist.tarball),
		_npdRegistry: registry,
		_npdRegistryIdentity: identity,
	};
	const binaryMirror = options.binaryMirrors[pkg.name];
	if (binaryMirror) {
		if (options.mirror) {
			const snapshot = await snapshotBinaryFiles(pkg, ungzipDir, binaryMirror);
			await saveBinarySnapshot(ungzipDir, snapshot);
		}
		if (!options.mirror || options.mirror.binaryOrder[0] === "mirror") {
			await applyBinaryMirror(pkg, ungzipDir, binaryMirror, pkgMeta, options);
		}
	}

	if (pkg.name === "node-pre-gyp") {
		// ignore https protocol check on: lib/util/versioning.js
		const versioningFile = path.join(ungzipDir, "lib/util/versioning.js");
		if (await utils.exists(versioningFile)) {
			let content = await fs.readFile(versioningFile, "utf-8");
			content = content.replace(
				"if (protocol === 'http:') {",
				"if (false && protocol === 'http:') { // hack by npd"
			);
			await fs.writeFile(versioningFile, content);
		}
	}

	await utils.addMetaToJSONFile(path.join(ungzipDir, "package.json"), pkgMeta);
}

async function publishTarball(stagedDir, target, backup, identity) {
	try {
		await fs.rename(stagedDir, target);
		return true;
	} catch (err) {
		if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(err.code)) throw err;
	}
	const installed = await utils.readJSON(path.join(target, "package.json"));
	if (installed._npdRegistryIdentity === identity) return false;
	await fs.rename(target, backup);
	try {
		await fs.rename(stagedDir, target);
	} catch (err) {
		await fs.rename(backup, target);
		throw err;
	}
	return true;
}

async function runtimeArchiveUrl(pkg, options) {
	const registry =
		scopeRegistryOf(_getScope(pkg.name) || "") ||
		options.mirror?.officialRegistry ||
		options.registry;
	lockUrl.assertDeclaration(registry);
	const manifestUrl = utils.formatPackageUrl(registry, pkg.name);
	const expected = getExpectedDigest(pkg.dist);
	if (!expected.digest)
		throw utils.userError("A signed registry archive requires a pinned digest");
	try {
		const report = await _fetchFullPackageMeta(manifestUrl, options, null);
		const version = report.data?.versions?.[pkg.version];
		const dist = version?.dist;
		const canonical = lockUrl.registryDist(dist);
		const fresh = canonical && getExpectedDigest(canonical);
		if (
			version?.name === pkg.name &&
			version.version === pkg.version &&
			canonical?.runtimeTarball &&
			dist.tarball !== canonical.tarball &&
			canonical.tarball === pkg.dist.tarball &&
			fresh.algorithm === expected.algorithm &&
			fresh.digest === expected.digest &&
			fresh.encoding === expected.encoding
		) {
			return dist.tarball;
		}
	} catch (error) {
		throw utils.userError(
			"Could not refresh the signed registry archive from the configured source",
			{ cause: error }
		);
	}
	throw utils.userError("The configured registry did not return the pinned signed archive");
}

async function getTarballStream(tarballUrl, pkg, options, mirrored = false) {
	// 只改写首个请求地址: urllib 3 不支持 formatRedirectUrl, 重定向后的地址无法再按 mapping 改写
	if (!pkg.dist.runtimeTarball && options.formatNpmTarbalUrl) {
		tarballUrl = options.formatNpmTarbalUrl(tarballUrl);
	}

	// high speed store
	if (!pkg.dist.runtimeTarball && options.highSpeedStore) {
		try {
			const stream = await options.highSpeedStore.getStream(tarballUrl);
			if (stream) {
				// record size
				stream.on("data", chunk => {
					options.totalTarballSize += chunk.length;
				});
				stream.tarballUrl = pkg.dist.runtimeTarball ? pkg.dist.tarball : tarballUrl;
				return stream;
			}
		} catch (err) {
			options.console.warn(
				"[npd:download:npm] highSpeedStore.get %s error: %s",
				utils.redactUrl(tarballUrl),
				utils.redactUrl(String(err))
			);
			options.console.warn(utils.redactUrl(err.stack));
		}
	}

	// 公共源地址由 download 的外层循环换源重试, 这里不再原地重试
	const retry = mirrored ? 1 : undefined;

	if (options.offline && (!options.cacheDir || utils.isSudo())) {
		throw offlineError(
			`Can't download tarball ${pkg.name}@${pkg.version} in offline mode without the disk cache`
		);
	}

	if (!options.cacheDir || utils.isSudo()) {
		// sudo don't touch the cacheDir
		// production mode
		debug("[%s@%s] GET streaming %j", pkg.name, pkg.version, utils.redactUrl(tarballUrl));
		if (pkg.dist.runtimeTarball) tarballUrl = await runtimeArchiveUrl(pkg, options);
		const result = await get(
			tarballUrl,
			{
				timeout: options.streamingTimeout || options.timeout,
				followRedirect: true,
				retry,
				streaming: true,
			},
			options
		);

		if (result.status !== 200) {
			try {
				destroy(result.res);
			} catch (err) {
				options.console.warn(
					"[npd:download:npm] ignore destroy response stream error: %s",
					err
				);
			}
			throw new Error(
				`Download ${utils.redactUrl(tarballUrl)} status: ${result.status} error, should be 200`
			);
		}

		// record size
		result.res.on("data", chunk => {
			options.totalTarballSize += chunk.length;
		});
		result.res.tarballUrl = pkg.dist.runtimeTarball ? pkg.dist.tarball : tarballUrl;
		return result.res;
	}

	// multi process problems
	let name = pkg.name;
	if (name[0] === "@") {
		name = name.split("/")[1];
	}
	const parentDir = path.join(options.cacheDir, "np-tgz", pkg.name);
	const digestKey = crypto
		.createHash("sha256")
		.update(JSON.stringify(getExpectedDigest(pkg.dist)))
		.digest("hex");
	let tarballFile = path.join(parentDir, `${pkg.version}-${digestKey}.tgz`);
	// 旧版磁盘缓存沿用完整性校验, 新下载按最强摘要隔离。
	const useCache = options.offline || !options.refreshCache;
	let exists = useCache && (await utils.exists(tarballFile));
	if (useCache && !exists && /^[a-f0-9]{40}$/i.test(pkg.dist.shasum || "")) {
		const legacy = path.join(parentDir, `${pkg.version}-${pkg.dist.shasum}.tgz`);
		if (await utils.exists(legacy)) {
			tarballFile = legacy;
			exists = true;
		}
	}
	if (!exists && options.offline) {
		throw offlineError(
			`Can't find tarball ${pkg.name}@${pkg.version} in the disk cache in offline mode`
		);
	}
	if (!exists) {
		const tmpDir = path.join(options.cacheDir, "np-tmp", dayjs().format("YYYYMMDD"));
		await utils.mkdirp(parentDir);
		await utils.mkdirp(tmpDir);
		const tmpFile = path.join(tmpDir, `${name}-${pkg.version}-${randomUUID()}.tgz`);
		if (pkg.dist.runtimeTarball) tarballUrl = await runtimeArchiveUrl(pkg, options);
		const result = await get(
			tarballUrl,
			{
				timeout: options.streamingTimeout || options.timeout,
				followRedirect: true,
				retry,
				writeStream: createWriteStream(tmpFile),
			},
			options
		);

		if (result.status !== 200) {
			throw new Error(
				`Download ${utils.redactUrl(tarballUrl)} status: ${result.status} error, should be 200`
			);
		}
		// make sure tarball file is not exists again
		exists = (options.offline || !options.refreshCache) && (await utils.exists(tarballFile));
		if (!exists) {
			try {
				await fs.rename(tmpFile, tarballFile);
			} catch (err) {
				if (err.code === "EPERM") {
					// Error: EPERM: operation not permitted, rename
					exists = await utils.exists(tarballFile);
					if (exists) {
						// parallel execution case same file exists, ignore rename error
						// clean tmpFile
						await fs.rm(tmpFile, { force: true });
					} else {
						// rename error
						throw err;
					}
				} else {
					// rename error
					throw err;
				}
			}
		} else {
			// clean tmpFile
			await fs.rm(tmpFile, { force: true });
		}
		const stat = await fs.stat(tarballFile);
		debug(
			"[%s@%s] saved %s %s => %s",
			pkg.name,
			pkg.version,
			bytes(stat.size),
			utils.redactUrl(tarballUrl),
			tarballFile
		);
		options.totalTarballSize += stat.size;
	}

	const stream = createReadStream(tarballFile);
	stream.tarballFile = tarballFile;
	stream.tarballUrl = pkg.dist.runtimeTarball ? pkg.dist.tarball : tarballUrl;
	return stream;
}

// 与 npm 一致按 dist.integrity 中最强的算法校验; 只有 manifest 没有可用的 integrity 时才退回 dist.shasum 的 sha1
const INTEGRITY_ALGORITHMS = ["sha512", "sha384", "sha256", "sha1"];
function getExpectedDigest(dist) {
	const entries = String(dist.integrity || "")
		.trim()
		.split(/\s+/)
		.map(item => {
			const index = item.indexOf("-");
			// ssri 允许在摘要后附加 `?opt` 选项, 不参与比较
			return index > 0
				? { algorithm: item.slice(0, index), digest: item.slice(index + 1).split("?")[0] }
				: null;
		})
		.filter(Boolean);
	for (const algorithm of INTEGRITY_ALGORITHMS) {
		const entry = entries.find(item => item.algorithm === algorithm);
		if (entry) return { algorithm, encoding: "base64", digest: entry.digest };
	}
	return { algorithm: "sha1", encoding: "hex", digest: dist.shasum };
}

async function checkShasumAndUngzip(ungzipDir, readstream, pkg) {
	const expected = getExpectedDigest(pkg.dist);
	const hash = crypto.createHash(expected.algorithm);
	let size = 0;
	const checkDigest = new Transform({
		transform(chunk, encoding, callback) {
			size += chunk.length;
			hash.update(chunk);
			callback(null, chunk);
		},
	});
	await utils.unpack(readstream, ungzipDir, pkg, checkDigest);
	const digest = hash.digest(expected.encoding);
	if (digest !== expected.digest) {
		const err = new Error(
			`real ${expected.algorithm}:${digest} not equal to remote:${expected.digest}, download url ${utils.redactUrl(readstream.tarballUrl || "")}, download size ${size} (${pkg.name}@${pkg.version})`
		);
		err.name = "ShasumNotMatchError";
		throw err;
	}
}

// 把包内的二进制下载地址改写为镜像: node-pre-gyp 类写入 pkgMeta.binary, 其余直接改写包内文件
async function applyBinaryMirror(pkg, ungzipDir, binaryMirror, pkgMeta, options) {
	// node-pre-gyp
	if (pkg.scripts && pkg.scripts.install && !binaryMirror.replaceHostFiles) {
		// leveldown and sqlite3
		// nodegit
		if (
			/prebuild --install/.test(pkg.scripts.install) ||
			/prebuild --download/.test(pkg.scripts.install) ||
			/node-pre-gyp install/.test(pkg.scripts.install) ||
			// utf-8-validate
			/prebuild-install || node-gyp rebuild/.test(pkg.scripts.install) ||
			pkg.name === "nodegit" ||
			pkg.name === "fsevents"
		) {
			const newBinary = Object.assign({}, pkg.binary);
			for (const key in binaryMirror) {
				newBinary[key] = binaryMirror[key];
			}
			pkgMeta.binary = newBinary;
			// ignore https protocol check on: node_modules/node-pre-gyp/lib/util/versioning.js
			if (/node-pre-gyp install/.test(pkg.scripts.install)) {
				const versioningFile = path.join(
					ungzipDir,
					"node_modules/node-pre-gyp/lib/util/versioning.js"
				);
				if (await utils.exists(versioningFile)) {
					let content = await fs.readFile(versioningFile, "utf-8");
					content = content.replace(
						"if (protocol === 'http:') {",
						"if (false && protocol === 'http:') { // hack by npd"
					);
					await fs.writeFile(versioningFile, content);
				}
			}
			options.console.info(
				"%s download from binary mirror: %j",
				chalk.gray(`${pkg.name}@${pkg.version}`),
				newBinary
			);
		}
	} else if (
		(binaryMirror.replaceHost && binaryMirror.host) ||
		binaryMirror.replaceHostMap ||
		binaryMirror.replaceHostRegExpMap
	) {
		// use mirror url instead
		// e.g.: pngquant-bin
		// https://github.com/lovell/sharp/blob/master/install/libvips.js#L19
		const replaceHostFiles = binaryMirror.replaceHostFiles || [
			"lib/index.js",
			"lib/install.js",
		];
		for (const replaceHostFile of replaceHostFiles) {
			const replaceHostFilePath = path.join(ungzipDir, replaceHostFile);
			await replaceHostInFile(pkg, replaceHostFilePath, binaryMirror, options);
		}
	}

	// replace cypress download url
	// https://github.com/cypress-io/cypress/blob/master/cli/lib/tasks/download.js#L30
	if (pkg.name === "cypress") {
		const defaultPlatforms = { darwin: "osx64", linux: "linux64", win32: "win64" };
		let platforms = binaryMirror.platforms || defaultPlatforms;
		// version >= 3.3.0 should use binaryMirror.newPlatforms by default, other use defaultPlatforms
		if (binaryMirror.newPlatforms && semver.gte(pkg.version, "3.3.0")) {
			platforms = binaryMirror.newPlatforms;
		}
		const targetPlatform = platforms[os.platform()];
		if (targetPlatform) {
			options.console.info(
				"%s download from binary mirror: %j, targetPlatform: %s",
				chalk.gray(`${pkg.name}@${pkg.version}`),
				binaryMirror,
				targetPlatform
			);
			const downloadFile = path.join(ungzipDir, "lib/tasks/download.js");
			if (await utils.exists(downloadFile)) {
				let content = await fs.readFile(downloadFile, "utf-8");
				// return version ? prepend('desktop/' + version) : prepend('desktop');
				const afterContent =
					'return "' +
					binaryMirror.host +
					'/" + version + "/' +
					targetPlatform +
					'/cypress.zip"; // hack by npd\n';
				content = content
					.replace(
						"return version ? prepend(`desktop/${version}`) : prepend('desktop')",
						afterContent
					)
					.replace(
						"return version ? prepend('desktop/' + version) : prepend('desktop');",
						afterContent
					);
				await fs.writeFile(downloadFile, content);
			}
		}
	} else if (pkg.name === "vscode") {
		// https://github.com/Microsoft/vscode-extension-vscode/blob/master/bin/install#L64
		const indexFilepath = path.join(ungzipDir, "bin/install");
		await replaceHostInFile(pkg, indexFilepath, binaryMirror, options);
	}
}

function binaryMirrorFiles(pkg, binaryMirror) {
	const files = [...(binaryMirror.replaceHostFiles || ["lib/index.js", "lib/install.js"])];
	if (pkg.name === "cypress") files.push("lib/tasks/download.js");
	if (pkg.name === "vscode") files.push("bin/install");
	return files;
}

// read package.json to merge into realPkg
// name, version 与 dist 保留 registry 的值: tarball 内的 package.json 可以自称任意包, 用它判断 allowScripts 会冒充已放行的包
async function mergePackageMeta(pkg, ungzipDir, options) {
	const trusted = { name: pkg.name, version: pkg.version, dist: pkg.dist };
	const fullMeta = await utils.readPackageJSON(ungzipDir);
	lockUrl.assertManifest(fullMeta);
	delete fullMeta._resolved;
	delete fullMeta._from;
	delete fullMeta._npdRegistry;
	delete fullMeta._npdRegistryIdentity;
	if (fullMeta.name !== trusted.name || fullMeta.version !== trusted.version) {
		options.pendingMessages.push([
			"warn",
			"%s %s tarball contains package.json of %s",
			chalk.magenta("manifest mismatch"),
			chalk.gray(`${trusted.name}@${trusted.version}`),
			chalk.yellow(`${fullMeta.name}@${fullMeta.version}`),
		]);
	}
	Object.assign(pkg, fullMeta, trusted);
	if (pkg.__fixDependencies) {
		pkg.dependencies = Object.assign({}, pkg.dependencies, pkg.__fixDependencies);
	}
	if (pkg.__fixScripts) {
		pkg.scripts = Object.assign({}, pkg.scripts, pkg.__fixScripts);
	}
}

async function snapshotBinaryFiles(pkg, ungzipDir, binaryMirror) {
	const files = {};
	for (const file of binaryMirrorFiles(pkg, binaryMirror)) {
		const filepath = path.join(ungzipDir, file);
		if (await utils.exists(filepath)) files[filepath] = await fs.readFile(filepath);
	}
	return {
		pkg,
		binaryMirror,
		binary: pkg.binary && JSON.parse(JSON.stringify(pkg.binary)),
		files,
	};
}

// 快照随包目录保存, 中断后继续安装或 rebuild 时进程内已没有解压时的快照; 文件路径存相对路径, 全局安装移动目录后仍可用
const BINARY_SNAPSHOT_FILE = ".npd-binary-snapshot.json";

async function saveBinarySnapshot(ungzipDir, snapshot) {
	const files = {};
	for (const filepath in snapshot.files) {
		files[path.relative(ungzipDir, filepath)] = snapshot.files[filepath].toString("base64");
	}
	const { name, version, scripts, binary } = snapshot.pkg;
	const data = {
		pkg: { name, version, scripts, binary },
		binaryMirror: snapshot.binaryMirror,
		binary: snapshot.binary,
		files,
	};
	await fs.writeFile(path.join(ungzipDir, BINARY_SNAPSHOT_FILE), JSON.stringify(data));
}

async function loadBinarySnapshot(ungzipDir) {
	const data = await utils.readJSON(path.join(ungzipDir, BINARY_SNAPSHOT_FILE));
	if (!data.files) return null;
	const files = {};
	for (const file in data.files) {
		files[path.join(ungzipDir, file)] = Buffer.from(data.files[file], "base64");
	}
	return { ...data, files };
}

// 安装脚本换源重试前调用: official 还原改写前的文件与 binary 字段, mirror 在还原后重新改写
module.exports.useBinarySource = async (ungzipDir, source, options) => {
	if (!options.mirror) return;
	let snapshot = options.mirror.binaryPackages.get(ungzipDir);
	if (!snapshot) {
		snapshot = await loadBinarySnapshot(ungzipDir);
		if (!snapshot) return;
		options.mirror.binaryPackages.set(ungzipDir, snapshot);
	}
	for (const filepath in snapshot.files) {
		await fs.writeFile(filepath, snapshot.files[filepath]);
	}
	const pkgMeta = { binary: snapshot.binary };
	if (source === "mirror") {
		await applyBinaryMirror(snapshot.pkg, ungzipDir, snapshot.binaryMirror, pkgMeta, options);
	}
	await utils.addMetaToJSONFile(path.join(ungzipDir, "package.json"), pkgMeta);
};

function closeStream(stream) {
	return new Promise(resolve => {
		if (stream.closed) return resolve();
		stream.once("close", resolve);
		stream.destroy();
		// 已关闭的流不会再触发 close, 兜底避免挂起
		setTimeout(resolve, 1000).unref();
	});
}

function offlineError(message) {
	const err = new Error(message);
	err.code = "EOFFLINE";
	return err;
}

async function replaceHostInFile(pkg, filepath, binaryMirror, globalOptions) {
	const exists = await utils.exists(filepath);
	if (!exists) {
		return;
	}

	let content = await fs.readFile(filepath, "utf8");
	let replaceHostMap;
	// support RegExp string
	if (binaryMirror.replaceHostRegExpMap) {
		replaceHostMap = binaryMirror.replaceHostRegExpMap;
		for (const replaceHost in replaceHostMap) {
			const replaceAllRE = new RegExp(replaceHost, "g");
			const targetHost = replaceHostMap[replaceHost];
			debug("replace %j(%s) => %s", replaceHost, replaceAllRE, targetHost);
			content = content.replace(replaceAllRE, targetHost);
		}
	} else {
		replaceHostMap = binaryMirror.replaceHostMap;
		if (!replaceHostMap) {
			let replaceHosts = binaryMirror.replaceHost;
			if (!Array.isArray(replaceHosts)) {
				replaceHosts = [replaceHosts];
			}
			replaceHostMap = {};
			for (const replaceHost of replaceHosts) {
				replaceHostMap[replaceHost] = binaryMirror.host;
			}
		}
		for (const replaceHost in replaceHostMap) {
			content = content.replace(replaceHost, replaceHostMap[replaceHost]);
		}
	}
	debug("%s: \n%s", filepath, content);
	await fs.writeFile(filepath, content);
	globalOptions.console.info(
		"%s download from mirrors: %j, changed file: %s",
		chalk.gray(`${pkg.name}@${pkg.version}`),
		replaceHostMap,
		filepath
	);
}
