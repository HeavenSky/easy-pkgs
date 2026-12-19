// 使用隔离项目和本地 registry 测量增量安装与跨安装器缓存; 输出 JSON.
//
// Usage:
//   node scripts/bench/bench-np-matrix.mjs
//   node scripts/bench/bench-np-matrix.mjs -h
//
// Examples:
//   node scripts/bench/bench-np-matrix.mjs > matrix.json
//
// 前提:
//   两个安装器均已构建并安装依赖. 临时文件写入系统临时目录并在退出时删除.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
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
const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "../..");
const helper = createRequire(import.meta.url)(
	path.join(root, "packages/easy-np/test/support/helper")
);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "np-matrix-")));
const requests = [];
const registry = helper.createRegistry("one", requests);
const other = helper.createRegistry("two", requests);
let interruptTarball = false;
registry.server.prependListener("request", req => {
	if (interruptTarball && req.url.includes("/-/")) req.socket.destroy();
});
const hash = value => createHash("sha256").update(value).digest("hex");
const rows = [];
const manifests = {
	stable: { name: "matrix-stable", version: "1.0.0" },
	leaf: { name: "matrix-leaf", version: "1.0.0" },
	parent: {
		name: "matrix-parent",
		version: "1.0.0",
		dependencies: { "matrix-stable": "^1", "matrix-leaf": "^1" },
	},
};
const mkdir = prefix => fs.mkdtempSync(path.join(tmp, prefix));
const manifest = (cwd, deps) =>
	fs.writeFileSync(
		path.join(cwd, "package.json"),
		JSON.stringify({ name: "matrix-app", version: "1.0.0", dependencies: deps })
	);
const deps = { "matrix-stable": "^1" };
const depsAdded = { ...deps, "matrix-leaf": "^1" };
const lock = cwd => JSON.parse(fs.readFileSync(path.join(cwd, "np-lock.json"), "utf8"));
const stableEntry = value => {
	const found = [];
	function walk(v) {
		if (!v || typeof v !== "object") return;
		for (const [key, item] of Object.entries(v)) {
			if (key.startsWith("matrix-stable@")) found.push([key, item]);
			else walk(item);
		}
	}
	walk(value);
	assert.ok(found.length, "锁中缺少无关包");
	return JSON.stringify(found);
};
async function install(pkg, mode, cwd, home, source, phase, round) {
	requests.length = 0;
	const start = performance.now();
	const { stderr } = await run(
		process.execPath,
		[
			"--require",
			path.join(import.meta.dirname, "bench-np-stages.cjs"),
			path.join(root, "packages", pkg, "bin/x.js"),
			"install",
			"--ignore-scripts",
			"--cache-mode=" + mode,
			"--registry=" + source.prefix,
		],
		{
			cwd,
			timeout: 30000,
			env: {
				PATH: process.env.PATH,
				SystemRoot: process.env.SystemRoot,
				ComSpec: process.env.ComSpec,
				HOME: home,
				USERPROFILE: home,
				np_cache: path.join(home, "cache"),
				npm_config_cache: path.join(home, "cache"),
				TMPDIR: tmp,
				TMP: tmp,
				TEMP: tmp,
				NP_EQUIVALENCE: "",
				NP_BENCH_PUBLIC: registry.prefix,
				NP_BENCH_FAILURE: interruptTarball ? "1" : "",
				NP_BENCH_ALLOWED: JSON.stringify([
					new URL(registry.prefix).origin,
					new URL(other.prefix).origin,
				]),
			},
			maxBuffer: 4 * 1024 * 1024,
		}
	);
	const ms = performance.now() - start;
	const req = [...requests];
	const profile = JSON.parse(stderr.match(/^NP_BENCH (.+)$/m)[1]);
	if (round) rows.push({ pkg, mode, phase, round, ms, requests: req, profile });
	return Object.assign(req, { profile });
}
function check(cwd, expected) {
	const require = createRequire(path.join(cwd, "app.js"));
	assert.equal(require("matrix-stable"), expected);
	return hash(JSON.stringify(lock(cwd)) + expected);
}
async function parseOnly(pkg, mode, round) {
	const cwd = mkdir("parse-");
	const load = createRequire(import.meta.url);
	const lib = path.join(root, "packages", pkg, "lib");
	const options = load(path.join(lib, "format_install_options"))({
		root: cwd,
		registry: registry.prefix,
		cacheDir: path.join(cwd, "cache"),
		cacheMode: mode,
		timeout: 10000,
	});
	const resolve = load(path.join(lib, "download/npm")).resolve;
	const npa = load(path.join(lib, "_core/spec/npa"));
	const queue = [["matrix-parent", "^1"]];
	const seen = new Set();
	const nodes = [];
	requests.length = 0;
	const start = performance.now();
	for (const [name, spec] of queue) {
		const key = name + "@" + spec;
		if (seen.has(key)) continue;
		seen.add(key);
		const selected = await resolve(npa(key), options);
		nodes.push([selected.name, selected.version, selected.dist.tarball]);
		for (const edge of Object.entries(selected.dependencies || {})) queue.push(edge);
	}
	const ms = performance.now() - start;
	assert.equal(nodes.length, 3);
	assert.ok(requests.length >= 3);
	assert.ok(!requests.some(item => item.includes(":tgz:")));
	assert.ok(!fs.existsSync(path.join(cwd, "node_modules")));
	if (round)
		rows.push({
			pkg,
			mode,
			phase: "P1-resolve",
			round,
			ms,
			nodes: nodes.length,
			metadataBytes: options.totalJSONSize,
			requests: [...requests],
			fingerprint: hash(JSON.stringify(nodes)),
		});
}
async function recovery(pkg, mode, round) {
	const cwd = mkdir("recovery-");
	const home = mkdir("recovery-home-");
	manifest(cwd, deps);
	interruptTarball = true;
	try {
		await assert.rejects(install(pkg, mode, cwd, home, registry, "P7-failure", 0));
	} finally {
		interruptTarball = false;
	}
	const failures = [...requests];
	assert.ok(
		failures.some(item => item.includes(":tgz:")),
		"故障未触及下载"
	);
	const resumed = await install(pkg, mode, cwd, home, registry, "P7-recovery", round);
	assert.ok(
		resumed.some(item => item.includes(":tgz:")),
		"恢复未重新下载"
	);
	if (round) {
		rows.at(-1).fingerprint = check(cwd, "one");
		rows.at(-1).failedRequests = failures;
	} else check(cwd, "one");
}
async function sample(pkg, mode, round) {
	await parseOnly(pkg, mode, round);
	await recovery(pkg, mode, round);
	const cwd = mkdir("project-");
	const home = mkdir("home-");
	manifest(cwd, deps);
	await install(pkg, mode, cwd, home, registry, "baseline", 0);
	const original = stableEntry(lock(cwd));
	check(cwd, "one");
	manifest(cwd, depsAdded);
	const add = await install(pkg, mode, cwd, home, registry, "P6-add", round);
	assert.equal(stableEntry(lock(cwd)), original, "新增叶子改写无关锁项");
	assert.ok(!add.some(x => x.includes(":tgz:/matrix-stable/")), "新增叶子重复下载无关包");
	assert.equal(createRequire(path.join(cwd, "app.js"))("matrix-leaf"), "leaf");
	if (round) rows.at(-1).fingerprint = check(cwd, "one");
	manifest(cwd, deps);
	const remove = await install(pkg, mode, cwd, home, registry, "P6-remove", round);
	assert.equal(stableEntry(lock(cwd)), original, "移除叶子改写无关锁项");
	assert.ok(
		!Object.keys(lock(cwd).packages).some(key => key.startsWith("matrix-leaf@")),
		"删除叶子仍在锁中"
	);
	assert.ok(!remove.some(x => x.includes(":tgz:/matrix-stable/")), "移除叶子重复下载无关包");
	if (round) rows.at(-1).fingerprint = check(cwd, "one");
	const reader = mkdir("reader-");
	for (const name of ["package.json", "np-lock.json"])
		fs.copyFileSync(path.join(cwd, name), path.join(reader, name));
	const crossPkg = pkg === "easy-np" ? "easy-npd" : "easy-np";
	const cross = await install(
		crossPkg,
		mode,
		reader,
		home,
		registry,
		"P8-cross-from-" + pkg,
		round
	);
	assert.ok(!cross.some(x => x.includes(":tgz:")), "跨工具未命中缓存");
	assert.equal(
		cross.profile.stages.unpack?.count || 0,
		mode === "expanded" ? 0 : 1,
		"缓存模式的解压次数不符"
	);
	assert.equal(check(reader, "one"), check(cwd, "one"));
	if (round) rows.at(-1).fingerprint = check(reader, "one");
	const different = mkdir("source-");
	manifest(different, deps);
	const sourceRequests = await install(
		crossPkg,
		mode,
		different,
		home,
		other,
		"P8-other-source",
		round
	);
	assert.equal(check(different, "two"), hash(JSON.stringify(lock(different)) + "two"));
	assert.ok(
		sourceRequests.some(x => x.includes("two:tgz:")),
		"异源错误复用缓存: " + JSON.stringify(sourceRequests)
	);
	if (round) rows.at(-1).fingerprint = check(different, "two");
}
try {
	for (const [name, pkg] of Object.entries(manifests)) {
		const one = await helper.packTarball(tmp, pkg, {
			"index.js": `module.exports = ${JSON.stringify(name === "stable" ? "one" : "leaf")};\n`,
		});
		const two =
			name === "stable"
				? await helper.packTarball(tmp, pkg, { "index.js": 'module.exports = "two";\n' })
				: one;
		registry.packages[pkg.name] = { "1.0.0": { ...one, manifest: pkg } };
		other.packages[pkg.name] = { "1.0.0": { ...two, manifest: pkg } };
	}
	for (const r of [registry, other]) {
		r.server.listen(0, "127.0.0.1");
		await once(r.server, "listening");
		r.prefix = "http://127.0.0.1:" + r.server.address().port + "/";
	}
	for (let round = 0; round <= 7; round++) {
		const variants = [
			["easy-np", "archive"],
			["easy-np", "expanded"],
			["easy-npd", "archive"],
			["easy-npd", "expanded"],
		];
		for (const [pkg, mode] of round % 2 ? variants.reverse() : variants)
			await sample(pkg, mode, round);
	}
	const groups = Object.groupBy(rows, row => [row.pkg, row.mode, row.phase].join("/"));
	const summary = Object.entries(groups).map(([key, group]) => {
		const times = group.map(row => row.ms).sort((a, b) => a - b);
		return { key, count: times.length, medianMs: times[3], minMs: times[0], maxMs: times[6] };
	});
	console.log(
		JSON.stringify(
			{
				node: process.version,
				platform: os.platform(),
				cpu: os.cpus()[0].model,
				summary,
				rows,
			},
			null,
			2
		)
	);
} finally {
	registry.server.close();
	other.server.close();
	fs.rmSync(tmp, { recursive: true, force: true });
}
