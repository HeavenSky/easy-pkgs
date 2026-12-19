// 仅在命令命中后加载本包的执行模块.
"use strict";

let createCli;
try {
	({ createCli } = require("../_core/cli/commands"));
} catch (error) {
	if (error.code === "MODULE_NOT_FOUND") {
		console.error(
			"Missing installer core. In a source checkout run pnpm --filter easy-npd run build from the repository root."
		);
	}
	throw error;
}

module.exports = createCli({
	bin: "npd-x",
	version: require("../../package.json").version,
	profile: require("./profile"),
	help: require("./help"),
	options: require("./options"),
	uninstallSummary: "remove packages, their version folders and hoisted links nothing uses",
	services: () => ({
		types: require("../dependency_types"),
		resolution: require("../resolution"),
		importer: require("../lockfile_resolver"),
		defaults: require("./profile").defaultArgs(),
		config: require("../np_config"),
		foreign: require("../foreign_config"),
		utils: require("../utils"),
		lock: require("../np_lock"),
		get: require("../get"),
		mirror: require("../mirror"),
		scripts: require("../allow_scripts"),
	}),
	handlers: {
		install: (args, selection) => require("./install")(args, selection),
		uninstall: args => require("./uninstall")(args),
		update: args => require("./update")(args),
		link: args => require("./link")(args),
		fetch: args => require("./install")(args, { mode: "fetch" }),
		rebuild: args => require("./install")(args, { mode: "rebuild" }),
		"approve-scripts": args => require("./approve_scripts")(args),
		"deny-scripts": args => require("./approve_scripts").deny(args),
		prune: args => require("./prune")(args),
	},
});
