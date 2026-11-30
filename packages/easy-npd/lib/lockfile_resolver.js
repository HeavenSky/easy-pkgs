"use strict";

const path = require("node:path");
const semver = require("semver");
const { REGISTRY_TYPES } = require("./npa_types");
const utils = require("./utils");

exports.createResolver = lockfile => {
	const version = lockfile?.lockfileVersion;
	if (version !== 2 && version !== 3) {
		throw utils.userError(
			`lockfileVersion ${version} is not supported, regenerate it with npm 7 or later (lockfileVersion >= 2)`
		);
	}
	const packages = lockfile.packages;
	if (!isRecord(packages) || !isRecord(packages[""])) {
		throw utils.userError("package-lock.json must contain a packages object with a root entry");
	}

	return (parentPath, name, spec) => {
		const parent = packages[parentPath];
		const declared =
			parent.optionalDependencies?.[name] ??
			parent.dependencies?.[name] ??
			parent.devDependencies?.[name] ??
			parent.peerDependencies?.[name];
		if (!declared || !REGISTRY_TYPES.includes(spec.type)) {
			throw utils.userError(
				`${parentPath || "."}: ${name} has no supported package-lock.json entry`
			);
		}
		const pkgPath = resolvePath(parentPath, name, packages);
		const { resolved, integrity, ...manifest } = packages[pkgPath] || {};
		if (
			manifest.link ||
			!semver.valid(manifest.version) ||
			(spec.type !== "tag" && !semver.satisfies(manifest.version, spec.fetchSpec)) ||
			(manifest.name !== undefined && spec.name !== manifest.name) ||
			typeof resolved !== "string" ||
			!/^https?:\/\//i.test(resolved) ||
			typeof integrity !== "string" ||
			!integrity
		) {
			throw utils.userError(
				`${parentPath || "."}: ${name} does not match a locked registry package in package-lock.json`
			);
		}
		return {
			pkgPath,
			manifest: { ...manifest, name: spec.name, dist: { integrity, tarball: resolved } },
		};
	};
};

function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resolvePath(parentPath, name, packages) {
	let dir = parentPath;
	for (;;) {
		const candidate = path.posix.join(dir, "node_modules", name);
		if (Object.prototype.hasOwnProperty.call(packages, candidate)) return candidate;
		if (!dir) return undefined;
		const parent = dir.lastIndexOf("/node_modules/");
		dir = parent < 0 ? "" : dir.slice(0, parent);
	}
}
