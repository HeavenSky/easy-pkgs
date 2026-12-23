// 两种布局共用 registry 选版、清单缓存、签名刷新和压缩包下载, 解包与实例发布由布局负责.
"use strict";

const { randomUUID } = require("node:crypto");
const { createWriteStream, createReadStream } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const bytes = require("bytes");
const destroy = require("destroy");
const chalk = require("chalk");
const dayjs = require("dayjs");
const { family: getLibcFamily } = require("detect-libc");
const lockUrl = require("../lock/lock_url");
const getExpectedDigest = require("./digest");
const { scopeOf, manifestFile } = require("./identity");
const selectMetadata = require("./metadata");
const manifestIndex = require("./manifest_index");
const prefetch = require("./prefetch");
const raw = require("../store/raw");
const origin = require("../store/origin");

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

module.exports = ({ source, get, utils, mirrors, debug, label }) => {
	const { identity, registryFor, scopeRegistryOf, mirrorFor: _getMirror } = source;

	async function select(pkg, options) {
		const dependenciesTree = options.cache.dependenciesTree;
		const {
			packageMeta,
			realPkgVersion: selected,
			distTags,
		} = await selectMetadata(pkg, options, {
			getFullPackageMeta,
			mirrorFor: _getMirror,
			identity,
			utils,
			debug,
		});
		let realPkgVersion = selected;
		let fixDependencies;
		let fixScripts;

		if (!realPkgVersion) {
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
		dependenciesTree[pkg.raw] = realPkg;
		if (options.lockPackages) options.lockPackages[pkg.raw] = realPkg;
		return realPkg;
	}

	async function _getCacheInfo(
		fullname,
		globalOptions,
		{ officialOnly = false, revalidate = false } = {}
	) {
		let registry = globalOptions.registry;
		const scope = scopeOf(fullname);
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
		info.cacheFile = manifestFile(globalOptions.cacheDir, fullname, info.pkgUrl);
		// --refresh-cache 与回官方源重拉时不读旧缓存, 拉取后覆盖写入
		const exists =
			(globalOptions.offline || (!globalOptions.refreshCache && !officialOnly)) &&
			(await utils.exists(info.cacheFile));
		if (!exists) {
			await utils.mkdirp(path.dirname(info.cacheFile));
			return info;
		}
		const cacheContent = await fs.readFile(info.cacheFile);
		info.cache = manifestIndex.read(
			info.cacheFile,
			cacheContent,
			globalOptions,
			info.pkgUrl,
			get,
			mirrors,
			revalidate
		);
		if (info.cache) {
			globalOptions.console?.info?.("[cache] hit manifest index: %s", fullname);
			return info;
		}
		try {
			const parsed = JSON.parse(cacheContent);
			const manifests = lockUrl.cachePackument(parsed.manifests);
			if (manifests) info.cache = { ...parsed, manifests };
		} catch {
			globalOptions.console.warn(label + " Ignore invalid cache file %s", info.cacheFile);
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
		if (!info.cache) {
			return await _fetchFullPackageMetaWithCache(
				info.pkgUrl,
				globalOptions,
				info.cacheFile,
				null,
				info.mirrorUrls
			);
		}
		const preferCache = globalOptions.preferOffline && !fetchOptions.revalidate;
		if (
			globalOptions.offline ||
			preferCache ||
			(!fetchOptions.revalidate && info.cache.expired > Date.now())
		) {
			globalOptions.totalCacheJSONCount += 1;
			return info.cache.manifests;
		}
		return await _fetchFullPackageMetaWithCache(
			info.pkgUrl,
			globalOptions,
			info.cacheFile,
			info.cache,
			info.mirrorUrls
		);
	}

	async function _fetchFullPackageMetaWithCache(
		pkgUrl,
		globalOptions,
		cacheFile,
		cache,
		mirrorUrls
	) {
		const etag = cache && cache.etag;
		let result;
		try {
			result = await _fetchFullPackageMeta(pkgUrl, globalOptions, etag, !!cache, mirrorUrls);
		} catch (err) {
			if (cache) {
				globalOptions.console.warn(
					label + " Request %s error, use cache instead",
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
			if (!cache?.manifests || !etag) throw new Error("Unexpected registry 304 response");
			if (!manifestIndex.renew(globalOptions, cache, expired)) {
				cache.expired = expired;
				delete cache.headers;
				cache.manifests = lockUrl.cachePackument(cache.manifests);
				if (cache.manifests)
					await manifestIndex.write(
						cacheFile,
						cache,
						globalOptions,
						pkgUrl,
						get,
						mirrors
					);
			}
			globalOptions.totalEtagHitCount += 1;
			globalOptions.totalCacheJSONCount += 1;
			return cache.manifests;
		}
		const manifests = lockUrl.cachePackument(result.data);
		if (manifests) {
			await manifestIndex.write(
				cacheFile,
				{ etag: headers.etag, expired, manifests },
				globalOptions,
				pkgUrl,
				get,
				mirrors
			);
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
				mirrorUrls: globalOptions.prefetch ? null : mirrorUrls,
				...(globalOptions.prefetch ? { retry: 0, followRedirect: false } : {}),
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

	async function validate(pkg) {
		lockUrl.assertManifest(pkg);
		pkg.dist = lockUrl.registryDist(pkg.dist);
		if (!utils.matchPlatform(process.platform, pkg.os)) {
			const errMsg = `[${pkg.name}@${pkg.version}] skip download because ${pkg.os.join(", ")} does not include your platform ${process.platform}`;
			const err = new Error(errMsg);
			err.name = "UnSupportedPlatformError";
			throw err;
		}
		if (!utils.matchPlatform(process.arch, pkg.cpu)) {
			const errMsg = `[${pkg.name}@${pkg.version}] skip download because ${pkg.cpu.join(", ")} does not include your arch ${process.arch}`;
			const err = new Error(errMsg);
			err.name = "UnSupportedPlatformError";
			throw err;
		}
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
			debug("[%s@%s] GET streaming %j", pkg.name, pkg.version, utils.redactUrl(tarballUrl));
			if (pkg.dist.runtimeTarball) tarballUrl = await runtimeArchiveUrl(pkg, options);
			const end = options.progresses?.ui?.begin("Downloading", pkg);
			const result = await get(
				tarballUrl,
				{
					timeout: options.streamingTimeout || options.timeout,
					followRedirect: true,
					retry,
					streaming: true,
				},
				options
			).finally(end);

			if (result.status !== 200) {
				try {
					result.res.on("error", () => {});
					destroy(result.res);
				} catch (err) {
					options.console.warn(label + " ignore destroy response stream error: %s", err);
				}
				throw new Error(
					`Download ${utils.redactUrl(tarballUrl)} status: ${result.status} error, should be 200`
				);
			}

			result.res.tarballUrl = pkg.dist.runtimeTarball ? pkg.dist.tarball : tarballUrl;
			return result.res;
		}

		let name = pkg.name;
		if (name[0] === "@") {
			name = name.split("/")[1];
		}
		const parentDir = path.join(options.cacheDir, "np-tgz", pkg.name);
		const warming = prefetch.archive(options, pkg);
		if (warming) await warming;
		const digestKey = raw.cacheKey(pkg.dist);
		const tarballFile = path.join(parentDir, `${pkg.version}-${digestKey}.tgz`);
		let exists =
			(options.offline || !options.refreshCache) && (await utils.exists(tarballFile));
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
			const output = createWriteStream(tmpFile);
			const finish = options.progresses?.ui?.transfer(pkg, () => output.bytesWritten);
			const result = await get(
				tarballUrl,
				{
					timeout: options.streamingTimeout || options.timeout,
					followRedirect: true,
					retry,
					writeStream: output,
				},
				options
			).catch(async err => {
				finish?.(false);
				await closeStream(output);
				await fs.rm(tmpFile, { force: true }).catch(() => {});
				throw err;
			});

			finish?.(result.status === 200);
			if (result.status !== 200) {
				throw new Error(
					`Download ${utils.redactUrl(tarballUrl)} status: ${result.status} error, should be 200`
				);
			}
			// make sure tarball file is not exists again
			exists =
				(options.offline || !options.refreshCache) && (await utils.exists(tarballFile));
			if (!exists) {
				try {
					await fs.rename(tmpFile, tarballFile);
				} catch (err) {
					if (err.code === "EPERM") {
						// Error: EPERM: operation not permitted, rename
						exists = await utils.exists(tarballFile);
						if (exists) {
							await fs.rm(tmpFile, { force: true });
						} else {
							throw err;
						}
					} else {
						throw err;
					}
				}
			} else {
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

	async function mergePackageMeta(pkg, ungzipDir, options) {
		const trusted = { name: pkg.name, version: pkg.version, dist: pkg.dist };
		const fullMeta = await utils.readPackageJSON(ungzipDir);
		lockUrl.assertManifest(fullMeta);
		origin.attach(fullMeta, {});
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

	return {
		closeStream,
		select,
		validate,
		getFullPackageMeta,
		getTarballStream,
		mergePackageMeta,
	};
};
