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
		{ name: "completions", aliases: [], summary: "print a Bash or Zsh completion script" },
	];
}

exports.createCli = ({ bin, version, profile, help, options, handlers, uninstallSummary }) => {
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
		return handlers[cmd.name](params);
	}

	// 简写入口必须保留从父脚本继承的 profile.
	return { main, run: (name, args) => handlers[find(name).name](args) };
};
