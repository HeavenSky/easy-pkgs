// 共用长短入口的选项解析, 拼错开关时在安装或写锁之前报错.
"use strict";

const parseArgs = require("minimist");
const STANDARD_DEP_FIELDS = new Set([
	"dependencies",
	"devDependencies",
	"optionalDependencies",
	"peerDependencies",
	"bundleDependencies",
	"bundledDependencies",
]);

function getSkippedDepFields(pkg, rootFields) {
	return Object.keys(pkg).filter(
		field =>
			/^[a-z][a-zA-Z0-9]*Dependencies$/.test(field) &&
			!STANDARD_DEP_FIELDS.has(field) &&
			!rootFields.includes(field) &&
			pkg[field] &&
			typeof pkg[field] === "object" &&
			Object.keys(pkg[field]).length > 0
	);
}

module.exports = (bin, cliProfile, options, utils, debug) => {
	const {
		install: PARSE_OPTIONS,
		ignored: IGNORED_COMPAT_FLAGS,
		negative: NEGATABLE_FLAGS,
		tristate: TRI_STATE_FLAGS,
		multi,
	} = options;
	const MULTI_VALUE_ARGS = new Set(["_", ...multi]);
	const { userError } = utils;
	const REMOVED_ARGS = {
		save: "packages are saved to dependencies by default",
		"save-dev": "use --write=dev",
		"save-optional": "use --write=optional",
		"save-exact": "use --write-exact",
		"save-client": "use --write=client",
		"save-build": "use --write=build",
		"save-isomorphic": "use --write=isomorphic",
		"save-deps": "use --write=<type>",
		client: "use --only=client,build,isomorphic",
		"with-deps": "use --include=<type>",
		optional: "use --omit=optional",
		"legacy-peer-deps": "use --omit=peer",
		"cache-strict":
			"--production no longer turns off the disk cache, use --no-cache to turn it off",
		"dependencies-tree": "np-lock.json records the resolved versions",
		"save-dependencies-tree": "np-lock.json records the resolved versions",
		"lockfile-path": "use --from-package-lock",
		"fetch-only": `use ${bin}-x fetch`,
		rebuild: `use ${bin}-x rebuild`,
		root: `run ${bin} in that folder instead`,
		flatten: "it is no longer supported",
		"fix-bug-versions": "it is no longer supported",
		"tarball-url-mapping": "it is no longer supported",
		china: "public registries and binary mirrors switch automatically by speed",
		"custom-china-mirror-url": "binary mirrors switch automatically by speed",
		prune: "it silently broke packages such as @tsconfig/*",
		"force-link-latest": "the latest version is always linked",
	};
	if (bin === "np") {
		REMOVED_ARGS.workspace = "run np inside the workspace folder instead";
		REMOVED_ARGS.dedup = "use --shamefully-hoist";
		REMOVED_ARGS["disable-fallback-store"] =
			"fallback links in node_modules/.np/node_modules are always created";
	} else {
		REMOVED_ARGS["high-speed-store"] = "it is no longer supported";
		REMOVED_ARGS["disable-dedupe"] =
			"the latest version of every package is always linked into node_modules";
	}
	const REMOVED_SHORT_ARGS = {
		S: "packages are saved to dependencies by default",
		D: "use --write=dev",
		O: "use --write=optional",
		E: "use --write-exact",
		d: "use --detail",
		c: "public registries and binary mirrors switch automatically by speed",
	};
	if (bin === "np") REMOVED_SHORT_ARGS.w = REMOVED_ARGS.workspace;

	const KNOWN_FLAGS = new Set([
		...PARSE_OPTIONS.string,
		...PARSE_OPTIONS.boolean,
		...Object.keys(PARSE_OPTIONS.alias),
		...NEGATABLE_FLAGS,
	]);
	const SHORT_STRING_FLAGS = new Set(
		Object.keys(PARSE_OPTIONS.alias).filter(
			key => key.length === 1 && PARSE_OPTIONS.string.includes(PARSE_OPTIONS.alias[key])
		)
	);

	// 未知开关报错: minimist 会静默接受, 拼错的 --frozen-lockfile 让锁文件校验失效, --prodd 什么都不装还退出 0
	// --key=value 形式的未知参数仍然接受, 与 npm 一样作为 npm_config_<key> 传给安装脚本(例如二进制镜像地址); -- 之后的参数不检查
	function rejectUnknownFlags(flagArgs) {
		for (const arg of flagArgs) {
			if (arg.startsWith("--")) {
				if (arg.includes("=")) continue;
				const name = arg.slice(2);
				if (
					KNOWN_FLAGS.has(name) ||
					(name.startsWith("no-") && KNOWN_FLAGS.has(name.slice(3)))
				)
					continue;
				const negated = name.startsWith("no-") && !KNOWN_FLAGS.has(name);
				const suggestion = closestFlag(negated ? name.slice(3) : name);
				const hint = suggestion
					? ` (did you mean --${negated ? "no-" : ""}${suggestion}?)`
					: "";
				throw userError(
					`unknown option ${arg}${hint}, run ${helpCommand()} to list the options`
				);
			} else if (/^-[^-\d]/.test(arg)) {
				// -gv 是 -g -v; -r 之后的字符是它的值
				for (const letter of arg.slice(1).split("=")[0]) {
					if (!PARSE_OPTIONS.alias[letter]) {
						throw userError(
							`unknown option -${letter} in ${arg}, run ${helpCommand()} to list the options`
						);
					}
					if (SHORT_STRING_FLAGS.has(letter)) break;
				}
			}
		}
	}

	const helpCommand = () => (cliProfile.bin() === bin ? `${bin} -h` : `${bin}-x install -h`);

	// 编辑距离不超过 name 长度的三分之一(至少 1, 最多 3)时给出最接近的已知开关
	function closestFlag(name) {
		let best = null;
		let bestDistance = Math.min(3, Math.max(1, Math.floor(name.length / 3)));
		for (const known of KNOWN_FLAGS) {
			if (known.length < 2 || IGNORED_COMPAT_FLAGS.includes(known)) continue;
			const distance = editDistance(name, known);
			if (distance <= bestDistance && (best === null || distance < bestDistance)) {
				best = known;
				bestDistance = distance;
			}
		}
		return best;
	}

	function editDistance(a, b) {
		let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
		for (let i = 1; i <= a.length; i++) {
			const cur = [i];
			for (let j = 1; j <= b.length; j++) {
				cur[j] = Math.min(
					prev[j] + 1,
					cur[j - 1] + 1,
					prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
				);
			}
			prev = cur;
		}
		return prev[b.length];
	}

	function parse(originalArgv) {
		// since minimist consider --no-xx is xx:false, we handle it manually here
		// --no-write 与 --no-save 相同
		const argv = {
			"no-save": originalArgv.includes("--no-save") || originalArgv.includes("--no-write"),
		};
		Object.assign(argv, parseArgs(originalArgv, PARSE_OPTIONS));

		const flagArgs = originalArgv.includes("--")
			? originalArgv.slice(0, originalArgv.indexOf("--"))
			: originalArgv;
		for (const name of TRI_STATE_FLAGS) {
			if (
				!flagArgs.some(
					arg =>
						arg === `--${name}` ||
						arg === `--no-${name}` ||
						arg.startsWith(`--${name}=`)
				)
			) {
				delete argv[name];
			}
		}
		for (const [name, value] of Object.entries(argv)) {
			if (Array.isArray(value) && !MULTI_VALUE_ARGS.has(name))
				argv[name] = value[value.length - 1];
		}
		for (const [name, hint] of Object.entries(REMOVED_ARGS)) {
			// --no-save 仍然有效, 只拒绝 --save
			const negated = name !== "save";
			if (
				flagArgs.some(
					arg =>
						arg === `--${name}` ||
						(negated && arg === `--no-${name}`) ||
						arg.startsWith(`--${name}=`)
				)
			) {
				throw userError(`--${name} has been removed, ${hint}`);
			}
		}
		for (const arg of flagArgs.filter(arg => /^-[^-]/.test(arg))) {
			const letter = [...arg.slice(1).split("=")[0]].find(
				letter => REMOVED_SHORT_ARGS[letter]
			);
			if (letter)
				throw userError(`-${letter} has been removed, ${REMOVED_SHORT_ARGS[letter]}`);
		}
		rejectUnknownFlags(flagArgs);
		if (flagArgs.includes("--write"))
			throw userError("--write only accepts the --write=<type> form, e.g. --write=dev");

		// 简写入口补上 --no-lockfile 与 --dangerously-allow-all-scripts; 命令行给出了同名参数或 --frozen-lockfile 时不补
		for (const [name, value] of Object.entries(cliProfile.defaultArgs())) {
			if (argv[name] !== undefined || (name === "lockfile" && argv["frozen-lockfile"]))
				continue;
			argv[name] = value;
		}

		return argv;
	}

	function getVersionSavePrefix() {
		try {
			return utils.getNpmConfig("save-prefix");
		} catch (err) {
			debug(`exec npm config get save-prefix ERROR: ${err.message}`);
			return "^";
		}
	}

	function getIgnoreScripts() {
		try {
			return utils.getNpmConfig("ignore-scripts") === "true";
		} catch (err) {
			debug(`exec npm config get ignore-scripts ERROR: ${err.message}`);
			return false;
		}
	}

	return { parse, getSkippedDepFields, getVersionSavePrefix, getIgnoreScripts };
};
