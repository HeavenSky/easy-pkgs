// 依赖声明、缓存和锁文件的来源校验与脱敏.
"use strict";

const AUTH_QUERY =
	/^(?:auth|authorization|_auth(?:token)?|token|access[_-]?token|auth[_-]?token|password|api[_-]?key|sig(?:nature)?|key-pair-id|policy|x-amz-.+|x-goog-.+)$/i;
const URL_PREFIX = /(?:^|@)([a-z][a-z0-9+.-]*:\/\/)/i;
const DECLARATION_FIELD = /^(?:dependencies|[a-z][a-z0-9]*Dependencies|__fixDependencies)$/i;

function inspect(value) {
	if (typeof value !== "string") return null;
	const match = URL_PREFIX.exec(value);
	if (!match) return null;
	const index = match.index + (match[0][0] === "@" ? 1 : 0);
	try {
		const url = new URL(value.slice(index));
		const web = /^(?:git\+)?https?:$/i.test(url.protocol);
		const userinfo = Boolean(url.password || (web && url.username));
		const signed = [...url.searchParams].some(
			([key, value]) =>
				AUTH_QUERY.test(key) ||
				(key === "other_urls" && value.split(",").some(hasCredentials))
		);
		return { index, url, userinfo, signed };
	} catch {
		return null;
	}
}

function hasCredentials(value) {
	const result = inspect(value);
	return Boolean(result && (result.userinfo || result.signed));
}

exports.hasCredentials = hasCredentials;
exports.assertDeclaration = value => {
	if (!hasCredentials(value)) return;
	const error = new Error(
		"Dependency URLs must not contain credentials. Move HTTP credentials to source-specific npm configuration, or use the Git credential helper or SSH. Replace signed dependency URLs with a registry dependency or a stable authenticated endpoint."
	);
	error.code = "NP_DEPENDENCY_URL_AUTH";
	error.userError = true;
	throw error;
};

function forEachDeclaration(manifest, visit, includeDev = true) {
	for (const [field, declarations] of Object.entries(manifest)) {
		if (!includeDev && field === "devDependencies") continue;
		if (
			!DECLARATION_FIELD.test(field) ||
			!declarations ||
			Array.isArray(declarations) ||
			typeof declarations !== "object"
		)
			continue;
		for (const spec of Object.values(declarations)) visit(spec);
	}
	for (const field of ["overrides", "resolutions"]) {
		if (manifest[field]) visitRules(manifest[field], visit);
	}
}

function visitRules(rule, visit) {
	if (typeof rule === "string") {
		visit(rule);
	} else if (rule && typeof rule === "object") {
		for (const [key, value] of Object.entries(rule)) {
			visit(key);
			visitRules(value, visit);
		}
	}
}

exports.assertManifest = (pkg, includeDev = false) =>
	forEachDeclaration(pkg, exports.assertDeclaration, includeDev);

function containsCredentials(value) {
	if (typeof value === "string") {
		if (!value.includes("://")) return false;
		const addresses = value.match(/[a-z][a-z0-9+.-]*:\/\/[^\s'"<>`]+/gi) || [];
		return hasCredentials(value) || addresses.some(hasCredentials);
	}
	return Boolean(
		value &&
		typeof value === "object" &&
		Object.entries(value).some(
			([key, child]) => hasCredentials(key) || containsCredentials(child)
		)
	);
}

exports.legacyEntryHasCredentials = (key, pkg) => hasCredentials(key) || containsCredentials(pkg);

exports.registryDist = dist => {
	const info = inspect(dist?.tarball);
	if (!info?.userinfo && !info?.signed) return dist;
	if (info.userinfo) exports.assertDeclaration(dist.tarball);
	info.url.search = "";
	return { ...dist, tarball: info.url.href, runtimeTarball: true };
};

exports.cachePackument = manifest => {
	if (!manifest?.versions) return manifest;
	const versions = {};
	for (const [version, pkg] of Object.entries(manifest.versions)) {
		try {
			exports.assertManifest(pkg);
			const dev = pkg.devDependencies;
			const selected = { ...pkg, dist: exports.registryDist(pkg.dist) };
			// registry 包的开发依赖不参与安装, 旧归档可能仍带认证地址。
			if (dev && Object.values(dev).some(hasCredentials)) delete selected.devDependencies;
			if (containsCredentials(selected)) return null;
			versions[version] = selected;
		} catch (err) {
			if (err.code !== "NP_DEPENDENCY_URL_AUTH") throw err;
			return null;
		}
	}
	return { ...manifest, versions };
};

// 日志中的认证查询只保留参数名；锁文件和缓存用 registryDist 保留稳定地址。
exports.redactQuery = value =>
	value.replace(/([?&])([^=&#\s"'<>]+)=([^&#\s"'<>]*)/g, (match, separator, key) => {
		try {
			const decoded = decodeURIComponent(key);
			const nested =
				decoded.toLowerCase() === "other_urls" &&
				decodeURIComponent(match.slice(match.indexOf("=") + 1))
					.split(",")
					.some(hasCredentials);
			return AUTH_QUERY.test(decoded) || nested ? separator + key + "=***" : match;
		} catch {
			return match;
		}
	});
