// 共用一次安装内的元数据等待、离线重验与官方源回退顺序, 不跨会话共享状态.
"use strict";

module.exports = async function selectMetadata(pkg, options, services) {
	const { getFullPackageMeta, mirrorFor, utils, debug } = services;
	const packageMetaKey = `npm:resolve:package:${pkg.name}`;
	let packageMeta = options.cache[packageMetaKey];
	if (!packageMeta) {
		// 必须先登记再请求, 否则并发的不同版本范围会重复拉取同一份元数据.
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
	if (missing && !options.offline && mirrorFor(pkg.name, options) && !packageMeta.fromOfficial) {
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
	return { packageMeta, realPkgVersion, distTags };
};
