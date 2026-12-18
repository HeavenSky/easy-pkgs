// 隔离项目、HOME 与本地 registry, 从两个实际长入口核对选择范围和只读边界.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { test } from "node:test";

const helper = createRequire(import.meta.url)("../packages/easy-np/test/support/helper");
const call = promisify(execFile);
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
function write(file, data) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(data));
}

for (const bin of ["np", "npd"]) {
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
		const cli = path.resolve(import.meta.dirname, "../packages/easy-" + bin + "/bin/x.js");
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
			"../packages/easy-" + bin + "/lib/_core/spec/project"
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
		requests.length = 0;
		const snapshot = () =>
			fs
				.readdirSync(dir, { recursive: true })
				.sort()
				.map(name => {
					const stat = fs.lstatSync(path.join(dir, name));
					return [name, stat.size, stat.mtimeMs];
				});
		const files = snapshot();
		assert.equal((await query("install", "--dry-run")).items.length, 3);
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
			"../packages/easy-" + bin + "/lib/np_lock"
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
		write(manifest, { ...app, dependencies: { alpha: "catalog:missing" } });
		await assert.rejects(run("install", "--offline"));
		assert.deepEqual(read(lock), after);

		const ws = path.join(dir, "workspace");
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
