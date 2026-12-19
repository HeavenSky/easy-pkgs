// 对照同输入下增量与旁路增量安装, 使用隔离项目和本地 registry.
//
// Usage:
//   node scripts/check/check-np-equivalence.mjs
//   node scripts/check/check-np-equivalence.mjs -h
//
// Examples:
//   node scripts/check/check-np-equivalence.mjs
//
// 前提:
//   两个安装器均已构建并安装依赖. 临时文件在退出时删除.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
if (process.argv.length > 2) {
	if (process.argv.length === 3 && ["-h", "--help"].includes(process.argv[2])) {
		console.log(
			fs
				.readFileSync(process.argv[1], "utf8")
				.split("\nimport ")[0]
				.replace(/^\/\/ ?/gm, "")
		);
		process.exit(0);
	}
	throw new Error("不接受参数");
}
const root = path.resolve(import.meta.dirname, "../..");
const helper = createRequire(import.meta.url)(
	path.join(root, "packages/easy-np/test/support/helper")
);
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "np-equivalence-")));
const requests = [];
const registry = helper.createRegistry("fixture", requests);
const run = promisify(execFile);
const write = (dir, data) => {
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(data));
};
const project = (extra = {}) => ({
	name: "eq-app",
	version: "1.0.0",
	dependencies: { "eq-base": "^1" },
	...extra,
});
const scenarios = {
	leaf: [project(), project({ dependencies: { "eq-base": "^1", "eq-leaf": "^1" } }), []],
	peer: [
		project(),
		project({ dependencies: { "eq-base": "^1", "eq-peer": "^1", "eq-leaf": "^1" } }),
		[],
	],
	override: [
		project({ dependencies: { "eq-base": "^1", "eq-parent": "^1" } }),
		project({
			dependencies: { "eq-base": "^1", "eq-parent": "^1" },
			overrides: { "eq-parent": { "eq-leaf": "2.0.0" } },
		}),
		[],
	],
	approval: [
		project({ dependencies: { "eq-base": "^1", "eq-script": "^1" } }),
		project({ dependencies: { "eq-base": "^1", "eq-script": "^1" } }),
		["--allow-scripts=eq-script"],
	],
	workspace: [
		project({ workspaces: ["packages/*"] }),
		project({
			workspaces: ["packages/*"],
			dependencies: { "eq-base": "^1", "eq-member": "workspace:*" },
		}),
		["--workspaces"],
	],
};
async function install(pkg, cwd, home, extra, control) {
	const args = [
		"--require",
		path.join(import.meta.dirname, "../bench/bench-np-stages.cjs"),
		path.join(root, "packages", pkg, "bin/x.js"),
		"install",
		"--registry=" + registry.prefix,
		...extra,
	];
	const env = {
		PATH: process.env.PATH,
		SystemRoot: process.env.SystemRoot,
		ComSpec: process.env.ComSpec,
		HOME: home,
		USERPROFILE: home,
		np_cache: path.join(home, "cache"),
		npm_config_cache: path.join(home, "cache"),
		TMPDIR: temp,
		TMP: temp,
		TEMP: temp,
		NP_BENCH_ALLOWED: JSON.stringify([new URL(registry.prefix).origin]),
		NP_EQUIVALENCE: control,
	};
	const { stderr } = await run(process.execPath, args, {
		cwd,
		env,
		timeout: 30000,
		maxBuffer: 4 * 1024 * 1024,
	});
	const match = stderr.match(/^NP_EQUIVALENCE (.+)$/m);
	assert.ok(match, "增量插桩未运行");
	return JSON.parse(match[1]);
}
function fingerprint(cwd, names) {
	const graph = [];
	const queue = names.map(name => ({ name, from: path.join(cwd, "app.js") }));
	const seen = new Set();
	for (const { name, from } of queue) {
		let file;
		try {
			file = createRequire(from).resolve(name + "/package.json");
		} catch (err) {
			if (err.code === "MODULE_NOT_FOUND") continue;
			throw err;
		}
		const real = fs.realpathSync(file);
		assert.ok(real.startsWith(cwd + path.sep));
		const pkg = JSON.parse(fs.readFileSync(real));
		const location = path.relative(cwd, path.dirname(real));
		graph.push({
			from: path.relative(cwd, path.dirname(from)),
			name,
			version: pkg.version,
			dependencies: pkg.dependencies || {},
			peers: pkg.peerDependencies || {},
			path: location,
			built: fs.existsSync(path.join(path.dirname(real), "built")),
		});
		if (!seen.has(real)) {
			seen.add(real);
			for (const child of Object.keys({
				...pkg.dependencies,
				...pkg.peerDependencies,
			}).sort())
				queue.push({ name: child, from: real });
		}
	}
	return { lock: JSON.parse(fs.readFileSync(path.join(cwd, "np-lock.json"))), graph };
}

try {
	const fixtures = [
		{ name: "eq-base", version: "1.0.0" },
		{ name: "eq-leaf", version: "1.0.0" },
		{ name: "eq-leaf", version: "2.0.0" },
		{ name: "eq-parent", version: "1.0.0", dependencies: { "eq-leaf": "^1" } },
		{ name: "eq-peer", version: "1.0.0", peerDependencies: { "eq-leaf": "^1" } },
		{
			name: "eq-script",
			version: "1.0.0",
			scripts: { install: `node -e "require('fs').writeFileSync('built','ok')"` },
		},
	];
	for (const pkg of fixtures) {
		const tar = await helper.packTarball(temp, pkg, { "index.js": "module.exports=1;\n" });
		(registry.packages[pkg.name] ??= {})[pkg.version] = { ...tar, manifest: pkg };
	}
	registry.server.listen(0, "127.0.0.1");
	await once(registry.server, "listening");
	registry.prefix = "http://127.0.0.1:" + registry.server.address().port + "/";
	const results = [];
	for (const pkg of ["easy-np", "easy-npd"])
		for (const mode of ["archive", "expanded"])
			for (const [name, [before, after, flags]] of Object.entries(scenarios)) {
				if (name === "workspace" && pkg === "easy-npd") continue;
				const dirs = ["incremental", "full"].map(label => {
					const cwd = fs.mkdtempSync(path.join(temp, label + "-"));
					const home = fs.mkdtempSync(path.join(temp, "home-"));
					write(cwd, before);
					if (name === "workspace")
						write(path.join(cwd, "packages/member"), {
							name: "eq-member",
							version: "1.0.0",
						});
					return { cwd, home };
				});
				for (const { cwd, home } of dirs)
					await install(
						pkg,
						cwd,
						home,
						["--cache-mode=" + mode, ...(name === "workspace" ? flags : [])],
						"incremental"
					);
				if (name === "approval")
					for (const { cwd } of dirs) {
						const baseline = fingerprint(cwd, ["eq-script"]);
						assert.equal(
							baseline.graph.find(row => row.name === "eq-script").built,
							false,
							"未批准脚本已运行"
						);
					}
				for (const { cwd } of dirs) write(cwd, after);
				const traced = [];
				for (let i = 0; i < dirs.length; i++)
					traced.push(
						await install(
							pkg,
							dirs[i].cwd,
							dirs[i].home,
							["--cache-mode=" + mode, ...flags],
							i ? "full" : "incremental"
						)
					);
				assert.equal(traced[0].full, false);
				assert.equal(traced[1].full, true);
				if (name === "leaf") assert.ok(traced[0].skip > 0, "普通分支未触发增量");
				const names = [
					"eq-base",
					"eq-leaf",
					"eq-parent",
					"eq-peer",
					"eq-script",
					"eq-member",
				];
				const a = fingerprint(dirs[0].cwd, names);
				const b = fingerprint(dirs[1].cwd, names);
				assert.deepEqual(a, b, `${pkg}/${mode}/${name} 结果不同`);
				if (name === "approval")
					assert.equal(a.graph.find(row => row.name === "eq-script").built, true);
				if (name === "workspace") assert.ok(a.graph.some(row => row.name === "eq-member"));
				if (name === "override")
					assert.ok(
						a.graph.some(row => row.name === "eq-leaf" && row.version === "2.0.0")
					);
				if (name === "peer")
					assert.ok(
						a.graph.some(row => row.name === "eq-peer") &&
							a.graph.some(
								row => row.name === "eq-leaf" && row.from.includes("eq-peer")
							)
					);
				results.push({ pkg, mode, scenario: name, skipped: traced[0].skip });
			}
	console.log(JSON.stringify({ results }, null, 2));
} finally {
	registry.server.close();
	fs.rmSync(temp, { recursive: true, force: true });
}
