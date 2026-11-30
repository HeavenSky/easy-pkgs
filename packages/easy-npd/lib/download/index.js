"use strict";

const npm = require("./npm");
const local = require("./local");
const remote = require("./remote");
const git = require("./git");
const { ALIAS_TYPES, LOCAL_TYPES, REGISTRY_TYPES } = require("../npa_types");
const utils = require("../utils");

function checkRegistryOnly(pkg, options) {
	const type = pkg.type === ALIAS_TYPES ? pkg.subSpec?.type : pkg.type;
	if (options.registryOnly && !REGISTRY_TYPES.includes(type)) {
		throw utils.userError(
			`Only registry packages are allowed, but "${pkg.displayName || pkg.raw}" is ${type}`
		);
	}
}

module.exports = async (pkg, options) => {
	checkRegistryOnly(pkg, options);
	const fetch = () => downloadPackage(pkg, options);
	return options.runDownload ? await options.runDownload(fetch) : await fetch();
};

async function downloadPackage(pkg, options) {
	if (LOCAL_TYPES.includes(pkg.type)) {
		return await local(pkg, options);
	}
	if (pkg.type === "remote") {
		return await remote(pkg, options);
	}
	if (pkg.type === "git") {
		return await git(pkg, options);
	}

	// type is `tag | version | range | alias`
	return await npm(pkg, options);
}

module.exports.checkRegistryOnly = checkRegistryOnly;
