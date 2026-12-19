// minimist 参数与补全共用同一组类型、别名和产品能力.
"use strict";

const ignored = ["audit", "fund", "progress", "color", "update-notifier", "silent", "quiet"];
const multi = ["allow-scripts", "only", "include", "omit", "exclude"];
const negative = ["cache", "save"];
const basic = { boolean: ["version", "help"], alias: { v: "version", h: "help" } };
const globalAlias = { ...basic.alias, g: "global" };
const cacheModes = ["archive", "expanded"];
const targetOptions = [
	"--registry=",
	"--cache-mode=",
	"--offline",
	"--prefer-offline",
	"--refresh-cache",
	"--ignore-scripts",
	"--detail",
	"--dry-run",
	"--json",
];
const planOptions = [
	"--only=",
	"--include=",
	"--omit=",
	"--exclude=",
	"--production",
	"--prod",
	"--ignore-scripts",
	"--prefer-offline",
	"--refresh-cache",
	"--lockfile",
	"--no-lockfile",
	"--no-cache",
	"--detail",
	"--cache-mode=",
	"--registry=",
	"--frozen-lockfile",
	"--offline",
	"--dry-run",
	"--json",
];

function cacheMode(value, config) {
	const [source, mode] = [
		["command", value],
		["np_cache_mode", config && process.env.np_cache_mode],
		[".nprc", config?.get("cache-mode")],
		["default", "archive"],
	].find(([, candidate]) => candidate !== undefined);
	if (!cacheModes.includes(mode))
		throw Object.assign(new Error("Use --cache-mode=archive or --cache-mode=expanded."), {
			userError: true,
			safe: true,
		});
	return { key: "cache-mode", value: mode, source };
}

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
			"cache-mode",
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
	const update = { ...basic, string: ["cache-mode"], boolean: [...basic.boolean, "clean-only"] };
	const link = { ...basic, string: ["prefix"] };
	return {
		cacheMode,
		cacheModes,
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

module.exports.cacheMode = cacheMode;
module.exports.targetOptions = targetOptions;
module.exports.planOptions = planOptions;
