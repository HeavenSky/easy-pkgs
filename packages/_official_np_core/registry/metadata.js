// 共用一次安装内的元数据等待、离线重验与官方源回退顺序, 不跨会话共享状态.
"use strict";

const schedule = require("./schedule");
const prefetch = require("./prefetch");
const index = require("./manifest_index");
// 服务端可以返回任意 manifest 字段, 并发状态不可取自 manifest.
const refreshes = Symbol("refreshes");
const selections = Symbol("selections");

module.exports = async function selectMetadata(pkg, options, services) {
	const { getFullPackageMeta, mirrorFor, utils, debug } = services;
	const origin = services.identity?.(pkg.name, options) || "";
	const packageMetaKey = `npm:resolve:package:${origin}:${pkg.name}`;
	const load = flags =>
		schedule.run(options, "metadata", origin, () =>
			getFullPackageMeta(pkg.name, options, flags)
		);
	let packageMeta = options.cache[packageMetaKey];
	if (!packageMeta) {
		// 必须先登记再请求, 否则并发的不同版本范围会重复拉取同一份元数据.
		packageMeta = { done: false };
		options.cache[packageMetaKey] = packageMeta;
		let err;
		try {
			const fullMeta = (await prefetch.metadata(options, packageMetaKey)) || (await load());
			Object.assign(packageMeta, fullMeta);
			packageMeta.done = true;
			packageMeta.allVersions = Object.keys(packageMeta.versions);
		} catch (e) {
			err = e;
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

	async function refresh(key, flags) {
		const jobs = packageMeta[refreshes] || (packageMeta[refreshes] = new Map());
		if (!jobs.has(key)) {
			const job = load(flags)
				.then(data => {
					index.reset(packageMeta);
					Object.assign(packageMeta, data, {
						[selections]: new Map(),
						[key]: true,
						allVersions: Object.keys(data.versions),
					});
				})
				.finally(() => jobs.delete(key));
			jobs.set(key, job);
		}
		await jobs.get(key);
	}

	let spec = pkg.fetchSpec;
	// 未写版本(`np i foo`)或写 `*` 时按 latest 取, 但 latest 的 engines 不兼容当前 Node.js 时改选兼容的版本
	const implicitTag = spec === "*" || pkg.rawSpec === "";
	if (spec === "*") {
		spec = "latest";
	}

	const pickVersion = () => {
		const cache = packageMeta[selections] || (packageMeta[selections] = new Map());
		const key = JSON.stringify([spec, implicitTag]);
		if (!cache.has(key)) {
			const picked = utils.findMaxSatisfyingVersion(
				spec,
				packageMeta["dist-tags"],
				packageMeta.allVersions,
				{ versions: index.hints(packageMeta), implicitTag }
			);
			cache.set(key, picked);
		}
		return cache.get(key);
	};

	let realPkgVersion = pickVersion();
	// preferOffline 直接用了缓存的 manifest: 缓存里没有需要的版本时联网重新校验一次
	if (
		(!realPkgVersion || !packageMeta.versions[realPkgVersion]) &&
		options.preferOffline &&
		!options.offline &&
		!packageMeta.revalidated
	) {
		try {
			await refresh("revalidated", { revalidate: true });
			realPkgVersion = pickVersion();
		} catch (err) {
			if (err.code === "ABORT_ERR") throw err;
			debug("[%s] revalidate cached manifests error: %s", pkg.name, err.message);
		}
	}
	// 镜像同步滞后时新版本只在官方源上: 找不到版本时绕过缓存向官方源重拉一次
	const missing = !realPkgVersion || !packageMeta.versions[realPkgVersion];
	if (missing && !options.offline && mirrorFor(pkg.name, options) && !packageMeta.fromOfficial) {
		try {
			await refresh("fromOfficial", { officialOnly: true });
			realPkgVersion = pickVersion();
		} catch (err) {
			if (err.code === "ABORT_ERR") throw err;
			debug("[%s] refetch manifests from official registry error: %s", pkg.name, err.message);
		}
	}
	return { packageMeta, realPkgVersion, distTags: packageMeta["dist-tags"] };
};
