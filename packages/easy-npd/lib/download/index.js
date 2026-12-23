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
	const fetch = LOCAL_TYPES.includes(pkg.type)
		? local
		: pkg.type === "remote"
			? remote
			: pkg.type === "git"
				? git
				: npm;
	const ui = options.progresses?.ui;
	if (ui && fetch !== npm) {
		return ui.source(pkg, () => fetch(pkg, options));
	}
	return await fetch(pkg, options);
}

module.exports.checkRegistryOnly = checkRegistryOnly;
