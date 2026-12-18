// 用固定提交中 easy-np 自身的生产依赖测量真实项目暖重建, 下载预热不计时.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const baseline = path.join(root, ".bench-base");
const fixture = path.join(baseline, "packages/easy-np");
const lock = fs.readFileSync(path.join(fixture, "package-lock.json"));
const manifest = JSON.parse(fs.readFileSync(path.join(fixture, "package.json")));
const sha = data => createHash("sha256").update(data).digest("hex");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "np-real-")));
const rows = [];
const profiles = [];
fs.writeFileSync(path.join(tmp, ".npmrc"), "fund=false\n");

function fingerprint(cwd) {
	const seen = new Set();
	const edges = [];
	function visit(dir, pkg) {
		if (seen.has(dir)) return;
		seen.add(dir);
		for (const name of Object.keys(pkg.dependencies || {})) {
			if (pkg.optionalDependencies?.[name]) continue;
			let parent = dir;
			while (true) {
				const file = path.join(parent, "node_modules", name, "package.json");
				if (fs.existsSync(file)) {
					const target = path.dirname(fs.realpathSync(file));
					assert.ok(target.startsWith(cwd + path.sep));
					const child = JSON.parse(fs.readFileSync(file));
					edges.push([pkg.name, pkg.version, name, child.name, child.version]);
					visit(target, child);
					break;
				}
				assert.notEqual(parent, cwd, "缺少依赖: " + name);
				parent = path.dirname(parent);
			}
		}
	}
	visit(cwd, manifest);
	assert.ok(seen.size > 100);
	assert.deepEqual(fs.readFileSync(path.join(cwd, "package-lock.json")), lock);
	return { count: seen.size - 1, digest: sha(JSON.stringify(edges.sort())) };
}

function measure(installer) {
	const cases = [baseline, root].map(dir => ({
		cli: path.join(dir, "packages", installer, "bin/x.js"),
		home: fs.mkdtempSync(path.join(tmp, "home-")),
	}));
	let expected;
	for (let round = 0; round <= 8; round++) {
		for (const variant of round % 2 ? [0, 1] : [1, 0]) {
			const { cli, home } = cases[variant];
			const cwd = fs.mkdtempSync(path.join(tmp, "app-"));
			fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify(manifest));
			fs.writeFileSync(path.join(cwd, "package-lock.json"), lock);
			const execute = phase => {
				const trace = round === 8;
				const start = performance.now();
				const child = spawnSync(
					process.execPath,
					[
						...(trace
							? ["--require", path.join(import.meta.dirname, "bench-np-stages.cjs")]
							: []),
						cli,
						"install",
						"--ignore-scripts",
						"--only=prod",
						"--from-package-lock=package-lock.json",
						"--registry=https://registry.npmjs.org",
						...(round ? ["--offline"] : []),
					],
					{
						cwd,
						timeout: 120000,
						encoding: "utf8",
						stdio: ["ignore", "pipe", "pipe"],
						env: { HOME: home, USERPROFILE: home, TMPDIR: tmp, PATH: process.env.PATH },
					}
				);
				const elapsed = performance.now() - start;
				assert.equal(child.status, 0, child.error?.message || child.stderr.slice(-1200));
				if (trace)
					profiles.push({
						installer,
						variant,
						phase,
						...JSON.parse(child.stderr.match(/^NP_BENCH (.+)$/m)[1]),
					});
				return elapsed;
			};
			const ms = execute("P4");
			const identity = fingerprint(cwd);
			expected ??= identity;
			assert.deepEqual(identity, expected, "可达依赖图变化, 这组性能结果无效");
			if (round) {
				const rerunMs = execute("P5");
				assert.deepEqual(fingerprint(cwd), expected, "原地重跑后依赖图发生变化");
				if (round <= 7) rows.push({ installer, variant, round, ms, rerunMs, ...identity });
			}
			fs.rmSync(cwd, { recursive: true });
		}
	}
}

try {
	for (const installer of ["easy-np", "easy-npd"]) measure(installer);
	const summary = Object.entries(
		Object.groupBy(rows, row => row.installer + "/" + row.variant)
	).map(([key, values]) => {
		const times = values.map(row => row.ms).sort((a, b) => a - b);
		return {
			key,
			count: values[0].count,
			medianMs: times[3],
			rerunMedianMs: values.map(row => row.rerunMs).sort((a, b) => a - b)[3],
			minMs: times[0],
			maxMs: times[6],
		};
	});
	console.log(
		JSON.stringify({ node: process.version, lock: sha(lock), summary, profiles, rows }, null, 2)
	);
} finally {
	fs.rmSync(tmp, { recursive: true, force: true });
}
