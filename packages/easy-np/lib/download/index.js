const npm = require("./npm");
const local = require("./local");
const remote = require("./remote");
const git = require("./git");
const { LOCAL_TYPES, REMOTE_TYPES } = require("../npa_types");
const utils = require("../utils");
const SOURCE_NOT_ALLOWED = "NP_SOURCE_NOT_ALLOWED";

function checkSource(pkg, options) {
	if (options.registryOnly && REMOTE_TYPES.includes(pkg.type)) {
		const err = utils.userError(
			`Only registry and local packages are allowed, but "${pkg.displayName || pkg.raw}" is ${pkg.type}`
		);
		err.code = SOURCE_NOT_ALLOWED;
		throw err;
	}
}

module.exports = async (pkg, options) => {
	checkSource(pkg, options);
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
};

module.exports.checkSource = checkSource;
module.exports.SOURCE_NOT_ALLOWED = SOURCE_NOT_ALLOWED;
