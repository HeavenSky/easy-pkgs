// 统一按 tag、范围、弃用状态与 Node 引擎约束选版.
"use strict";
const semver = require("semver");

exports.getMaxRange = spec => {
	// >=1.0.0 <2.0.0
	const r = /^>=.*?<(.*?)$/.exec(spec);
	if (r) {
		return r[1];
	}
};

const semverRangeCacheMap = new Map();
function getCacheSemverRange(range) {
	let semverRange = semverRangeCacheMap.get(range);
	if (semverRange === undefined) {
		try {
			semverRange = new semver.Range(range, { loose: true, includePrerelease: false });
		} catch {
			semverRange = null;
		}
		semverRangeCacheMap.set(range, semverRange);
	}
	return semverRange;
}

// faster semver.satisfies with Range Instance cache
// https://github.com/cnpm/npminstall/issues/453
// https://github.com/pnpm/pnpm/pull/6336
exports.fastSemverSatisfies = (version, range) => {
	const semverRange = getCacheSemverRange(range);
	if (semverRange) {
		try {
			return semverRange.test(
				new semver.SemVer(version, { loose: true, includePrerelease: false })
			);
		} catch {
			return false;
		}
	}
	return false;
};

// https://github.com/npm/node-semver/blob/09c69e23cdf6c69c51f83635482fff89ab2574e3/ranges/max-satisfying.js#L4
function fastSemverMaxSatisfying(versions, range) {
	const semverRange = getCacheSemverRange(range);
	if (!semverRange) return null;
	let max = null;
	let maxSV = null;
	for (const version of versions) {
		const semVersion = semver.parse(version, { loose: true });
		if (!semVersion) continue;
		if (semverRange.test(semVersion)) {
			if (!max || maxSV.compare(semVersion) === -1) {
				max = version;
				maxSV = semVersion;
			}
		}
	}
	return max;
}

// 对齐 npm-pick-manifest: 未写版本或写的是 range 时, 优先选未 deprecated 的版本, 其次选 engines.node 兼容当前 Node.js 的版本;
// 显式 tag 与精确版本原样使用; 范围内都不满足时仍返回原本会选中的版本, 由安装阶段告警
// options.versions: manifest 的 versions 字段, 不传时不检查 deprecated 与 engines
// options.implicitTag: spec 是未写版本时补上的 latest, 而不是用户显式写的 tag
exports.findMaxSatisfyingVersion = (spec, distTags, allVersions, options = {}) => {
	const { versions, nodeVersion = process.version, implicitTag = false } = options;
	// 0 最优; deprecated 的权重高于 engines 不兼容, 与 npm-pick-manifest 的排序一致
	const rank = version => {
		const manifest = versions && versions[version];
		if (!manifest) return 0;
		const node = manifest.engines && manifest.engines.node;
		return (
			(manifest.deprecated ? 2 : 0) +
			(node && !exports.fastSemverSatisfies(nodeVersion, node) ? 1 : 0)
		);
	};
	const maxSatisfying = range => {
		const max = fastSemverMaxSatisfying(allVersions, range);
		if (!max || rank(max) === 0) return max;
		for (let level = 0; level < rank(max); level++) {
			const candidate = fastSemverMaxSatisfying(
				allVersions.filter(version => rank(version) === level),
				range
			);
			if (candidate) return candidate;
		}
		return max;
	};

	// try tag first
	let realPkgVersion = distTags[spec];
	if (realPkgVersion) {
		if (implicitTag && rank(realPkgVersion) > 0) {
			const better = maxSatisfying("*");
			if (better && rank(better) < rank(realPkgVersion)) {
				realPkgVersion = better;
			}
		}
	} else {
		const version = semver.valid(spec);
		const range = semver.validRange(spec, true);
		if (
			exports.fastSemverSatisfies(distTags.latest, spec) &&
			(version || rank(distTags.latest) === 0)
		) {
			realPkgVersion = distTags.latest;
		} else if (version) {
			// use the valid version
			realPkgVersion = version;
		} else if (range) {
			realPkgVersion = maxSatisfying(range);
			if (realPkgVersion) {
				// try to use latest-{major} tag version on range
				// ^1.0.1 =range=> get 1.0.3 in (1.0.2, 1.0.3), but latest-1 tag is 1.0.2
				// finnaly we should use 1.0.2 on ^1.0.1
				const major = semver.major(realPkgVersion);
				if (major) {
					const latestMajorVersion = distTags[`latest-${major}`];
					if (
						latestMajorVersion &&
						exports.fastSemverSatisfies(latestMajorVersion, spec) &&
						rank(latestMajorVersion) <= rank(realPkgVersion)
					) {
						realPkgVersion = latestMajorVersion;
					}
				}
			}
		}
	}

	return realPkgVersion;
};
