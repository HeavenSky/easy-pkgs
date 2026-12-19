// 对照两份已构建的工作树, 在隔离目录测量本地安装, 输出 JSON, 不复用用户缓存.
//
// Usage:
//   node scripts/bench/bench-installers.mjs <基线根目录> [候选根目录]
//   node scripts/bench/bench-installers.mjs -h
//
// Examples:
//   node scripts/bench/bench-installers.mjs ../baseline .
//
// 前提:
//   两边均已安装两个包的依赖. 省略候选目录时只测基线.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const dirs = process.argv.slice(2);
if (!dirs.length || ["-h", "--help"].includes(dirs[0])) {
	console.log(
		fs
			.readFileSync(process.argv[1], "utf8")
			.split("\nimport ")[0]
			.replace(/^\/\/ ?/gm, "")
	);
	process.exit(0);
}
if (dirs.length > 2 || dirs.some(dir => dir.startsWith("-"))) {
	console.error("请指定基线根目录和可选的候选根目录");
	process.exit(1);
}

const run = promisify(execFile);
const hash = data => createHash("sha256").update(data).digest("hex");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "np-bench-"));
const roots = dirs.map(dir => path.resolve(dir, "packages"));
const helper = createRequire(import.meta.url)(path.join(roots[0], "easy-np/test/support/helper"));
const requests = [];
const registry = helper.createRegistry("loopback", requests);
const manifest = { name: "bench-leaf", version: "1.0.0", bin: { leaf: "index.js" } };
const source =
	'#!/usr/bin/env node\nmodule.exports = "leaf"; if (require.main === module) console.log("leaf");\n';
const results = [];
const scriptedRows = [];
const profiles = [];
const crossChecks = [];
const packages = ["easy-np", "easy-npd"];

// 只运行自建项目的根脚本. 在同一成员目录运行新旧版, 避免依赖基线没有的选择器.
async function scripted(pkg, root, round, workspace) {
	const project = fs.mkdtempSync(path.join(tmp, "scripted-"));
	const home = fs.mkdtempSync(path.join(tmp, "home-"));
	const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, TMPDIR: tmp };
	const save = (dir, data) => {
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(data));
	};
	const member = n => path.join(project, "packages", "member-" + n);
	const cwd = workspace ? member(0) : project;
	if (workspace) {
		save(project, { name: "root", private: true, workspaces: ["packages/*"] });
		for (let i = 1; i < 64; i++)
			save(member(i), {
				name: "member-" + i,
				version: "1.0.0",
				dependencies: { unselected: "1" },
			});
	}
	save(cwd, {
		name: "member-0",
		version: "1.0.0",
		dependencies: { "bench-leaf": "^1" },
		scripts: {
			postinstall: `node -e "require('fs').appendFileSync('done',require('bench-leaf'))"`,
		},
	});
	requests.length = 0;
	const start = performance.now();
	await run(
		process.execPath,
		[path.join(root, pkg, "bin/x.js"), "install", "--registry=" + registry.prefix],
		{ cwd, env, timeout: 30000 }
	);
	const ms = performance.now() - start;
	assert.equal(fs.readFileSync(path.join(cwd, "done"), "utf8"), "leaf");
	assert.ok(!requests.some(url => url.includes("unselected")));
	const phase = workspace ? "member-of-64" : "root-script";
	if (round)
		scriptedRows.push({
			pkg,
			variant: roots.indexOf(root),
			round,
			phase,
			ms,
			requests: [...requests],
		});
}

async function sample(pkg, root, round) {
	const cwd = fs.mkdtempSync(path.join(tmp, "project-"));
	const home = fs.mkdtempSync(path.join(tmp, "home-"));
	const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, TMPDIR: tmp };
	fs.writeFileSync(
		path.join(cwd, "package.json"),
		JSON.stringify({ name: "app", version: "1.0.0", dependencies: { "bench-leaf": "^1" } })
	);
	const lock = path.join(cwd, "np-lock.json");
	const modules = path.join(cwd, "node_modules");
	const bin = path.join(root, pkg, "bin/x.js");
	let fingerprint;
	for (const phase of ["P0", "P3", "P4", "P5"]) {
		if (phase === "P3" || phase === "P4") fs.rmSync(modules, { recursive: true });
		if (phase === "P3") {
			fs.rmSync(home, { recursive: true });
			fs.mkdirSync(home);
		}
		const previous = phase === "P5" && fs.statSync(lock).mtimeMs;
		requests.length = 0;
		const start = performance.now();
		const profile = round
			? []
			: ["--require", path.join(import.meta.dirname, "bench-np-stages.cjs")];
		const { stderr } = await run(
			process.execPath,
			[...profile, bin, "install", "--ignore-scripts", "--registry=" + registry.prefix],
			{ cwd, env, timeout: 15000 }
		);
		const ms = performance.now() - start;
		if (!round) {
			const stats = JSON.parse(stderr.match(/^NP_BENCH (.+)$/m)[1]);
			assert.ok(stats.stages.install);
			profiles.push({ pkg, variant: roots.indexOf(root), phase, ...stats });
		}
		const entry = path.join(modules, "bench-leaf/index.js");
		assert.equal(fs.readFileSync(entry, "utf8"), source);
		assert.equal(createRequire(path.join(cwd, "app.js"))("bench-leaf"), "leaf");
		const windows = process.platform === "win32";
		assert.equal(
			execFileSync(
				windows ? "cmd.exe" : path.join(modules, ".bin/leaf"),
				windows ? ["/d", "/c", "node_modules\\.bin\\leaf.cmd"] : [],
				{ cwd, env, timeout: 5000, encoding: "utf8" }
			).trim(),
			"leaf"
		);
		const content = fs.readFileSync(lock, "utf8");
		assert.ok(content.includes("bench-leaf"));
		const id = hash(source + content);
		fingerprint ??= id;
		assert.equal(id, fingerprint);
		if (previous) assert.equal(fs.statSync(lock).mtimeMs, previous);
		if (round)
			results.push({
				pkg,
				variant: roots.indexOf(root),
				round,
				phase,
				ms,
				requests: [...requests],
				fingerprint,
			});
	}
	if (round) return;
	for (const reader of roots) {
		for (const other of packages) {
			if (root === reader && other === pkg) continue;
			const copy = fs.mkdtempSync(path.join(tmp, "reader-"));
			for (const file of ["package.json", "np-lock.json"]) {
				fs.copyFileSync(path.join(cwd, file), path.join(copy, file));
			}
			requests.length = 0;
			const cli = path.join(reader, other, "bin/x.js");
			await run(
				process.execPath,
				[
					cli,
					"install",
					"--frozen-lockfile",
					"--offline",
					"--ignore-scripts",
					"--registry=" + registry.prefix,
				],
				{ cwd: copy, env, timeout: 15000 }
			);
			assert.deepEqual(requests, []);
			assert.equal(createRequire(path.join(copy, "app.js"))("bench-leaf"), "leaf");
			assert.equal(
				hash(source + fs.readFileSync(path.join(copy, "np-lock.json"))),
				fingerprint
			);
			crossChecks.push({
				writer: [pkg, roots.indexOf(root)],
				reader: [other, roots.indexOf(reader)],
			});
		}
	}
}

try {
	const tar = await helper.packTarball(tmp, manifest, { "index.js": source });
	registry.packages[manifest.name] = { "1.0.0": { ...tar, manifest } };
	registry.server.listen(0, "127.0.0.1");
	await once(registry.server, "listening");
	registry.prefix = "http://127.0.0.1:" + registry.server.address().port + "/";
	for (const pkg of packages) {
		for (let round = 0; round <= 7; round++) {
			for (const root of round % 2 ? roots : [...roots].reverse()) {
				await sample(pkg, root, round);
				await scripted(pkg, root, round, false);
				if (pkg === "easy-np") await scripted(pkg, root, round, true);
			}
		}
		assert.equal(
			new Set(results.filter(row => row.pkg === pkg).map(row => row.fingerprint)).size,
			1
		);
	}
	const summary = Object.entries(
		Object.groupBy([...results, ...scriptedRows], row =>
			[row.pkg, row.variant, row.phase].join("/")
		)
	).map(([key, rows]) => {
		const times = rows.map(row => row.ms).sort((a, b) => a - b);
		return { key, medianMs: times[3], minMs: times[0], maxMs: times[6] };
	});
	console.log(
		JSON.stringify(
			{
				node: process.version,
				platform: os.platform(),
				release: os.release(),
				cpu: os.cpus()[0].model,
				ram: os.totalmem(),
				integrity: tar.integrity,
				summary,
				crossChecks,
				profiles,
				results,
				scriptedRows,
			},
			null,
			2
		)
	);
} finally {
	registry.server.close();
	fs.rmSync(tmp, { recursive: true, force: true });
}
