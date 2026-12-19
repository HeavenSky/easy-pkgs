// 长入口的只读查询. stdout 只输出允许的字段, 不回显参数、原始 URL 或底层错误.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { manifestFile } = require("../registry/identity");
const semver = require("semver");
const npa = require("../spec/npa");
const project = require("../spec/project");
const graph = require("../plan/inspect");
const { cacheMode, planOptions } = require("./options");

const usage = {
	list: "list",
	why: "why <package>",
	deps: "deps [--only=<type>] [--include=<type>] [--omit=<type>] [--offline]",
	doctor: "doctor",
	config: "config list | config get <registry|lockfile|cache|cache-mode>",
	cache: "cache status | cache verify | cache clean --dry-run",
	view: "view <name[@range]> [--offline] [--registry=<url>]",
	ping: "ping [--registry=<url>]",
	migrate: "migrate --dry-run",
	install: "install --dry-run [--only=prod] [--include=<type>] [--omit=<type>]",
	update: "update --package=<name> --dry-run",
};

function check(ok, message = "Invalid arguments. See command help.") {
	if (!ok) throw Object.assign(new Error(message), { safe: true });
}

function settings(services, pkg, pnpm, override) {
	const { config, foreign } = services;
	const registries = [
		["command", override],
		["npm_registry", process.env.npm_registry],
		[".nprc", config.get("registry")],
		["npm", foreign.registry()],
		["default", "https://registry.npmjs.org"],
	];
	const [source, registry] = registries.find(([, value]) => !!value);
	const cache =
		process.env.np_cache ||
		process.env.npm_config_cache ||
		path.join(os.homedir(), ".np_tarball");
	const [lockSource, lockfile] = [
		["np_lockfile", foreign.toBool(process.env.np_lockfile)],
		["package.json", pkg.config?.np?.lockfile],
		["npm/pnpm", foreign.lockfile(pnpm)],
		["default", true],
	].find(([, value]) => typeof value === "boolean");
	return {
		registry,
		cache,
		lockfile,
		rows: [
			{ key: "registry", value: new URL(registry).origin, source },
			{ key: "lockfile", value: lockfile, source: lockSource },
			{
				key: "cache",
				value: fs.existsSync(cache) ? "present" : "absent",
				source: process.env.np_cache
					? "np_cache"
					: process.env.npm_config_cache
						? "npm_config_cache"
						: "default",
			},
		],
	};
}

async function registryQuery(command, arg, cfg, services, offline) {
	const ping = command === "ping";
	const request = ping ? null : npa(arg);
	check(ping || (request.registry && request.type !== "alias" && graph.validName(request.name)));
	const scope = request?.scope;
	const key = scope + ":registry";
	const scopedRegistry = scope && (services.config.get(key) || services.foreign.registry(key));
	const registry = scopedRegistry || cfg.registry;
	const address = new URL(registry);
	check(["http:", "https:"].includes(address.protocol), "Invalid registry.");
	const { utils } = services;
	const url = utils.formatPackageUrl(registry, ping ? "-/ping" : request.name);
	let data;
	if (offline) {
		check(!ping, "ping requires a network connection.");
		const mirror = services.mirror;
		const cacheRegistry =
			!scopedRegistry && mirror.sourceOf(registry)
				? mirror.DEFAULT_SOURCES.npm.registry
				: registry;
		const cacheUrl = utils.formatPackageUrl(cacheRegistry, request.name);
		const file = manifestFile(cfg.cache, request.name, cacheUrl);
		check(fs.existsSync(file), "No matching cached manifest for this registry.");
		data = JSON.parse(fs.readFileSync(file)).manifests;
	} else {
		const start = Date.now();
		const result = await services.get(
			url,
			{ timeout: 10000, retry: 0, followRedirect: false, dataType: "json" },
			{ registry, console: { warn() {}, info() {}, log() {} } }
		);
		check(result.status === 200, "Registry did not return a successful response.");
		if (ping)
			return [{ registry: address.origin, status: result.status, ms: Date.now() - start }];
		data = result.data;
	}
	const versions = data.versions;
	const spec = request.fetchSpec === "*" ? "latest" : request.fetchSpec;
	const version = utils.findMaxSatisfyingVersion(
		spec,
		data["dist-tags"] || {},
		Object.keys(versions),
		{ versions, implicitTag: !request.rawSpec || request.rawSpec === "*" }
	);
	check(semver.valid(version) && versions[version], "No matching version in this registry.");
	return [
		{
			name: request.name,
			version,
			registry: address.origin,
			source: offline ? "cache" : "network",
		},
	];
}

async function query(command, args, services, warnings) {
	const plan = ["install", "update", "deps"].includes(command);
	const typeArgs = ["only", "include", "omit", "exclude"];
	if (plan) {
		args = [...args];
		for (let i = 0; i < args.length; i++) {
			if (args[i] !== "--cache-mode" && !typeArgs.some(key => args[i] === "--" + key))
				continue;
			check(args[i + 1] && !args[i + 1].startsWith("-"));
			args[i] += "=" + args.splice(i + 1, 1)[0];
		}
	}
	const flags = args.filter(arg => arg.startsWith("-"));
	const positional = args.filter(arg => !arg.startsWith("-"));
	const [arg, key] = positional;
	const preview = flags.includes("--dry-run");
	const offline = flags.includes("--offline");
	const remote = command === "ping" || command === "view";
	const read = name =>
		flags
			.filter(flag => flag.startsWith("--" + name + "="))
			.map(flag => flag.slice(name.length + 3));
	check(
		flags.every(
			flag =>
				flag === "--json" ||
				((plan || remote) && flag === "--offline") ||
				(plan && flag.startsWith("--cache-mode=")) ||
				((remote || plan) && flag.startsWith("--registry=")) ||
				(command === "install" && flag.startsWith("--from-package-lock=")) ||
				((plan || command === "cache" || command === "migrate") && flag === "--dry-run") ||
				(plan &&
					((!flag.endsWith("=") && planOptions.includes(flag)) ||
						typeArgs.some(
							key => flag.startsWith("--" + key + "=") && flag.split("=")[1]
						) ||
						(services.utils.readWorkspaces &&
							["--ws", "--workspaces"].includes(flag)) ||
						flag.startsWith("--workspace="))) ||
				(command === "update" && flag.startsWith("--package="))
		)
	);
	if (plan) cacheMode(read("cache-mode").pop(), services.config);
	const info =
		services.utils.resolveProjectRoot && !remote && command !== "cache"
			? await services.utils.resolveProjectRoot()
			: { root: process.cwd() };
	const root = fs.realpathSync(info.root);
	const pkgFile = path.join(root, "package.json");
	const pkg = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile)) : {};
	const pnpm = services.foreign.pnpm(root, {
		warn: () => warnings.push("Could not read pnpm configuration."),
	});
	const cfg = settings(services, pkg, pnpm, read("registry")[0]);
	if (remote) {
		check(positional.length === (command === "ping" ? 0 : 1));
		return registryQuery(command, arg, cfg, services, offline);
	}
	if (command === "config") {
		if (arg === "list" || key === "cache-mode")
			cfg.rows.push(cacheMode(undefined, services.config));
		if (arg === "list" && positional.length === 1) return cfg.rows;
		const item = cfg.rows.find(row => row.key === key);
		check(
			arg === "get" && positional.length === 2 && item,
			"Only registry, cache, cache-mode and lockfile are available."
		);
		return [item];
	}
	if (command === "cache") {
		check(
			positional.length === 1 &&
				(["status", "verify"].includes(arg) || (arg === "clean" && preview)),
			"No deletion supported. Use cache clean --dry-run."
		);
		if (arg === "clean")
			warnings.push(
				"Preview only: all existing layers are retained; 0 bytes selected for deletion."
			);
		if (arg === "verify")
			warnings.push(
				"Checks archive digest keys and v1 trees against those archives, not source authenticity."
			);
		return require("../registry/inventory").scan(cfg.cache, arg === "verify");
	}
	check(positional.length === (command === "why" ? 1 : 0));
	if (command === "doctor") {
		const foreign = await services.lock.foreignLockfiles(root);
		const locked = await services.lock.exists(root);
		if (locked && foreign.length)
			warnings.push("Multiple lock files; check which installer created them.");
		const layouts = [".np", ".npd"].filter(dir =>
			fs.existsSync(path.join(root, "node_modules", dir))
		);
		if (layouts.length > 1) warnings.push("Mixed layouts. Use a separate clean project copy.");
		if (locked) await services.lock.read(root);
		const health = graph.health(root, cfg.cache, warnings);
		return [
			{
				node: process.version,
				project: fs.existsSync(pkgFile),
				locked,
				foreign,
				layouts,
				...health,
			},
		];
	}
	check(fs.existsSync(pkgFile), "Run inside a project with package.json.");
	if (command === "migrate") {
		check(preview, "Only migrate --dry-run is supported.");
		return graph.migration(root, pnpm);
	}
	const targets = read("package");
	if (read("workspace").length)
		check(
			services.utils.readWorkspaces,
			"Use np-x install --workspace=<name> in a clean layout."
		);
	if (plan)
		project.selection(
			command === "deps" ? "install" : command,
			args,
			!!services.utils.readWorkspaces
		);
	if (command === "update")
		check(preview && targets.length, "Preview requires update --package=<name> --dry-run.");
	const selectors = read("workspace");
	const allMembers = flags.includes("--ws") || flags.includes("--workspaces");
	check(!allMembers || !selectors.length);
	let members;
	let roots = [root];
	if (selectors.length || info.workspaceName || services.utils.readWorkspaces) {
		check(
			services.utils.readWorkspaces,
			"Use np-x install --workspace=<name> in a clean layout."
		);
		const { workspacesMap } = await services.utils.readWorkspaces(root);
		members = workspacesMap;
		if (allMembers) {
			check(members.size);
			roots = [...members.values()].map(member => member.root);
		} else if (selectors.length || info.workspaceName) {
			const names = project.members(
				root,
				workspacesMap,
				selectors.length ? selectors : [info.workspaceName]
			);
			roots = names.map(name => workspacesMap.get(name).root);
		} else if (!targets.length)
			roots.push(...[...workspacesMap.values()].map(info => info.root));
	}
	const frozen = flags.includes("--frozen-lockfile");
	check(!(offline && flags.includes("--no-cache")), "--offline requires the disk cache.");
	const argv = require("minimist")(flags, { string: typeArgs });
	const selection = project.dependencyPlan(argv, services.types);
	const fields = plan ? project.orderedFields(selection.rootFields) : project.fields;
	const lockEnabled =
		!plan || (argv.lockfile ?? (frozen || (services.defaults.lockfile ?? cfg.lockfile)));
	const imports = read("from-package-lock");
	check(
		!imports.length || (imports.length === 1 && imports[0] && !frozen),
		"Use one --from-package-lock=<file> without --frozen-lockfile."
	);
	if (plan) {
		check(!frozen || lockEnabled, "--frozen-lockfile requires an enabled lockfile.");
		const declaring = [pkg, ...Array.from(members?.values() || [], member => member.package)];
		for (const type of [...selection.only, ...selection.include, ...selection.omit]) {
			check(
				services.types.TYPE_FIELDS[type] ||
					declaring.some(p => p[services.types.fieldOf(type)]),
				"Unknown dependency type in this project."
			);
		}
		warnings.push(
			"Local evidence only: downloads, cache reuse, lock changes, script approval and final layout may require resolution or installation; unknown does not mean no change."
		);
	}
	const policy =
		plan &&
		services.scripts.load({
			root,
			pnpm,
			argv: services.defaults,
			logger: { warn: () => warnings.push("Check the project's script approval rules.") },
		});
	const rows = await graph.inspect({
		root,
		roots,
		settings: pnpm,
		lock: services.lock,
		fields,
		targets,
		frozen,
		lockEnabled,
		importFile: imports[0],
		importer: services.importer,
		members,
		resolution: services.resolution,
		selection: plan && selection,
		flat: !services.utils.readWorkspaces,
		ignoreScripts: flags.includes("--ignore-scripts"),
		approval(name, version) {
			if (policy.allowAll) return "allowed";
			const decision = services.scripts.check(policy.policy, { name, version });
			if (decision === false) return "denied";
			if (decision || policy.allowUnreviewed) return "allowed";
			return policy.strict ? "blocked" : "pending";
		},
		cache: cfg.cache,
		offline,
		refreshCache: flags.includes("--refresh-cache"),
		noCache: flags.includes("--no-cache"),
		warnings,
	});
	if (command !== "why") return rows;
	check(graph.validName(arg));
	const chain = graph.why(rows, arg);
	check(chain.length, "Dependency not found in local evidence.");
	return chain;
}

exports.run = async (command, args, bin, load) => {
	const help = bin + " " + usage[command] + " [--json]";
	if (args.includes("-h") || args.includes("--help")) return console.log("Usage: " + help);
	const report = {
		schemaVersion: 1,
		command,
		status: "ok",
		summary: {},
		items: [],
		warnings: [],
		errors: [],
	};
	try {
		report.items = await query(command, args, load(), report.warnings);
		report.summary.count = report.items.length;
		if (report.items.some(row => row.mismatch))
			check(
				false,
				"Cache digest mismatch. Check the affected layer and re-fetch affected packages."
			);
	} catch (err) {
		report.status = "error";
		report.errors.push(
			err.safe === true
				? err.message
				: "Cannot complete query. Check the project, lockfile and selected source."
		);
		process.exitCode = 1;
	}
	if (args.includes("--json")) return console.log(JSON.stringify(report));
	for (const message of report.warnings) console.error(message);
	for (const message of report.errors) console.error(message + "\nUsage: " + help);
	if (report.items.length) console.table(report.items);
	else if (!report.errors.length) console.log("No entries.");
};
