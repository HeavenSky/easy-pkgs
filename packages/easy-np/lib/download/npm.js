const debug = require("node:util").debuglog("np:download:npm");
const { randomUUID } = require("node:crypto");
const { createWriteStream, createReadStream } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { Transform } = require("node:stream");
const os = require("node:os");
const bytes = require("bytes");
const destroy = require("destroy");
const chalk = require("chalk");
const dayjs = require("dayjs");
const semver = require("semver");
const { lock } = require("proper-lockfile");
const { family: getLibcFamily } = require("detect-libc");
const get = require("../get");

const { MIRROR_ATTEMPTS } = get;
const utils = require("../utils");
const lockUrl = require("../lock_url");
const installState = require("../install_state");
const config = require("../np_config");
const foreignConfig = require("../foreign_config");

module.exports = async (pkg, options) => {
	const realPkg = await resolve(pkg.subSpec || pkg, options);
	// download tarball and unzip
	const suffix = pkg.instanceSuffix?.(realPkg);
	const info = await download(realPkg, options, suffix);
	info.package = realPkg;
	return info;
};

module.exports.resolve = resolve;

async function resolve(pkg, options) {
	const dependenciesTree = options.cache.dependenciesTree;
	// check cache first
	if (dependenciesTree[pkg.raw]) {
		debug("resolve hit dependencies cache: %s", pkg.raw);
		if (options.lockPackages) options.lockPackages[pkg.raw] = dependenciesTree[pkg.raw];
		return dependenciesTree[pkg.raw];
	}
	if (options.frozenLockfile || options.importedLockfile) {
		throw utils.notLockedError(pkg.raw, options.importedLockfile);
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
	// 未写版本(`np i foo`)或写 `*` 时按 latest 取, 但 latest 的 engines 不兼容当前 Node.js 时改选兼容的版本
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

	lockUrl.assertManifest(realPkg);
	realPkg.dist = lockUrl.registryDist(realPkg.dist);
	// cache resolve result
	dependenciesTree[pkg.raw] = realPkg;
	if (options.lockPackages) options.lockPackages[pkg.raw] = realPkg;
	return realPkg;
}

function _getScope(name) {
	if (name[0] === "@") return name.slice(0, name.indexOf("/"));
}

// ~/.nprc 优先, np-x 再读 .npmrc 的 @scope:registry
function scopeRegistryOf(scope) {
	return config.get(scope + ":registry") || foreignConfig.registry(scope + ":registry");
}

// scope 单独指定 registry 时该 scope 不换源
function registryFor(name, options) {
	const scope = _getScope(name);
	return (
		(scope && scopeRegistryOf(scope)) || options.mirror?.officialRegistry || options.registry
	);
}

function registryIdentity(name, options) {
	return crypto
		.createHash("sha256")
		.update(utils.stripUrlAuth(registryFor(name, options)))
		.digest("hex");
}

module.exports.matchesRegistry = async (dir, pkg, options) => {
	if (pkg._npRegistry !== registryIdentity(pkg.name, options)) return false;
	const entry = installState.entryDirectory(await fs.realpath(dir));
	return !/\.override\.[0-9a-f]{16}$|\+override\.[0-9a-f]{16}$/.test(entry || "");
};

function _getMirror(name, options) {
	const scope = _getScope(name);
	if (scope && scopeRegistryOf(scope)) return null;
	return options.mirror || null;
}

async function _getCacheInfo(fullname, globalOptions, { officialOnly = false } = {}) {
	// check name has scope
	let registry = globalOptions.registry;
	const scope = _getScope(fullname);
	const scopeRegistry = scope && scopeRegistryOf(scope);
	if (scopeRegistry) {
		registry = scopeRegistry;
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
	const hash = crypto.createHash("md5").update(info.pkgUrl).digest("hex");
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
			"[np:download:npm] Ignore invalid cache file %s",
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
			false,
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
		result = await _fetchFullPackageMeta(pkgUrl, globalOptions, etag, !!cache, mirrorUrls);
	} catch (err) {
		if (cache) {
			globalOptions.console.warn(
				"[np:download:npm] Request %s error, use cache instead",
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
	debug(
		"GET %s with etag: %j, status: %s, maxAge: %s",
		utils.redactUrl(pkgUrl),
		etag,
		result.status,
		maxAge
	);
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

async function _fetchFullPackageMeta(
	pkgUrl,
	globalOptions,
	etag,
	hasCache = false,
	mirrorUrls = null
) {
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
		globalOptions,
		hasCache
	);
	if (result.status === 200) {
		globalOptions.totalJSONSize += result.res.size;
		globalOptions.totalJSONCount += 1;
	}
	return result;
}

async function download(pkg, options, suffix) {
	lockUrl.assertManifest(pkg);
	pkg.dist = lockUrl.registryDist(pkg.dist);
	// don't download pkg in not matched os
	if (!utils.matchPlatform(process.platform, pkg.os)) {
		const errMsg = `[${pkg.name}@${pkg.version}] skip download because ${pkg.os.join(", ")} does not include your platform ${process.platform}`;
		const err = new Error(errMsg);
		err.name = "UnSupportedPlatformError";
		throw err;
	}
	// don't download pkg in not matched cpu
	if (!utils.matchPlatform(process.arch, pkg.cpu)) {
		const errMsg = `[${pkg.name}@${pkg.version}] skip download because ${pkg.cpu.join(", ")} does not include your arch ${process.arch}`;
		const err = new Error(errMsg);
		err.name = "UnSupportedPlatformError";
		throw err;
	}
	// don't download pkg in not matched libc
	if (Array.isArray(pkg.libc)) {
		const currentLibc = await getLibcFamily();
		if (currentLibc && !utils.matchPlatform(currentLibc, pkg.libc)) {
			const errMsg = `[${pkg.name}@${pkg.version}] skip download because ${pkg.libc.join(", ")} does not include your libc ${currentLibc}`;
			const err = new Error(errMsg);
			err.name = "UnSupportedPlatformError";
			throw err;
		}
	}

	if (!pkg.dist?.tarball)
		throw utils.userError(`Missing registry archive URL for ${pkg.name}@${pkg.version}`);
	const registry = registryIdentity(pkg.name, options);
	const hash = getExpectedDigest(pkg.dist);
	const archive = crypto
		.createHash("sha256")
		.update(JSON.stringify([registry, utils.stripUrlAuth(pkg.dist.tarball), hash]))
		.digest("hex");
	const archiveSuffix = [`registry.${archive.slice(0, 32)}`, suffix].filter(Boolean).join(".");
	const storeVersion = utils.storeVersion(pkg.version, archiveSuffix);
	const ungzipDir =
		options.ungzipDir ||
		utils.getPackageStorePath(options.storeDir, pkg, options, archiveSuffix);
	if (!options.ungzipDir && !(await utils.exists(ungzipDir))) {
		const legacy = utils.getPackageStorePath(options.storeDir, pkg, options, suffix);
		const existing = await reuseArchive(pkg, options, legacy, archive);
		if (existing) return { ...existing, storeVersion: utils.storeVersion(pkg.version, suffix) };
	}

	const key = `download:${ungzipDir}`;
	if (options.cache[key]) {
		await options.cache[key];
		await mergePackageMeta(pkg, ungzipDir, options);
		return { exists: true, dir: ungzipDir, storeVersion };
	}
	const pending = downloadToStore(pkg, options, ungzipDir, archive, registry);
	options.cache[key] = pending;
	try {
		return { ...(await pending), storeVersion };
	} catch (err) {
		delete options.cache[key];
		throw err;
	}
}

async function reuseArchive(pkg, options, ungzipDir, archive) {
	const installed = await installState.get(ungzipDir);
	const installedPkg = await utils.readJSON(path.join(ungzipDir, "package.json"));
	if (
		installed?.done &&
		installed.archive === archive &&
		installedPkg._npArchive === archive &&
		!utils.isNonRegistryInstall(installedPkg)
	) {
		const stage = await utils.getResumeStage(ungzipDir, options);
		await mergePackageMeta(pkg, ungzipDir, options);
		return { exists: true, dir: ungzipDir, stage };
	}
}

async function downloadToStore(pkg, options, ungzipDir, archive, registry) {
	const stagingRoot = path.join(utils.packageStoreDir(options), utils.STORE_DIR, ".tmp");
	await utils.mkdirp(stagingRoot);
	const unlock = await lock(ungzipDir, {
		realpath: false,
		lockfilePath: path.join(stagingRoot, archive + ".lock"),
		stale: 30000,
		retries: { retries: 120, factor: 1.1, minTimeout: 50, maxTimeout: 1000 },
	});
	try {
		const existing = await reuseArchive(pkg, options, ungzipDir, archive);
		return (
			existing ||
			(await extractArchive(pkg, options, ungzipDir, archive, registry, stagingRoot))
		);
	} finally {
		await unlock();
	}
}

async function extractArchive(pkg, options, ungzipDir, archive, registry, stagingRoot) {
	const pkgMirror = !pkg.dist.runtimeTarball && _getMirror(pkg.name, options);
	const mirrorUrls = pkgMirror && pkgMirror.expand(pkg.dist.tarball);
	const urls = mirrorUrls || utils.parseTarballUrls(pkg.dist.tarball);
	const maxCount = mirrorUrls ? MIRROR_ATTEMPTS : 3;
	for (let count = 1; ; count++) {
		const url = urls[(count - 1) % urls.length];
		const stage = await fs.mkdtemp(path.join(stagingRoot, "archive-"));
		const unpacked = path.join(stage, "package");
		let stream;
		try {
			await fs.mkdir(unpacked);
			stream = await getTarballStream(url, pkg, options, !!mirrorUrls);
			const size = await checkShasumAndUngzip(unpacked, stream, pkg);
			if (!stream.tarballFile) options.totalTarballSize += size;
		} catch (err) {
			await utils.rimraf(stage);
			if (stream?.tarballFile) {
				await closeStream(stream);
				await fs.rm(stream.tarballFile, { force: true });
			}
			if (err.code === "EOFFLINE" || count === maxCount) throw err;
			options.console.warn(
				`[${pkg.name}@${pkg.version}] download %s %s: %s, fail count: %s`,
				utils.redactUrl(url),
				err.name,
				utils.redactUrl(err.message),
				count
			);
			if (count % urls.length === 0) await utils.sleep(count * 500);
			continue;
		}

		let preserveBackup = false;
		try {
			await mergePackageMeta(pkg, unpacked, options);
			const snapshot = await preparePackage(pkg, unpacked, archive, registry, options);
			await utils.mkdirp(path.dirname(ungzipDir));
			await installState.reset(ungzipDir);
			const backup = path.join(stage, "previous");
			const hadPrevious = await fs.rename(ungzipDir, backup).then(
				() => true,
				err => {
					if (err.code !== "ENOENT") throw err;
					return false;
				}
			);
			try {
				await fs.rename(unpacked, ungzipDir);
			} catch (err) {
				if (hadPrevious) {
					preserveBackup = true;
					await fs.rename(backup, ungzipDir);
					preserveBackup = false;
				}
				throw err;
			}
			if (snapshot) await saveBinarySnapshot(ungzipDir, archive, snapshot, options);
			else options.mirror?.binaryPackages.delete(ungzipDir);
			await utils.setInstallDone(ungzipDir, utils.FIRST_INSTALL_STAGE, { archive });
		} finally {
			if (!preserveBackup) await utils.rimraf(stage);
		}
		options.registryPackages++;
		return { exists: false, dir: ungzipDir };
	}
}

async function preparePackage(pkg, dir, archive, registry, options) {
	const pkgMeta = {
		_from: `${pkg.name}@${pkg.version}`,
		_resolved: utils.stripUrlAuth(pkg.dist.tarball),
		_npRegistry: registry,
		_npArchive: archive,
	};
	const binaryMirror = options.binaryMirrors[pkg.name];
	const snapshot =
		binaryMirror && options.mirror ? await snapshotBinaryFiles(pkg, dir, binaryMirror) : null;
	if (binaryMirror && (!options.mirror || options.mirror.binaryOrder[0] === "mirror")) {
		await applyBinaryMirror(pkg, dir, binaryMirror, pkgMeta, options);
	}
	if (pkg.name === "node-pre-gyp") {
		const file = "lib/util/versioning.js";
		const content = await readPackageFile(dir, file);
		if (content) {
			await writePackageFile(
				dir,
				file,
				content
					.toString()
					.replace(
						"if (protocol === 'http:') {",
						"if (false && protocol === 'http:') { // hack by np"
					)
			);
		}
	}
	await writePackageMetadata(dir, pkgMeta);
	return snapshot;
}

async function runtimeArchiveUrl(pkg, options) {
	const registry = registryFor(pkg.name, options);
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
	if (!pkg.dist.runtimeTarball && options.formatNpmTarballUrl) {
		tarballUrl = options.formatNpmTarballUrl(tarballUrl);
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
				result.res.on("error", () => {});
				destroy(result.res);
			} catch (err) {
				options.console.warn(
					"[np:download:npm] ignore destroy response stream error: %s",
					err
				);
			}
			throw new Error(
				`Download ${utils.redactUrl(tarballUrl)} status: ${result.status} error, should be 200`
			);
		}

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

async function checkShasumAndUngzip(dir, stream, pkg) {
	const expected = getExpectedDigest(pkg.dist);
	const hash = crypto.createHash(expected.algorithm);
	let size = 0;
	const input = new Transform({
		transform(chunk, encoding, callback) {
			hash.update(chunk);
			size += chunk.length;
			callback(null, chunk);
		},
	});
	stream.on("error", error => input.destroy(error));
	stream.on("close", () => {
		if (!stream.readableEnded && !input.destroyed)
			input.destroy(new Error("Incomplete tarball stream"));
	});
	try {
		const extracting = utils.unpack(input, dir);
		stream.pipe(input);
		await extracting;
		const digest = hash.digest(expected.encoding);
		if (!expected.digest || digest !== expected.digest) {
			const url = utils.redactUrl(stream.tarballUrl || pkg.dist.tarball);
			const err = new Error(
				`real ${expected.algorithm}:${digest} not equal to remote:${expected.digest}, download url ${url}, download size ${size} (${pkg.name}@${pkg.version})`
			);
			err.name = "ShasumNotMatchError";
			throw err;
		}
		return size;
	} finally {
		if (!stream.readableEnded) stream.destroy();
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
				const versioningFile = "node_modules/node-pre-gyp/lib/util/versioning.js";
				const original = await readPackageFile(ungzipDir, versioningFile);
				if (original) {
					const content = original
						.toString()
						.replace(
							"if (protocol === 'http:') {",
							"if (false && protocol === 'http:') { // hack by np"
						);
					await writePackageFile(ungzipDir, versioningFile, content);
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
			await replaceHostInFile(pkg, ungzipDir, replaceHostFile, binaryMirror, options);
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
			const downloadFile = "lib/tasks/download.js";
			const original = await readPackageFile(ungzipDir, downloadFile);
			if (original) {
				// return version ? prepend('desktop/' + version) : prepend('desktop');
				const afterContent =
					'return "' +
					binaryMirror.host +
					'/" + version + "/' +
					targetPlatform +
					'/cypress.zip"; // hack by np\n';
				const content = original
					.toString()
					.replace(
						"return version ? prepend(`desktop/${version}`) : prepend('desktop')",
						afterContent
					)
					.replace(
						"return version ? prepend('desktop/' + version) : prepend('desktop');",
						afterContent
					);
				await writePackageFile(ungzipDir, downloadFile, content);
			}
		}
	} else if (pkg.name === "vscode") {
		// https://github.com/Microsoft/vscode-extension-vscode/blob/master/bin/install#L64
		await replaceHostInFile(pkg, ungzipDir, "bin/install", binaryMirror, options);
	}
}

function binaryMirrorFiles(pkg, binaryMirror) {
	const files = [...(binaryMirror.replaceHostFiles || ["lib/index.js", "lib/install.js"])];
	if (/node-pre-gyp install/.test(pkg.scripts?.install || ""))
		files.push("node_modules/node-pre-gyp/lib/util/versioning.js");
	if (pkg.name === "cypress") files.push("lib/tasks/download.js");
	if (pkg.name === "vscode") files.push("bin/install");
	return files;
}

// read package.json to merge into realPkg
// name, version 与 dist 保留 registry 的值: tarball 可以自称其他包, 冒用其 allowScripts 放行与链接名
async function mergePackageMeta(pkg, ungzipDir, options) {
	const trusted = { name: pkg.name, version: pkg.version, dist: pkg.dist };
	const fullMeta = await utils.readPackageJSON(ungzipDir);
	lockUrl.assertManifest(fullMeta);
	delete fullMeta._resolved;
	if (fullMeta.name !== pkg.name || fullMeta.version !== pkg.version) {
		options.pendingMessages.push([
			"warn",
			"%s %s: package.json in the tarball declares %s, using the registry name and version",
			chalk.magenta("manifest mismatch"),
			chalk.gray(`${pkg.name}@${pkg.version}`),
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

async function snapshotBinaryFiles(pkg, dir, binaryMirror) {
	const files = {};
	for (const file of binaryMirrorFiles(pkg, binaryMirror)) {
		const content = await readPackageFile(dir, file);
		if (content) files[file] = content.toString("base64");
	}
	const { name, version, scripts, binary } = pkg;
	return { pkg: { name, version, scripts, binary }, binary, files };
}

const BINARY_SNAPSHOT_FILE = ".np-binary-snapshot.json";

async function saveBinarySnapshot(dir, archive, snapshot, options) {
	options.mirror.binaryPackages.set(dir, snapshot);
	const entry = installState.entryDirectory(dir);
	if (entry) {
		await fs.writeFile(
			path.join(entry, BINARY_SNAPSHOT_FILE),
			JSON.stringify({ archive, ...snapshot })
		);
	}
}

async function loadBinarySnapshot(dir) {
	const entry = installState.entryDirectory(dir);
	if (!entry) return null;
	const installed = await installState.get(dir);
	if (!installed?.archive) return null;
	const file = path.join(entry, BINARY_SNAPSHOT_FILE);
	if (!(await fs.lstat(file).catch(() => null))?.isFile()) return null;
	const data = await utils.readJSON(file);
	return data.archive === installed.archive && data.pkg && data.files ? data : null;
}

module.exports.useBinarySource = async (dir, source, options) => {
	if (!options.mirror) return;
	const snapshots = options.mirror.binaryPackages;
	const snapshot = snapshots.get(dir) || (await loadBinarySnapshot(dir));
	if (!snapshot) return;
	const binaryMirror = options.binaryMirrors?.[snapshot.pkg.name];
	if (!binaryMirror) return;
	snapshots.set(dir, snapshot);
	for (const file of binaryMirrorFiles(snapshot.pkg, binaryMirror)) {
		if (!Object.prototype.hasOwnProperty.call(snapshot.files, file)) continue;
		await writePackageFile(dir, file, Buffer.from(snapshot.files[file], "base64"));
	}
	const pkgMeta = { binary: snapshot.binary };
	if (source === "mirror") {
		await applyBinaryMirror(snapshot.pkg, dir, binaryMirror, pkgMeta, options);
	}
	await writePackageMetadata(dir, pkgMeta);
};

async function packageFile(dir, file) {
	const root = await fs.realpath(dir);
	const absolute = path.resolve(root, file);
	if (!absolute.startsWith(root + path.sep)) return null;
	const stat = await fs.lstat(absolute).catch(err => {
		if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
	});
	if (!stat?.isFile()) return null;
	const physical = await fs.realpath(absolute);
	if (!physical.startsWith(root + path.sep)) return null;
	return { physical, mode: stat.mode };
}

async function readPackageFile(dir, file) {
	const target = await packageFile(dir, file);
	return target && fs.readFile(target.physical);
}

async function writePackageFile(dir, file, content) {
	const target = await packageFile(dir, file);
	if (!target) return;
	const temporary = path.join(path.dirname(target.physical), `.np-${randomUUID()}.tmp`);
	try {
		await fs.writeFile(temporary, content, { flag: "wx", mode: target.mode & 0o777 });
		await fs.rename(temporary, target.physical);
	} finally {
		await fs.rm(temporary, { force: true });
	}
}

async function writePackageMetadata(dir, metadata) {
	const data = await readPackageFile(dir, "package.json");
	if (!data) throw new Error("Package metadata file is missing");
	const pkg = JSON.parse(data.toString());
	await writePackageFile(
		dir,
		"package.json",
		JSON.stringify({ ...pkg, ...metadata }, null, 2) + "\n"
	);
}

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

async function replaceHostInFile(pkg, dir, file, binaryMirror, globalOptions) {
	const original = await readPackageFile(dir, file);
	if (!original) return;
	let content = original.toString();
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
	await writePackageFile(dir, file, content);
	globalOptions.console.info(
		"%s download from mirrors: %j, changed file: %s",
		chalk.gray(`${pkg.name}@${pkg.version}`),
		replaceHostMap,
		file
	);
}
