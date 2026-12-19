// 隔离项目、HOME 与本地 registry, 从两个实际长入口核对选择范围和只读边界.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { test } from "node:test";

const helper = createRequire(import.meta.url)("../../packages/easy-np/test/support/helper");
const call = promisify(execFile);
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
function write(file, data) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(data));
}

for (const bin of ["np", "npd"]) {
	test(bin + " 取消运行中的请求和子进程, 不重试也不干扰并行任务", { timeout: 15000 }, async t => {
		const { createServer } = await import("node:http");
		const load = id =>
			createRequire(import.meta.url)("../../packages/easy-" + bin + "/lib/" + id);
		const get = load("get");
		const utils = load("utils");
		const schedule = load("_core/registry/schedule");
		const controller = new AbortController();
		let count = 0;
		const server = createServer(() => {
			count++;
			controller.abort();
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		t.after(() => server.close());
		const url = "http://127.0.0.1:" + server.address().port;
		const start = Date.now();
		const work = schedule.withSignal(controller.signal, () =>
			utils.spawnWithTimeout(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], {
				timeout: 8000,
				name: "pending",
			})
		);
		const response = get(url, { timeout: 7000, retry: 2 }, { signal: controller.signal });
		await Promise.all([work, response].map(job => assert.rejects(job, { code: "ABORT_ERR" })));
		assert.equal(count, 1);
		assert.ok(Date.now() - start < 5000);
		assert.equal(await schedule.withSignal(new AbortController().signal, () => 42), 42);
	});

	test(bin + " 局部升级只解锁指定包, 查询和预览不安装、不改锁或缓存", async t => {
		const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "np-queries-")));
		t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
		const home = path.join(dir, "home");
		const cwd = path.join(dir, "project");
		fs.mkdirSync(home);
		const requests = [];
		const registry = helper.createRegistry("test", requests);
		registry.server.listen(0, "127.0.0.1");
		await once(registry.server, "listening");
		t.after(() => registry.server.close());
		registry.prefix = "http://127.0.0.1:" + registry.server.address().port + "/";
		const cli = path.resolve(import.meta.dirname, "../../packages/easy-" + bin + "/bin/x.js");
		const env = {
			HOME: home,
			USERPROFILE: home,
			PATH: process.env.PATH,
			TMPDIR: dir,
			npm_registry: registry.prefix,
		};
		const run = (...args) =>
			call(process.execPath, [cli, ...args], { cwd, env, timeout: 15000 });
		const query = async (...args) => JSON.parse((await run(...args, "--json")).stdout);
		const project = createRequire(import.meta.url)(
			"../../packages/easy-" + bin + "/lib/_core/spec/project"
		);
		const globalPkg = { dependencies: { alpha: "catalog:" } };
		assert.equal(project.expand(globalPkg, { catalog: { alpha: "^2" } }, null), globalPkg);
		const manifest = path.join(cwd, "package.json");
		const lock = path.join(cwd, "np-lock.json");
		const app = {
			name: "app",
			version: "1.0.0",
			dependencies: { alpha: "catalog:", beta: "catalog:stable" },
		};
		write(manifest, app);
		assert.deepEqual((await query("config", "get", "cache-mode")).items[0], {
			key: "cache-mode",
			value: "archive",
			source: "default",
		});
		await assert.rejects(run("install", "--cache-mode=unknown"), /--cache-mode=archive/);
		await assert.rejects(
			run("install", "--dry-run", "--cache-mode=unknown"),
			/--cache-mode=archive/
		);
		assert.ok(!fs.existsSync(path.join(cwd, "node_modules")));
		fs.writeFileSync(
			path.join(cwd, "pnpm-workspace.yaml"),
			"catalog:\n  alpha: ^1\ncatalogs:\n  stable:\n    beta: ^1\n"
		);
		async function publish(name, version, dependencies = {}) {
			const pkg = { name, version, dependencies };
			const tar = await helper.packTarball(dir, pkg, {
				"index.js": "module.exports = " + JSON.stringify(version),
			});
			(registry.packages[name] ??= {})[version] = { ...tar, manifest: pkg };
		}
		await publish("leaf", "1.0.0");
		await publish("alpha", "1.0.0", { leaf: "1.0.0" });
		await publish("beta", "1.0.0");
		await run("install", "--ignore-scripts");
		const before = read(lock);
		assert.equal(before.packages["alpha@^1"].version, "1.0.0");
		await publish("alpha", "1.1.0", { leaf: "1.0.0" });
		await publish("alpha", "2.0.0");
		await publish("beta", "1.1.0");
		requests.length = 0;
		await run("update", "--package=alpha", "--ignore-scripts", "--refresh-cache");
		assert.deepEqual(read(manifest), app);
		const after = read(lock);
		assert.equal(after.packages["alpha@^1"].version, "1.1.0");
		assert.deepEqual(after.packages["beta@^1"], before.packages["beta@^1"]);
		assert.equal(read(path.join(cwd, "node_modules/alpha/package.json")).version, "1.1.0");
		assert.ok(!requests.some(req => req.includes("beta")));
		await assert.rejects(run("update", "--package=missing"));
		assert.deepEqual(read(lock), after);
		const view = await query("view", "alpha@^1");
		assert.equal(view.items[0].version, "1.1.0");
		write(manifest, {
			...app,
			devDependencies: { tool: "1" },
			optionalDependencies: { opt: "1" },
			overrides: { leaf: "^2" },
		});
		const filtered = await query("install", "--only=prod", "--dry-run");
		assert.deepEqual(
			filtered.items.map(item => item.name),
			["alpha", "beta", "leaf"]
		);
		assert.equal(filtered.items[2].reason, "override");
		assert.equal(filtered.items[2].conflict, true);
		assert.deepEqual(
			(await query("install", "--only", "dev", "--dry-run")).items.map(item => item.name),
			["tool"]
		);
		assert.equal((await query("deps", "--omit=dev,optional")).items.length, 3);
		assert.deepEqual(
			(await query("deps", "--only=prod")).items.map(item => item.name),
			["alpha", "beta", "leaf"]
		);
		await assert.rejects(run("list", "-v"));
		await assert.rejects(run("update", "--dry-run", "--json"));
		assert.equal((await query("deps", "--production", "--include=dev")).items.length, 5);
		await assert.rejects(query("install", "--only=unknown", "--dry-run"));
		write(manifest, app);
		requests.length = 0;
		const snapshot = () =>
			fs
				.readdirSync(dir, { recursive: true })
				.sort()
				.map(name => {
					const stat = fs.lstatSync(path.join(dir, name));
					return [name, stat.size, stat.mtimeMs];
				});
		const cache = path.join(home, ".np_tarball", "np-manifests");
		const utils = createRequire(import.meta.url)("../../packages/easy-" + bin + "/lib/utils");
		const cached = (name, registry, version) => {
			const url = utils.formatPackageUrl(registry, name);
			const hash = createHash("md5").update(url).digest("hex");
			write(path.join(cache, name, hash + ".json"), {
				manifests: {
					versions: { [version]: { name, version } },
					"dist-tags": { latest: version },
				},
			});
		};
		cached("mirror-test", "https://registry.npmjs.org", "1.0.0");
		cached("@scope/test", "https://registry.npmjs.org", "1.0.0");
		cached("@scope/test", "https://registry.npmmirror.com", "2.0.0");
		fs.writeFileSync(
			path.join(home, ".npmrc"),
			"@scope:registry=https://registry.npmmirror.com\n"
		);
		const files = snapshot();
		const preview = await query("install", "--dry-run");
		assert.equal(preview.items.length, 3);
		assert.equal(preview.items[0].download, "only-if-invalid");
		assert.equal(preview.items[0].finalPlacement, "root-link-candidate");
		assert.equal(preview.items[0].scriptApproval, "not-needed-current");
		assert.equal(preview.items[0].cacheReuse, "candidate-unverified");
		assert.equal(preview.items[0].lockChange, "unchanged-candidate");
		assert.equal((await query("deps", "--refresh-cache")).items[0].cacheReuse, "refresh");
		assert.equal(
			(await query("deps", "--refresh-cache", "--offline")).items[0].cacheReuse,
			"candidate-unverified"
		);
		assert.equal((await query("deps", "--ignore-scripts")).items[0].scriptApproval, "ignored");
		assert.equal(
			(
				await query(
					"view",
					"mirror-test",
					"--offline",
					"--registry=https://registry.npmmirror.com"
				)
			).items[0].version,
			"1.0.0"
		);
		assert.equal(
			(
				await query(
					"view",
					"@scope/test",
					"--offline",
					"--registry=https://registry.npmjs.org"
				)
			).items[0].version,
			"2.0.0"
		);
		await assert.rejects(
			query("view", "mirror-test", "--offline", "--registry=https://private.example")
		);
		assert.equal(
			(await query("update", "--package=alpha", "--dry-run")).items[0].action,
			"update"
		);
		assert.equal((await query("why", "leaf")).items.length, 2);
		assert.equal(
			(await query("config", "get", "registry")).items[0].value,
			new URL(registry.prefix).origin
		);
		assert.equal(
			(await query("cache", "verify")).items.find(row => row.layer === "np-tgz").verified,
			4
		);
		await query("cache", "clean", "--dry-run");
		await query("doctor");
		await query("migrate", "--dry-run");
		await assert.rejects(
			run("cache", "clean", "--json"),
			error => JSON.parse(error.stdout).status === "error"
		);
		await assert.rejects(
			run("config", "get", "_authToken", "--json"),
			error => !error.stdout.includes("_authToken")
		);
		await assert.rejects(run("ping", "--offline", "--json"));
		assert.deepEqual(requests, []);
		assert.deepEqual(snapshot(), files);
		const evidenceProject = path.join(dir, "evidence");
		write(path.join(evidenceProject, "package.json"), { dependencies: { ghost: "1.0.0" } });
		write(path.join(evidenceProject, "np-lock.json"), {
			lockfileVersion: 1,
			packages: {
				"ghost@1.0.0": {
					name: "ghost",
					version: "1.0.0",
					hasInstallScript: true,
					dist: { integrity: "sha512-" + Buffer.alloc(64).toString("base64") },
				},
			},
		});
		const evidenceQuery = async (...args) =>
			JSON.parse(
				(
					await call(process.execPath, [cli, "deps", ...args, "--json"], {
						cwd: evidenceProject,
						env,
						timeout: 15000,
					})
				).stdout
			).items[0];
		const beforeEvidence = snapshot();
		assert.equal((await evidenceQuery()).cacheReuse, "missing");
		assert.equal((await evidenceQuery()).download, "may-be-required");
		assert.equal((await evidenceQuery("--offline")).download, "offline");
		assert.equal((await evidenceQuery()).scriptApproval, "pending");
		assert.equal((await evidenceQuery("--no-cache")).cacheReuse, "disabled");
		assert.deepEqual(snapshot(), beforeEvidence);
		for (const allowed of [true, false]) {
			write(path.join(evidenceProject, "package.json"), {
				dependencies: { ghost: "1.0.0" },
				allowScripts: { "ghost@1.0.0": allowed },
			});
			assert.equal((await evidenceQuery()).scriptApproval, allowed ? "allowed" : "denied");
		}
		const archiveDir = path.join(home, ".np_tarball", "np-tgz", "ghost");
		fs.symlinkSync(evidenceProject, archiveDir, "dir");
		const beforeSymlink = snapshot();
		assert.equal((await evidenceQuery()).cacheReuse, "unknown");
		assert.deepEqual(snapshot(), beforeSymlink);
		const nested = path.join(dir, "nested");
		write(path.join(nested, "package.json"), { dependencies: { p: "1", q: "1" } });
		for (const [name, version] of [
			["p", "1.0.0"],
			["q", "2.0.0"],
		]) {
			const parent = path.join(nested, "node_modules", name);
			write(path.join(parent, "package.json"), {
				name,
				version,
				dependencies: { a: version },
			});
			write(path.join(parent, "node_modules/a/package.json"), {
				name: "a",
				version,
				dependencies: name === "p" ? { leaf: "1" } : {},
			});
		}
		const why = await call(process.execPath, [cli, "why", "leaf", "--json"], {
			cwd: nested,
			env,
			timeout: 5000,
		});
		assert.deepEqual(
			JSON.parse(why.stdout).items.map(item => item.name),
			["leaf", "a", "p"]
		);
		assert.ok(!why.stdout.includes(nested));

		const sharedLock = createRequire(import.meta.url)(
			"../../packages/easy-" + bin + "/lib/np_lock"
		);
		const lockSnapshot = {};
		const original = await sharedLock.read(cwd, lockSnapshot);
		fs.appendFileSync(lock, " ");
		delete original["alpha@^1"];
		await assert.rejects(
			sharedLock.write(cwd, original, lockSnapshot),
			/changed during install/
		);
		assert.ok(fs.readFileSync(lock, "utf8").endsWith(" "));
		const guard = path.join(cwd, ".np-lock-write");
		fs.mkdirSync(guard);
		assert.equal((await query("doctor")).items[0].writeGuard, true);
		await assert.rejects(sharedLock.write(cwd, original), /being written/);
		fs.rmdirSync(guard);
		const snapshotText = fs.readFileSync(lock, "utf8");
		const race = ["np", "npd"].map((name, index) =>
			call(
				process.execPath,
				[
					"-e",
					`
				const lock = require(process.argv[1]);
				lock.write(process.cwd(), JSON.parse(process.argv[3]), {
					text: process.argv[2],
				}).catch(err => {
					if (!/changed during install|being written/.test(err.message)) throw err;
					console.log("conflict");
				});
			`,
					path.resolve(
						import.meta.dirname,
						"../../packages/easy-" + name + "/lib/np_lock"
					),
					snapshotText,
					JSON.stringify(index ? {} : original),
				],
				{ cwd, env, timeout: 10000 }
			)
		);
		assert.equal(
			(await Promise.all(race)).filter(r => r.stdout.includes("conflict")).length,
			1
		);
		assert.ok(!fs.existsSync(guard));
		assert.ok(
			[0, Object.keys(original).length].includes(Object.keys(read(lock).packages).length)
		);
		write(lock, after);
		write(path.join(cwd, "package-lock.json"), {
			lockfileVersion: 3,
			packages: { "node_modules/leaf": { version: "2.0.0" } },
		});
		write(manifest, { ...app, dependencies: { leaf: "^1", missing: "*" } });
		const migration = await query("migrate", "--dry-run");
		assert.deepEqual(
			migration.items.filter(row => row.name).map(row => row.action),
			["range-conflict", "missing"]
		);
		write(manifest, { ...app, dependencies: { leaf: "^1" } });
		const imported = {
			version: "1.2.0",
			resolved: "https://example.org/leaf.tgz",
			integrity: "sha512-test",
		};
		write(path.join(cwd, "package-lock.json"), {
			lockfileVersion: 3,
			packages: { "": read(manifest), "node_modules/leaf": imported },
		});
		const npmPlan = await query(
			"install",
			"--dry-run",
			"--from-package-lock=package-lock.json"
		);
		assert.equal(npmPlan.items[0].locked, "1.2.0");
		await assert.rejects(query("install", "--dry-run", "--from-package-lock=missing.json"));
		write(manifest, { ...app, dependencies: { alpha: "catalog:missing" } });
		await assert.rejects(run("install", "--offline"));
		assert.deepEqual(read(lock), after);

		const ws = path.join(dir, "workspace");
		const damaged = path.join(dir, "damaged");
		write(path.join(damaged, "package.json"), { name: "damaged" });
		const state = createRequire(import.meta.url)(
			"../../packages/_official_np_core/store/state"
		);
		for (const [layout, key, patch] of [
			[".np", "first", { stage: "postinstall" }],
			[".np", "second", { done: true }],
			[".npd", "_third", { done: false }],
		]) {
			const store = path.join(damaged, "node_modules", layout);
			await state.create(() => ({ store, key })).update(store, patch);
		}
		fs.symlinkSync(
			path.join(dir, "gone"),
			path.join(damaged, "node_modules/broken"),
			"junction"
		);
		const health = JSON.parse(
			(
				await call(process.execPath, [cli, "doctor", "--json"], {
					cwd: damaged,
					env,
					timeout: 10000,
				})
			).stdout
		).items[0];
		assert.equal(health.incomplete, 2);
		assert.equal(health.brokenLinks, 1);
		write(path.join(ws, "package.json"), { name: "root", workspaces: ["packages/*"] });
		for (const name of ["web", "backend"]) {
			write(path.join(ws, "packages", name, "package.json"), {
				name,
				version: "1.0.0",
				scripts: { postinstall: `node -e "require('fs').writeFileSync('done','yes')"` },
			});
		}
		const member = name =>
			call(process.execPath, [cli, "install", "--offline", "--workspace=" + name], {
				cwd: ws,
				env,
				timeout: 15000,
			});
		if (bin === "np") {
			const candidates = await new Promise((resolve, reject) => {
				const child = execFile(
					process.execPath,
					[cli, "--_complete"],
					{ cwd: ws, env, timeout: 5000 },
					(err, out) => (err ? reject(err) : resolve(out))
				);
				child.stdin.end("1\0workspace\0we\0");
			});
			assert.equal(candidates, "web\n");
		}
		await assert.rejects(member("unknown"));
		const short = (...args) =>
			call(process.execPath, [path.join(path.dirname(cli), "i.js"), ...args], {
				cwd: ws,
				env,
				timeout: 10000,
			});
		await assert.rejects(
			short("alpha", "--offline", "--workspace=web"),
			bin === "npd" ? /np-x install/ : /--workspace requires/
		);
		await assert.rejects(short("--offline", "--workspace=unknown"));
		await assert.rejects(short("--offline", "--workspaces=web"), /np-x install/);
		await short("--dry-run", "--only=prod", "--json");
		assert.ok(!fs.existsSync(path.join(ws, "node_modules")));
		if (bin === "np") {
			await member("we*");
			assert.ok(!fs.existsSync(path.join(ws, "node_modules/backend")));
			assert.ok(fs.existsSync(path.join(ws, "packages/web/done")));
			assert.ok(!fs.existsSync(path.join(ws, "packages/backend/done")));
		} else {
			await assert.rejects(member("web"), /np-x install/);
			assert.ok(!fs.existsSync(path.join(ws, "node_modules")));
		}
	});
}

test("两个安装器在独立项目共用原始树, 增量命中不改锁, 损坏后从 tgz 恢复", async t => {
	const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "np-share-")));
	t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
	fs.writeFileSync(path.join(tmp, ".npmrc"), "fund=false\n");
	const home = path.join(tmp, "home");
	const cache = path.join(home, ".np_tarball");
	const store = path.join(cache, "np-store/v1");
	const raw = createRequire(import.meta.url)("../../packages/_official_np_core/store/raw");
	const tree = {};
	for (const name of ["alpha", "leaf", "beta"]) {
		const pkg = {
			name,
			version: "1.0.0",
			dependencies: name === "alpha" ? { leaf: "1.0.0" } : {},
		};
		const tar = await helper.packTarball(tmp, pkg, {
			"index.js": "module.exports = '" + name + "';",
		});
		const dist = {
			tarball: "https://registry.npmjs.org/" + name + "/-/" + name + "-1.0.0.tgz",
			integrity: tar.integrity,
		};
		tree[name + "@1.0.0"] = { ...pkg, dist };
		const folder = path.join(cache, "np-tgz", name);
		fs.mkdirSync(folder, { recursive: true });
		fs.writeFileSync(path.join(folder, "1.0.0-" + raw.cacheKey(dist) + ".tgz"), tar.content);
	}
	const env = { HOME: home, USERPROFILE: home, TMPDIR: tmp, PATH: process.env.PATH };
	const install = async (
		bin,
		cwd,
		expectHit = false,
		{ flags = ["--cache-mode=expanded"], short, mode } = {}
	) => {
		const cli = path.resolve(
			import.meta.dirname,
			"../../packages/easy-" + bin + "/bin",
			short ? "i.js" : "x.js"
		);
		const { stderr } = await call(
			process.execPath,
			[
				"--require",
				path.join(import.meta.dirname, "../bench/bench-np-stages.cjs"),
				cli,
				...(short ? [] : ["install"]),
				...flags,
				"--offline",
				"--frozen-lockfile",
				"--ignore-scripts",
			],
			{ cwd, env: { ...env, np_cache_mode: mode }, timeout: 20000 }
		);
		const profile = JSON.parse(stderr.match(/^NP_BENCH (.+)$/m)[1]);
		if (profile.stages.stateCommit) {
			assert.ok(profile.stages.stateOpen.count >= 1);
			assert.equal(profile.stages.stateBegin.count, profile.stages.stateCommit.count);
		}
		if (expectHit && fs.statfsSync(tmp).type === 0x9123683e) {
			assert.ok(profile.copies.clone > 0, "Btrfs should use a real reflink");
		}
		return profile.stages;
	};
	function project() {
		const cwd = fs.mkdtempSync(path.join(tmp, "project-"));
		write(path.join(cwd, "package.json"), {
			name: "project",
			version: "1.0.0",
			dependencies: { alpha: "1.0.0" },
		});
		write(path.join(cwd, "np-lock.json"), { lockfileVersion: 1, packages: tree });
		return cwd;
	}
	for (const bin of ["np", "npd"]) {
		const archive = await install(bin, project(), false, { flags: [] });
		assert.equal(archive.unpack.count, 2);
		assert.ok(!fs.existsSync(store));
		assert.ok(!fs.existsSync(path.join(cache, "np-content")));
	}
	const legacy = path.join(cache, "np-content", "keep");
	write(legacy, { existing: true });
	const missing = project();
	write(path.join(missing, "np-lock.json"), { lockfileVersion: 1, packages: {} });
	await assert.rejects(
		install("npd", missing, false, { flags: [] }),
		/not locked|np-lock\.json|frozen-lockfile/i
	);
	assert.deepEqual(fs.readdirSync(path.join(cache, "np-content")), ["keep"]);
	const a = project(),
		b = project();
	const first = await Promise.all([install("np", a), install("npd", b)]);
	assert.equal(
		first.reduce((n, r) => n + (r.unpack?.count || 0), 0),
		2
	);
	const source = path.join(a, "node_modules/alpha/index.js");
	fs.writeFileSync(source, "module.exports = 'changed'");
	assert.equal(createRequire(path.join(b, "app.js"))("alpha"), "alpha");
	const slots = fs.readdirSync(store);
	assert.equal(slots.length, 2);
	const cacheSnapshot = () =>
		fs
			.readdirSync(cache)
			.sort()
			.map(name => {
				const stat = fs.statSync(path.join(cache, name));
				return [name, stat.size, stat.mtimeMs];
			});
	const beforeStatus = cacheSnapshot();
	const status = await call(
		process.execPath,
		[
			path.resolve(import.meta.dirname, "../../packages/easy-np/bin/x.js"),
			"cache",
			"status",
			"--json",
		],
		{ cwd: a, env, timeout: 15000 }
	);
	const indexed = JSON.parse(status.stdout).items.find(row => row.layer === "np.db");
	assert.equal(indexed.indexedArchives, 2);
	assert.equal(indexed.indexedTrees, 2);
	assert.deepEqual(cacheSnapshot(), beforeStatus);
	const db = new (requireSqlite())(path.join(cache, "np.db"), { readOnly: true });
	try {
		const records = db.prepare("SELECT * FROM artifacts").all();
		assert.deepEqual(records.map(row => row.slot).sort(), [...slots].sort());
		assert.ok(
			records.every(
				row =>
					row.archive_bytes > 0 && row.tree_bytes > 0 && row.tree_used >= row.archive_used
			)
		);
	} finally {
		db.close();
	}
	const rc = path.join(home, ".nprc");
	fs.writeFileSync(rc, "cache-mode=expanded\n");
	for (const bin of ["np", "npd"]) {
		const fromFile = await install(bin, project(), true, { flags: [], short: true });
		assert.equal(fromFile.unpack, undefined);
		const fromEnv = await install(bin, project(), false, { flags: [], mode: "archive" });
		assert.equal(fromEnv.unpack.count, 2);
		const explicit = await install(bin, project(), false, {
			flags: ["--cache-mode=archive"],
			mode: "expanded",
			short: true,
		});
		assert.equal(explicit.unpack.count, 2);
		const fromArg = await install(bin, project(), true, { short: true, mode: "archive" });
		assert.equal(fromArg.unpack, undefined);
	}
	fs.unlinkSync(rc);
	assert.deepEqual(fs.readdirSync(path.join(cache, "np-content")), ["keep"]);
	assert.deepEqual(read(legacy), { existing: true });
	const slot = slots.find(id => read(path.join(store, id, "tree/package.json")).name === "alpha");
	const file = path.join(store, slot, "tree/index.js");
	assert.notEqual(fs.statSync(file).ino, fs.statSync(source).ino);
	assert.ok(!("_npRegistry" in read(path.join(store, slot, "tree/package.json"))));
	for (const bin of ["np", "npd"]) {
		const cwd = project();
		const preview = async () => {
			const { stdout } = await call(
				process.execPath,
				[
					path.resolve(import.meta.dirname, "../../packages/easy-" + bin + "/bin/x.js"),
					"install",
					"--offline",
					"--ignore-scripts",
					"--only=prod",
					"--frozen-lockfile",
					"--dry-run",
					"--json",
				],
				{ cwd, env, timeout: 10000 }
			);
			return JSON.parse(stdout).items;
		};
		const plan = await preview();
		assert.deepEqual(
			plan.map(edge => edge.name),
			["alpha", "leaf"]
		);
		assert.ok(plan.every(edge => edge.action === "materialize"));
		assert.ok(!fs.existsSync(path.join(cwd, "node_modules")));
		assert.equal((await install(bin, cwd, true)).unpack, undefined);
		assert.equal(createRequire(path.join(cwd, "app.js"))("alpha"), "alpha");
		const instance = path.join(cwd, "node_modules/alpha");
		assert.deepEqual(
			fs.readFileSync(path.join(instance, "package.json")),
			fs.readFileSync(path.join(store, slot, "tree/package.json"))
		);
		const state = createRequire(import.meta.url)(
			"../../packages/easy-" + bin + "/lib/install_state"
		);
		const origin = await state.origin(instance);
		assert.equal(origin.name, "alpha");
		assert.equal(origin.resolved, tree["alpha@1.0.0"].dist.tarball);
		const db = path.join(cwd, "node_modules/." + bin, "state.db");
		assert.ok(fs.statSync(db).size > 0);
		assert.match((await state.get(instance)).origin, /^[a-f0-9]{64}$/);
		const sql = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(db, {
			readOnly: true,
		});
		try {
			const edges = sql.prepare("SELECT * FROM edges ORDER BY name").all();
			assert.deepEqual(
				edges.map(edge => edge.name),
				["alpha", "leaf"]
			);
			assert.equal(edges[0].target, edges[1].parent);
			assert.equal(edges[1].version, "1.0.0");
			assert.equal(sql.prepare("SELECT count(*) AS n FROM branches").get().n, 1);
			assert.equal(
				sql.prepare("SELECT count(*) AS n FROM instances WHERE stage IS NULL").get().n,
				2
			);
		} finally {
			sql.close();
		}
		assert.deepEqual(
			(await preview()).map(edge => [edge.name, edge.installed]),
			plan.map(edge => [edge.name, edge.locked])
		);
		const reports = [
			"np-lock.json",
			"node_modules/.package_versions.json",
			"node_modules/." + bin + "/state.db",
		];
		const stamps = () => reports.map(file => fs.statSync(path.join(cwd, file)).mtimeMs);
		const before = stamps();
		assert.equal((await install(bin, cwd)).registry, undefined);
		assert.deepEqual(stamps(), before);
		write(path.join(cwd, "package.json"), {
			name: "project",
			version: "1.0.0",
			dependencies: { alpha: "1.0.0", beta: "1.0.0" },
		});
		assert.equal((await install(bin, cwd)).registry.count, 1);
		assert.equal(createRequire(path.join(cwd, "app.js"))("beta"), "beta");
		const manifest = path.join(cwd, "package.json");
		write(manifest, { ...read(manifest), overrides: { unrelated: "1" } });
		assert.equal((await install(bin, cwd)).registry, undefined);
		write(manifest, { ...read(manifest), overrides: { leaf: "1.0.0" } });
		assert.ok((await install(bin, cwd)).registry.count >= 1);
		write(manifest, { ...read(manifest), overrides: undefined });
		await install(bin, cwd);
		assert.equal((await install(bin, cwd)).registry, undefined);
		const link = path.join(cwd, "node_modules/alpha");
		fs.unlinkSync(link);
		assert.ok((await install(bin, cwd)).registry.count >= 1);
		assert.ok(fs.existsSync(link));
		const command = (...args) =>
			call(
				process.execPath,
				[
					path.resolve(import.meta.dirname, "../../packages/easy-" + bin + "/bin/x.js"),
					...args,
				],
				{ cwd, env, timeout: 15000 }
			);
		const leafEdges = () => {
			const reader = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(db, {
				readOnly: true,
			});
			try {
				return reader
					.prepare("SELECT parent,field FROM edges WHERE name='leaf'")
					.all()
					.map(edge => (edge.parent === "." ? edge.field : "transitive"))
					.sort();
			} finally {
				reader.close();
			}
		};
		await command(
			"install",
			"leaf@1.0.0",
			"--offline",
			"--ignore-scripts",
			"--write=dev",
			"--write-exact"
		);
		assert.deepEqual(leafEdges(), ["devDependencies", "transitive"]);
		const previous = fs.readFileSync(db);
		await command("prune", "--dry-run");
		assert.deepEqual(fs.readFileSync(db), previous);
		await command("uninstall", "leaf");
		assert.deepEqual(leafEdges(), ["transitive"]);
		assert.equal(
			createRequire(fs.realpathSync(path.join(instance, "index.js")))("leaf"),
			"leaf"
		);
	}
	const verify = bin =>
		call(
			process.execPath,
			[
				path.resolve(import.meta.dirname, "../../packages/easy-" + bin + "/bin/x.js"),
				"cache",
				"verify",
				"--json",
			],
			{ cwd: a, env, timeout: 15000 }
		);
	const report = stdout => JSON.parse(stdout).items.find(row => row.layer === "np-store");
	const good = report((await verify("np")).stdout);
	assert.equal(good.treesVerified, 3);
	assert.ok(good.lastUseMs);
	fs.writeFileSync(file, "bad data");
	for (const bin of ["np", "npd"]) {
		const fallback = await install(bin, project(), false, { flags: [] });
		assert.equal(fallback.unpack.count, 2);
		assert.equal(fs.readFileSync(file, "utf8"), "bad data");
	}
	await assert.rejects(verify("npd"), err => report(err.stdout).reasons.tree === 1);
	const marker = path.join(store, slot, "complete.json");
	const copy = createRequire(import.meta.url)("../../packages/_official_np_core/store/copy");
	write(marker, { ...read(marker), signature: copy.scan(path.dirname(file)).signature });
	await assert.rejects(verify("np"), err => report(err.stdout).reasons.content === 1);
	fs.writeFileSync(file, "bad data again");
	const c = project();
	assert.equal((await install("np", c)).unpack.count, 1);
	assert.equal(createRequire(path.join(c, "app.js"))("alpha"), "alpha");
	assert.ok(report((await verify("npd")).stdout).quarantinedBytes > 0);
});

test(
	"两包并发写入共享版本索引, 跨项目离线选版, 旧 JSON 变化或数据库损坏时回退",
	{ timeout: 45000 },
	async t => {
		const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "np-index-")));
		t.after(() => fs.rmSync(home, { recursive: true, force: true }));
		const registry = helper.createRegistry("index", []);
		registry.server.listen(0, "127.0.0.1");
		await once(registry.server, "listening");
		t.after(() => registry.server.close());
		registry.prefix = "http://127.0.0.1:" + registry.server.address().port + "/";
		const cache = path.join(home, "cache");
		const file = path.join(cache, "np.db");
		const libs = ["easy-np", "easy-npd"].map(name =>
			path.resolve(import.meta.dirname, "../../packages", name, "lib")
		);
		const names = ["index-a", "index-b"];
		const writers = [];
		for (const name of names) {
			registry.packages[name] = {};
			for (const version of ["1.0.0", "1.2.0", "1.3.0"]) {
				const pkg = { name, version };
				const tar = await helper.packTarball(home, pkg, {
					"index.js": "module.exports = 42",
				});
				registry.packages[name][version] = {
					...tar,
					manifest: {
						...pkg,
						description: "非 ASCII".repeat(6000) + "x".repeat(140000),
						deprecated: version === "1.3.0" ? "old" : undefined,
					},
				};
			}
		}
		async function install(i, name, offline) {
			const cwd = fs.mkdtempSync(path.join(home, "app-"));
			write(path.join(cwd, "package.json"), { name: "test", dependencies: { [name]: "^1" } });
			const result = await call(
				process.execPath,
				[
					"-e",
					`
			const lib = process.argv[1];
			const registry = process.argv[2];
			const mirror = require(lib+"/mirror");
			const index = require(lib+"/_core/registry/manifest_index");
			const flush = index.flush;
			index.flush = async options => {
				const pid = await flush(options);
				if (pid) console.log("index-writer:", pid);
				return pid;
			};
			// 仅在此测试进程把回环地址识别为允许建立索引的匿名公共源.
			mirror.sourceOf = url => url.startsWith(registry) ? "fixture" : null;
			require(lib)({root:process.cwd(),cacheDir:process.argv[3],registry,
				offline: process.argv[4]==="true", ignoreScripts:true, detail:true
			}).catch(error=>{console.error(error);process.exitCode=1});
		`,
					libs[i],
					registry.prefix,
					cache,
					String(offline),
				],
				{
					cwd,
					env: { HOME: home, USERPROFILE: home, TMPDIR: home, PATH: process.env.PATH },
					timeout: 12000,
				}
			);
			assert.equal(
				read(path.join(cwd, "node_modules", name, "package.json")).version,
				"1.2.0"
			);
			const pid = result.stdout.match(/index-writer: (\d+)/)?.[1];
			if (pid) writers.push(pid);
			return (result.stdout + result.stderr).includes("[cache] hit manifest index:");
		}
		const supported = !!process.versions.sqlite && !!process.getBuiltinModule;
		// 等两个独立进程都投递完再放行, 不能靠进程启动速度碰巧重叠.
		const inbox = path.join(cache, ".np-index-v1");
		fs.mkdirSync(inbox, { recursive: true, mode: 0o700 });
		const raw = createRequire(import.meta.url)(libs[0] + "/_core/store/raw");
		const release = await raw.claim(path.join(inbox, "start.lock"));
		const installs = names.map((name, i) => install(i, name, false));
		try {
			const deadline = Date.now() + 4000;
			while (supported && Date.now() < deadline) {
				const ready = fs
					.readdirSync(inbox)
					.filter(id => fs.existsSync(path.join(inbox, id, "ready")));
				if (ready.length === names.length) break;
				await new Promise(resolve => setTimeout(resolve, 20));
			}
		} finally {
			release();
		}
		await Promise.all(installs);
		assert.equal(writers.length, supported ? names.length : 0);
		assert.equal(new Set(writers).size, supported ? 1 : 0);
		assert.equal(fs.existsSync(file), supported);
		for (const [i, name] of names.entries())
			assert.equal(await install(1 - i, name, true), supported);
		const dir = path.join(cache, "np-manifests", names[0]);
		fs.appendFileSync(path.join(dir, fs.readdirSync(dir)[0]), " ");
		assert.equal(await install(0, names[0], true), false);
		if (supported) {
			const inventory = createRequire(import.meta.url)(libs[0] + "/_core/registry/inventory");
			const layer = (await inventory.scan(cache, false)).find(row => row.layer === "np.db");
			assert.ok(layer.bytes >= fs.statSync(file).size);
			const Database = process.getBuiltinModule("node:sqlite").DatabaseSync;
			const db = new Database(file, { readOnly: true });
			try {
				assert.equal(db.prepare("SELECT count(*) n FROM versions").get().n, 6);
				assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
			} finally {
				db.close();
			}
			fs.writeFileSync(file, "broken");
			assert.equal(await install(0, names[1], true), false);
			fs.rmSync(path.join(cache, "np-manifests", names[1]), { recursive: true });
			assert.equal(await install(1, names[1], false), false);
			assert.equal(fs.readFileSync(file, "utf8"), "broken");
		}
	}
);

function requireSqlite() {
	const sqlite = process.getBuiltinModule("node:sqlite");
	return sqlite.DatabaseSync || sqlite.Database;
}

test("公共清单 304 只续期相同快照, 测速登记不复制服务端配置", async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "np-conditional-")));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const load = name => createRequire(import.meta.url)("../../packages/easy-np/lib/" + name);
	const index = load("_core/registry/manifest_index");
	const utils = load("utils");
	const registry = "https://registry.npmjs.org";
	const url = utils.formatPackageUrl(registry, "fixture");
	const file = path.join(
		root,
		"np-manifests/fixture",
		createHash("md5").update(url).digest("hex") + ".json"
	);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const testMirror = load("_core/registry/mirror")(
		async () => ({ data: { ignored: "not-indexed" } }),
		() => {}
	);
	const probe = await testMirror.probe({ prefer: "npm", cacheDir: root, cacheMinutes: 5 });
	const options = {
		cacheDir: root,
		cache: {},
		registry,
		console,
		totalEtagHitCount: 0,
		totalCacheJSONCount: 0,
	};
	const get = async (target, request) => {
		assert.equal(target, url);
		assert.equal(request.headers["if-none-match"], '"abcd"');
		return { status: 304, headers: {} };
	};
	get.authenticated = () => false;
	const services = [options, url, get, testMirror];
	const client = load("_core/registry/client")({
		source: { scopeRegistryOf: () => null, mirrorFor: () => null },
		utils,
		get,
		mirrors: testMirror,
		debug: () => {},
	});
	const pkg = {
		name: "fixture",
		version: "1.0.0",
		description: "x".repeat(150000),
		peerDependencies: { b: "^2" },
	};
	const data = {
		expired: 1,
		etag: '"abcd"',
		manifests: { "dist-tags": { latest: pkg.version }, versions: { [pkg.version]: pkg } },
	};
	await index.write(file, data, ...services);
	assert.ok(await index.flush({ ...options, mirror: testMirror.create(probe) }));
	const before = fs.readFileSync(file);
	const result = await client.getFullPackageMeta("fixture", options);
	assert.equal(options.totalEtagHitCount, 1);
	assert.equal(
		typeof Object.getOwnPropertyDescriptor(result.versions, pkg.version).get,
		"function"
	);
	assert.deepEqual(result.versions[pkg.version].peerDependencies, pkg.peerDependencies);
	const db = new (requireSqlite())(path.join(root, "np.db"), { readOnly: true });
	try {
		const row = db.prepare("SELECT * FROM probes").get();
		assert.equal(JSON.parse(row.ranking).length, testMirror.TOP);
		assert.equal(row.elapsed_ms, probe.probe.elapsed);
		assert.ok(!JSON.stringify(row).includes("not-indexed"));
		// 另一项目仍持有只读连接时, 不能指望最后关闭的写连接自动做检查点.
		assert.ok(await index.flush(options));
	} finally {
		db.close();
	}
	assert.equal(index.statistics(root)?.lastProbeMs, probe.probe.measured);
	assert.deepEqual(fs.readFileSync(file), before);
	assert.ok(index.read(file, before, ...services).expired > Date.now());
	const late = { ...options, cache: {} };
	assert.ok(index.renew(late, index.read(file, before, ...services), Date.now() + 120000));
	await index.write(file, { ...data, etag: '"cafe"' }, ...services);
	assert.ok(await index.flush(options));
	assert.ok(await index.flush(late));
	assert.equal(index.read(file, fs.readFileSync(file), ...services).expired, 1);
});

test("对照受控服务端选版: 仅满足 semver 不能替代本地策略", { timeout: 15000 }, async t => {
	const { createServer } = await import("node:http");
	const require = createRequire(import.meta.url);
	const semver = require("../../packages/easy-np/node_modules/semver");
	const sample = [
		["一致", {}, {}, "1.1.0"],
		["latest", { latest: "1.0.0" }, {}, "1.0.0"],
		["latest-major", { "latest-1": "1.0.0" }, {}, "1.0.0"],
		["deprecated", {}, { deprecated: "old" }, "1.0.0"],
		["engines", {}, { engines: { node: ">=100" } }, "1.0.0"],
	];
	const versions = { "1.0.0": {}, "1.1.0": {} };
	const server = createServer((req, res) => {
		const range = new URL(req.url, "http://localhost").searchParams.get("range");
		res.end(JSON.stringify({ version: semver.maxSatisfying(Object.keys(versions), range) }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => server.close());
	const range = "^1";
	const remote = await (
		await fetch(
			"http://127.0.0.1:" +
				server.address().port +
				"/fixture?range=" +
				encodeURIComponent(range),
			{ signal: AbortSignal.timeout(3000), redirect: "error" }
		)
	).json();
	assert.equal(remote.version, "1.1.0");
	for (const bin of ["np", "npd"]) {
		const choose = require(
			"../../packages/easy-" + bin + "/lib/utils"
		).findMaxSatisfyingVersion;
		const inspected = [];
		const hints = new Proxy(versions, {
			get(target, key) {
				inspected.push(key);
				return target[key];
			},
		});
		assert.equal(choose(range, {}, Object.keys(versions), { versions: hints }), "1.1.0");
		assert.deepEqual(inspected, ["1.1.0"]);
		for (const [reason, tags, latest, expected] of sample) {
			const input = { ...versions, "1.1.0": latest };
			const chosen = choose(range, tags, Object.keys(input), {
				versions: input,
				nodeVersion: "14.19.3",
			});
			assert.equal(chosen, expected, reason);
			assert.equal(remote.version === chosen, reason === "一致");
		}
	}
});

test("预取合并解析与归档, 不碰私有源、可选依赖或审批状态, 摘要失败不发布", async t => {
	const require = createRequire(import.meta.url);
	const { Readable } = await import("node:stream");
	const { createHash } = await import("node:crypto");
	const prefetch = require("../../packages/easy-np/lib/_core/registry/prefetch");
	const select = require("../../packages/easy-np/lib/_core/registry/metadata");
	const raw = require("../../packages/easy-np/lib/_core/store/raw");
	const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "np-warm-"));
	t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
	const registry = "https://registry.npmjs.org";
	const content = Buffer.from("verified");
	const integrity = "sha512-" + createHash("sha512").update(content).digest("base64");
	const make = name => ({
		name,
		version: "1.0.0",
		dist: { integrity, tarball: registry + "/" + name + "/-/archive.tgz" },
	});
	const parent = {
		...make("parent"),
		dependencies: { "@corp/secret": "1", skip: "*", leaf: "^1", broken: "1", extra: "1" },
		optionalDependencies: { skip: "*" },
	};
	const requests = [];
	const services = {
		identity: () => "public",
		registryFor: name => (name.startsWith("@corp/") ? "https://private.invalid" : registry),
		mirrorFor: () => null,
		sources: { npm: { prefixes: [registry + "/"] } },
		utils: {
			isSudo: () => false,
			formatPackageUrl: (registry, name) => registry + "/" + name,
			findMaxSatisfyingVersion: () => "1.0.0",
		},
		async getFullPackageMeta(name) {
			requests.push(name);
			return { versions: { "1.0.0": make(name) }, "dist-tags": { latest: "1.0.0" } };
		},
		async get(url) {
			requests.push(url);
			return {
				status: 200,
				res: Readable.from([url.includes("/broken/") ? Buffer.from("truncated") : content]),
			};
		},
	};
	services.get.authenticated = () => false;
	const options = {
		cacheDir,
		cache: { dependenciesTree: {} },
		prefetchChildren: true,
		events: { emit() {} },
		totalTarballSize: 0,
	};
	for (const blocked of [
		{ offline: true },
		{ cacheDir: "" },
		{ refreshCache: true },
		{ registryAuthorization: true },
	]) {
		prefetch.children(parent, { ...options, ...blocked }, services);
	}
	assert.deepEqual(requests, []);
	prefetch.children(parent, options, services);
	await Promise.resolve();
	assert.deepEqual(requests, ["leaf", "broken"]);
	const { realPkgVersion } = await select({ name: "leaf", fetchSpec: "^1" }, options, services);
	assert.equal(realPkgVersion, "1.0.0");
	await prefetch.finish(options);
	assert.equal(requests.length, 4);
	const file = name =>
		path.join(cacheDir, "np-tgz", name, "1.0.0-" + raw.cacheKey(make(name).dist) + ".tgz");
	assert.deepEqual(fs.readFileSync(file("leaf")), content);
	assert.ok(!fs.existsSync(file("broken")));
	assert.deepEqual(options.cache.dependenciesTree, {});

	const redirect = new Readable({
		read() {},
		destroy(error, done) {
			done(new Error("Request aborted"));
		},
	});
	services.get = async () => ({ status: 302, res: redirect });
	services.get.authenticated = () => false;
	options.cache.dependenciesTree["redirect@1"] = make("redirect");
	prefetch.children({ ...parent, dependencies: { redirect: "1" } }, options, services);
	await prefetch.finish(options);
	await new Promise(resolve => setImmediate(resolve));
	assert.ok(redirect.destroyed && !fs.existsSync(file("redirect")));
});
