"use strict";

const assert = require("assert");
const path = require("path");
const fs = require("fs/promises");
const mm = require("mm");
const { installLocal } = require("../..");
const helper = require("../support/helper");
const { spawnWithTimeout } = require("../../lib/utils");
const installState = require("../../lib/install_state");

describe("依赖安装实例", () => {
	const [root, cleanup] = helper.tmp();
	const requests = [];
	let registry;
	const installed = (...parts) => path.join(root, "node_modules", ...parts);
	const json = async dir => JSON.parse(await fs.readFile(path.join(dir, "package.json"), "utf8"));
	const project = pkg => fs.writeFile(path.join(root, "package.json"), JSON.stringify(pkg));
	const install = options =>
		installLocal({
			root,
			registry: registry.prefix,
			cacheDir: path.join(root, "cache"),
			...options,
		});

	beforeEach(async () => {
		await cleanup();
		requests.length = 0;
		registry = helper.createRegistry("context", requests);
		await new Promise((resolve, reject) =>
			registry.server.once("error", reject).listen(0, "127.0.0.1", resolve)
		);
		registry.prefix = `http://127.0.0.1:${registry.server.address().port}/`;
	});

	afterEach(async () => {
		await new Promise(resolve => registry.server.close(resolve));
		await cleanup();
	});

	async function publish(name, version, manifest = {}, files = {}) {
		const pkg = { name, version, ...manifest };
		registry.packages[name] = registry.packages[name] || {};
		registry.packages[name][version] = {
			...(await helper.packTarball(root, pkg, files)),
			manifest,
		};
	}

	it("同一归档按实际 override 结果分实例，相同结果复用", async () => {
		await publish("left", "1.0.0", { dependencies: { middle: "1.0.0" } });
		await publish("also-left", "1.0.0", { dependencies: { middle: "1.0.0" } });
		await publish("right", "1.0.0", { dependencies: { middle: "1.0.0" } });
		await publish("middle", "1.0.0", { dependencies: { layer: "1.0.0" } });
		await publish("layer", "1.0.0", { dependencies: { leaf: "^1" } });
		await publish("leaf", "1.0.0");
		await publish("leaf", "1.1.0");
		await project({
			dependencies: { left: "1.0.0", right: "1.0.0", "also-left": "1.0.0" },
			overrides: { left: { leaf: "1.0.0" }, "also-left": { leaf: "1.0.0" } },
		});

		await install();
		const pkgDir = name => installed(name, "node_modules", "middle");
		const leafDir = name => path.join(pkgDir(name), "node_modules/layer/node_modules/leaf");
		assert.equal((await json(leafDir("left"))).version, "1.0.0");
		assert.equal((await json(leafDir("right"))).version, "1.1.0");
		assert.equal(await fs.realpath(pkgDir("left")), await fs.realpath(pkgDir("also-left")));
		assert.notEqual(await fs.realpath(pkgDir("left")), await fs.realpath(pkgDir("right")));
		assert.equal(
			requests.filter(item => item.endsWith("/middle/-/middle-1.0.0.tgz")).length,
			1
		);

		const previous = await fs.realpath(pkgDir("right"));
		await project({
			dependencies: { right: "1.0.0" },
			overrides: { left: { leaf: "1.0.0" }, "also-left": { leaf: "1.0.0" } },
		});
		await install();
		assert.equal(await fs.realpath(pkgDir("right")), previous);
	});

	it("peer 各自链接到实际提供者，脚本产物和失败恢复按实例隔离", async () => {
		for (const [branch, host] of [
			["left", "1.0.0"],
			["right", "2.0.0"],
		]) {
			await publish(branch, "1.0.0", { dependencies: { middle: "1.0.0", host } });
		}
		await publish("middle", "1.0.0", { dependencies: { plugin: "1.0.0" } });
		await publish("host", "1.0.0");
		await publish("host", "2.0.0");
		await publish(
			"plugin",
			"1.0.0",
			{
				peerDependencies: { host: "*" },
				scripts: { install: "node build.js", postinstall: "node finish.js" },
			},
			{
				"build.js": [
					"const fs = require('fs')",
					"const host = require('host/package.json').version",
					"fs.appendFileSync('runs', host + '\\n')",
					"fs.writeFileSync('artifact', host)",
				].join("\n"),
				"finish.js": [
					"const fs = require('fs')",
					"if (fs.readFileSync('artifact', 'utf8') === '2.0.0' && !fs.existsSync(process.env.BUILD_READY)) process.exit(1)",
				].join("\n"),
			}
		);
		await project({
			dependencies: { left: "1.0.0", right: "1.0.0" },
			allowScripts: { plugin: true },
		});
		const ready = path.join(root, "build-ready");
		const pkgDir = name => installed(name, "node_modules/middle/node_modules/plugin");
		const opts = () => ({ env: { BUILD_READY: ready } });
		await assert.rejects(install(opts()), /run postinstall error/);
		assert.notEqual(await fs.realpath(pkgDir("left")), await fs.realpath(pkgDir("right")));
		assert.equal(await fs.readFile(path.join(pkgDir("left"), "artifact"), "utf8"), "1.0.0");
		assert.equal(await fs.readFile(path.join(pkgDir("right"), "artifact"), "utf8"), "2.0.0");
		for (const branch of ["left", "right"]) {
			assert.equal(
				await fs.realpath(path.join(pkgDir(branch), "node_modules/host")),
				await fs.realpath(installed(branch, "node_modules/host"))
			);
		}
		await fs.writeFile(ready, "");
		await install(opts());
		assert.equal(await fs.readFile(path.join(pkgDir("left"), "runs"), "utf8"), "1.0.0\n");
		assert.equal(await fs.readFile(path.join(pkgDir("right"), "runs"), "utf8"), "2.0.0\n");
	});

	it("可并行访问成环的依赖而无须等待另一分支", async function () {
		this.timeout(10000);
		await publish("alpha", "1.0.0", { dependencies: { beta: "1.0.0" } });
		await publish("beta", "1.0.0", { dependencies: { alpha: "1.0.0" } });
		await project({ dependencies: { alpha: "1.0.0", beta: "1.0.0" } });
		await install();
		assert.equal(
			await fs.realpath(installed("alpha", "node_modules/beta/node_modules/alpha")),
			await fs.realpath(installed("alpha"))
		);
	});

	it("两个同版本 peer 提供者也按各自的上下文链接", async () => {
		await publish("left", "1.0.0", {
			dependencies: { host: "1.0.0", platform: "1.0.0", plugin: "1.0.0" },
		});
		await publish("right", "1.0.0", {
			dependencies: { host: "1.0.0", platform: "2.0.0", plugin: "1.0.0" },
		});
		await publish("host", "1.0.0", { peerDependencies: { platform: "*" } });
		await publish("plugin", "1.0.0", { peerDependencies: { host: "*" } });
		await publish("platform", "1.0.0");
		await publish("platform", "2.0.0");
		await project({ dependencies: { left: "1.0.0", right: "1.0.0" } });
		await install();

		const fromPeer = branch => installed(branch, "node_modules/plugin/node_modules/host");
		assert.notEqual(await fs.realpath(fromPeer("left")), await fs.realpath(fromPeer("right")));
		for (const [branch, version] of [
			["left", "1.0.0"],
			["right", "2.0.0"],
		]) {
			assert.equal(
				await fs.realpath(fromPeer(branch)),
				await fs.realpath(installed(branch, "node_modules/host"))
			);
			assert.equal(
				(await json(path.join(fromPeer(branch), "node_modules/platform"))).version,
				version
			);
		}
	});

	it("不把旧状态或包内的来源字段当作有效的完成记录", async () => {
		await publish("sample", "1.0.0");
		await project({ dependencies: { sample: "1.0.0" } });
		await install();
		const old = await fs.realpath(installed("sample"));
		const store = path.dirname(old);
		const entry = path.basename(old);
		const origin = await installState.origin(old);
		const pkg = {
			...(await json(old)),
			_npdRegistryIdentity: origin.archive,
			_npdRegistry: origin.registry,
			_resolved: origin.resolved,
			_from: "sample@1.0.0",
		};
		await fs.writeFile(path.join(old, "package.json"), JSON.stringify(pkg));
		await fs.writeFile(path.join(old, "artifact"), "preserve");
		await installState.removeEntries(store, name => name === entry);
		await fs.writeFile(
			path.join(store, ".npd-state.json"),
			JSON.stringify({ packages: { [entry]: { done: true } } })
		);
		await install();
		assert.equal(await fs.realpath(installed("sample")), old);
		await assert.rejects(fs.readFile(path.join(old, "artifact")), { code: "ENOENT" });
		assert.equal((await json(old))._npdRegistryIdentity, undefined);
		assert.equal((await installState.origin(old)).archive, origin.archive);
	});

	it("另一项目并发回收暂存根时，重试创建并完成安装", async () => {
		await publish("sample", "1.0.0");
		await project({ dependencies: { sample: "1.0.0" } });
		const mkdir = fs.mkdir;
		let attempts = 0;
		mm(fs, "mkdir", async (dir, options) => {
			if (path.basename(dir) === "np-content" && ++attempts === 1) {
				throw Object.assign(new Error("mkdir np-content"), { code: "ENOENT" });
			}
			return mkdir(dir, options);
		});
		try {
			await install();
		} finally {
			mm.restore();
		}
		assert.equal(attempts, 2);
		assert.equal((await json(installed("sample"))).version, "1.0.0");
	});

	it("在独立暂存根解包长 scoped 路径，并在最终实例中运行脚本", async () => {
		const name = "@win-path-regression/long-scoped-package";
		const cacheDir = path.join(root, "a".repeat(45));
		await publish("host", "1.0.0");
		await publish(
			name,
			"1.0.0",
			{ peerDependencies: { host: "1.0.0" }, scripts: { install: "node build.js" } },
			{ "build.js": "require('fs').writeFileSync('working-dir', process.cwd())" }
		);
		await project({
			dependencies: { [name]: "1.0.0", host: "1.0.0" },
			allowScripts: { [name]: true },
		});
		const cache = path.toNamespacedPath(cacheDir);
		const store = path.toNamespacedPath(path.join(root, "node_modules", ".npd"));
		const staging = [];
		const sqlite = require("../../lib/_core/store/sqlite");
		const open = sqlite.open;
		mm(sqlite, "open", (dir, name, ...args) => {
			if (name === "state.db") assert(!dir.split(path.sep).includes("np-content"));
			return open(dir, name, ...args);
		});
		const mkdtemp = fs.mkdtemp;
		mm(fs, "mkdtemp", async prefix => {
			staging.push(prefix);
			return await mkdtemp(prefix);
		});
		try {
			await install({ cacheDir });
		} finally {
			mm.restore();
		}
		const archiveStages = staging.filter(prefix => prefix.startsWith(cache));
		assert(archiveStages.length > 0);
		for (const prefix of archiveStages) {
			const relative = path.relative(cache, prefix).split(path.sep);
			assert.deepEqual(relative.slice(0, 1), ["np-content"]);
			assert.match(relative[1], /^[a-f0-9]{64}$/);
			assert.deepEqual(relative.slice(2), [".npd", ".d-"]);
		}
		const instanceStages = staging.filter(prefix => prefix.startsWith(store));
		assert(instanceStages.length > 0);
		assert(instanceStages.every(prefix => path.relative(store, prefix) === ".i-"));
		const instance = await fs.realpath(installed(name));
		assert(!("_npdRegistryIdentity" in (await json(instance))));
		assert.match((await installState.origin(instance)).archive, /^[a-f0-9]{64}$/);
		assert.match((await installState.get(instance)).context, /^[a-f0-9]{64}$/);
		assert.equal(await fs.readFile(path.join(instance, "working-dir"), "utf8"), instance);
	});

	it("并发进程复用同一实例，只执行一次脚本", async function () {
		this.timeout(15000);
		await publish(
			"sample",
			"1.0.0",
			{ scripts: { install: "node build.js" } },
			{ "build.js": "require('fs').appendFileSync('runs', 'ran\\n')" }
		);
		await project({ dependencies: { sample: "1.0.0" } });
		const args = [helper.npminstall, `--registry=${registry.prefix}`];
		const options = {
			cwd: root,
			env: { ...process.env, np_cache: path.join(root, "cache") },
			timeout: 10000,
			name: "npd install",
		};
		await Promise.all([
			spawnWithTimeout(process.execPath, args, options),
			spawnWithTimeout(process.execPath, args, options),
		]);
		assert.equal(await fs.readFile(installed("sample", "runs"), "utf8"), "ran\n");
		assert.equal(
			requests.filter(item => item.endsWith("/sample/-/sample-1.0.0.tgz")).length,
			1
		);
	});
});
