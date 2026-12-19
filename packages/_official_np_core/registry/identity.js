// 物理目录沿用各自历史哈希: np 保留尾斜杠, npd 去掉尾斜杠.
"use strict";

const { createHash } = require("node:crypto");
const path = require("node:path");

exports.manifestFile = (cache, name, url) =>
	path.join(cache, "np-manifests", name, createHash("md5").update(url).digest("hex") + ".json");

exports.scopeOf = name => {
	if (name[0] === "@") return name.slice(0, name.indexOf("/"));
};

exports.createSource = ({ config, foreignConfig, utils, trimSlash }) => {
	function scopeRegistryOf(scope) {
		return config.get(scope + ":registry") || foreignConfig.registry(scope + ":registry");
	}

	function registryFor(name, options) {
		const scope = exports.scopeOf(name);
		return (
			(scope && scopeRegistryOf(scope)) ||
			options.mirror?.officialRegistry ||
			options.registry
		);
	}

	function identity(name, options) {
		const registry = registryFor(name, options);
		const url = utils.stripUrlAuth(trimSlash ? registry || "" : registry);
		return createHash("sha256")
			.update(trimSlash ? url.replace(/\/+$/, "") : url)
			.digest("hex");
	}

	function mirrorFor(name, options) {
		const scope = exports.scopeOf(name);
		if (scope && scopeRegistryOf(scope)) return null;
		return options.mirror || null;
	}

	return { scopeRegistryOf, registryFor, identity, mirrorFor };
};
