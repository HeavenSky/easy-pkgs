// minimist 参数与补全共用同一组类型、别名和产品能力.
"use strict";

const ignored = ["audit", "fund", "progress", "color", "update-notifier", "silent", "quiet"];
const multi = ["allow-scripts", "only", "include", "omit", "exclude"];
const negative = ["cache", "save"];
const basic = { boolean: ["version", "help"], alias: { v: "version", h: "help" } };
const globalAlias = { ...basic.alias, g: "global" };

module.exports = ({ workspaces }) => {
	// 维持旧的声明顺序, 距离相同的拼写提示按首次命中决定.
	const tristate = workspaces
		? ["strict-ssl", "strict-allow-scripts", "dangerously-allow-all-scripts", "lockfile"]
		: ["dangerously-allow-all-scripts", "strict-allow-scripts", "strict-ssl", "lockfile"];
	const alias = workspaces ? { ...globalAlias, ws: "workspaces" } : globalAlias;
	const install = {
		string: [
			"loglevel",
			"registry",
			"prefix",
			"forbidden-licenses",
			"proxy",
			"https-proxy",
			"noproxy",
			"cafile",
			...multi,
			"write",
			"from-package-lock",
			"probe-cache",
			...(workspaces ? ["public-hoist-pattern"] : []),
		],
		boolean: [
			...ignored,
			...basic.boolean,
			"production",
			"prod",
			"global",
			"write-exact",
			"ignore-scripts",
			...(workspaces ? ["foreground-scripts"] : []),
			"detail",
			"trace",
			"engine-strict",
			"registry-only",
			"prefer-offline",
			...(workspaces ? ["shamefully-hoist", "workspaces", "offline"] : []),
			"refresh-cache",
			"frozen-lockfile",
			...(workspaces ? ["clean-only"] : ["offline", "foreground-scripts"]),
			...tristate,
		],
		alias: { ...globalAlias, r: "registry", ...(workspaces ? { ws: "workspaces" } : {}) },
	};
	const uninstall = {
		string: ["prefix", "write"],
		boolean: [...basic.boolean, "global", ...(workspaces ? ["workspaces"] : [])],
		alias,
	};
	const prune = {
		boolean: ["help", "version", "dry-run", "global", "prod"],
		string: ["only"],
		alias: globalAlias,
	};
	const review = {
		boolean: ["help", "version", "all", "pending", "pin", "global"],
		default: { pin: true },
		alias: globalAlias,
	};
	const update = { ...basic, boolean: [...basic.boolean, "clean-only"] };
	const link = { ...basic, string: ["prefix"] };
	return {
		install,
		uninstall,
		prune,
		review,
		update,
		link,
		basic,
		ignored,
		multi,
		negative,
		tristate,
	};
};
