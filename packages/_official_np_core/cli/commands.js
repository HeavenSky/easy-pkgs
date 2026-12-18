// 两个长入口的帮助和分派共享命令表, 安装逻辑按需从各自包加载.
"use strict";

function commands(uninstallSummary) {
	return [
		{
			name: "install",
			aliases: ["i", "add"],
			summary: "install dependencies with npm / pnpm style defaults",
		},
		{ name: "uninstall", aliases: ["remove", "rm"], summary: uninstallSummary },
		{
			name: "update",
			aliases: ["up", "upgrade"],
			summary: "remove node_modules then reinstall",
		},
		{ name: "link", aliases: ["ln"], summary: "link local folders or global packages" },
		{
			name: "fetch",
			aliases: [],
			summary: "only download and extract packages, no dependencies or scripts",
		},
		{
			name: "rebuild",
			aliases: [],
			summary: "rerun lifecycle scripts of installed dependencies",
		},
		{
			name: "approve-scripts",
			aliases: ["approve"],
			summary: "allow install scripts of dependencies in package.json allowScripts",
		},
		{
			name: "deny-scripts",
			aliases: ["deny"],
			summary: "deny install scripts of dependencies in package.json allowScripts",
		},
		{
			name: "prune",
			aliases: [],
			summary: "remove unreferenced package versions or prune to selected dependency fields",
		},
		{ name: "completions", aliases: [], summary: "print shell completion scripts" },
		...Object.entries({
			list: "compare declared, installed and locked dependencies",
			why: "show dependency chains leading to a package",
			deps: "inspect the local dependency plan",
			doctor: "inspect project layout and lock conflicts",
			config: "show non-sensitive settings and their sources",
			cache: "report cache use, verify archives or preview cleanup",
			migrate: "preview npm and pnpm compatibility without writing files",
			view: "query a package version in the selected registry",
			ping: "check the selected registry",
		}).map(([name, summary]) => ({ name, aliases: [], summary, query: true })),
	];
}

exports.createCli = ({
	bin,
	version,
	profile,
	help,
	options,
	handlers,
	services,
	uninstallSummary,
}) => {
	const list = commands(uninstallSummary);
	const find = name => list.find(cmd => cmd.name === name || cmd.aliases.includes(name));

	function main(args) {
		if (args[0] === "--_complete") {
			if (args.length === 1) return require("./candidates").query();
			return;
		}
		profile.use(bin);
		const [first, ...rest] = args;
		if (first === "-v" || first === "--version") {
			console.log(`${bin} v${version}`);
			return;
		}
		if (first === "-h" || first === "--help") {
			console.log(help.commands(list));
			return;
		}
		const name = first === "help" ? rest[0] : first;
		const cmd = name && find(name);
		if (!cmd) {
			if (name) console.error(`${bin}: unknown command "${name}"`);
			console.log(help.commands(list));
			if (first !== "help" || name) process.exitCode = 1;
			return;
		}
		const params = first === "help" ? ["--help"] : rest;
		if (cmd.name === "completions") {
			if (params.length === 1 && ["-v", "--version"].includes(params[0])) {
				console.log(`${bin} v${version}`);
				return;
			}
			return require("./completions").generate(params, bin, list, options);
		}
		return dispatch(cmd, params);
	}

	function dispatch(cmd, params) {
		const end = params.indexOf("--");
		const flags = end < 0 ? params : params.slice(0, end);
		const preview =
			["install", "update"].includes(cmd.name) &&
			flags.some(flag => /^--(?:no-)?dry-run(?:=|$)/.test(flag));
		if (cmd.query || preview) {
			return require("./query").run(cmd.name, params, profile.bin(), services);
		}
		const invalidWorkspace = flags.some(
			flag =>
				/^--(?:no-)?(?:workspaces|ws)(?:=|$)/.test(flag) &&
				(!options.install.alias.ws ||
					(flag.includes("=") && !/=(?:true|false)$/.test(flag)))
		);
		if (invalidWorkspace) {
			console.error(
				profile.bin() + ": Use np-x install --workspace=<name> in a clean workspace layout."
			);
			process.exitCode = 1;
			return;
		}
		if (flags.some(flag => /^--(?:no-)?(?:workspace|package)(?:=|$)/.test(flag))) {
			try {
				const choice = require("../spec/project").selection(
					cmd.name,
					params,
					!!options.install.alias.ws
				);
				if (choice.targets.length || choice.selectors.length) {
					return handlers.install(choice.rest, choice);
				}
			} catch (err) {
				console.error(profile.bin() + ": " + err.message);
				process.exitCode = 1;
				return;
			}
		}
		return handlers[cmd.name](params);
	}

	// 简写入口必须保留从父脚本继承的 profile.
	return { main, run: (name, args) => dispatch(find(name), args) };
};
