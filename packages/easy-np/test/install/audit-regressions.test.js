const assert = require("assert").strict;
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { createRequire } = require("node:module");
const { promisify } = require("node:util");
const { Readable } = require("node:stream");
const mm = require("mm");
const fse = require("fs-extra");
const helper = require("../support/helper");
const { installGlobal, installLocal } = require("../..");
const prune = require("../../lib/prune");
const utils = require("../../lib/utils");
const allowScripts = require("../../lib/allow_scripts");
const execNode = promisify(execFile);

describe("安装与回收回归", () => {
	const [root, cleanup] = helper.tmp();
	const modules = path.join(root, "node_modules");
	const installProject = async (args, expectedCode = 0, expectedError) => {
		const result = await execNode(process.execPath, [helper.x, ...args], {
			cwd: root,
			timeout: 30000,
		}).then(
			output => ({ ...output, code: 0 }),
			error => {
				if (typeof error.code !== "number") throw error;
				return error;
			}
		);
		assert.equal(result.code, expectedCode, result.stderr);
		if (expectedError) assert.match(result.stderr, expectedError);
	};
	const writeJSON = async (file, data) => {
		await fs.mkdir(path.dirname(file), { recursive: true });
		await fs.writeFile(file, JSON.stringify(data));
	};
	const manifest = data => writeJSON(path.join(root, "package.json"), { name: "root", ...data });
	const readPackage = dir => helper.readJSON(path.join(dir, "package.json"));
	const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const address = server => `http://127.0.0.1:${server.address().port}`;
	const localRequire = async dir =>
		createRequire(path.join(await fs.realpath(dir), "package.json"));
	let registry;
	let server;

	beforeEach(async () => {
		await cleanup();
		await manifest({});
		registry = helper.createRegistry("local", []);
		await listen(registry.server);
		registry.prefix = address(registry.server) + "/";
	});
	afterEach(async () => {
		registry.server.close();
		if (server) server.close();
		server = undefined;
		await cleanup();
	});

	const publish = async (pkg, files) => {
		const versions = registry.packages[pkg.name] || (registry.packages[pkg.name] = {});
		versions[pkg.version] = await helper.packTarball(root, pkg, files);
	};

	it("保留 workspace-only 更新范围之外的根依赖, 并在参数校验失败时保留链接", async () => {
		await publish({ name: "root-dep", version: "1.0.0" });
		await publish({ name: "work-dep", version: "1.0.0" });
		await manifest({ workspaces: ["packages/*"], dependencies: { "root-dep": "1.0.0" } });
		await writeJSON(path.join(root, "packages/app/package.json"), {
			name: "app",
			dependencies: { "work-dep": "1.0.0" },
		});
		const registryArg = `--registry=${registry.prefix}`;
		await installProject(["install", registryArg]);
		const rootLink = path.join(modules, "root-dep");
		const target = await fs.realpath(rootLink);
		await installProject(["update", "--workspaces", "--unknown-option", registryArg], 1);
		await installProject(
			["update", "--workspaces", "--registry=invalid"],
			1,
			/registry must be an HTTP or HTTPS URL/
		);
		assert.equal(await fs.realpath(rootLink), target);
		await installProject(["update", "--workspaces", registryArg]);
		assert.equal(await fs.realpath(rootLink), target);
		assert.equal(
			(await readPackage(path.join(root, "packages/app/node_modules/work-dep"))).version,
			"1.0.0"
		);
	});

	it("全局包在最终路径构建，升级失败时恢复旧包与 bin", async () => {
		await publish({ name: "build-dep", version: "1.0.0" });
		await publish(
			{
				name: "entry",
				version: "1.0.0",
				bin: { entry: "cli.js" },
				dependencies: { "build-dep": "1.0.0" },
				scripts: { postinstall: "node build.js" },
			},
			{
				"cli.js": "#!/usr/bin/env node\n",
				"build.js": `require("fs").writeFileSync("build.json", JSON.stringify({
				cwd: process.cwd(),
				dependency: require.resolve("build-dep/package.json"),
			}));`,
			}
		);
		await publish(
			{
				name: "entry",
				version: "2.0.0",
				bin: { entry: "other.js" },
				scripts: { postinstall: "node fail.js" },
			},
			{ "other.js": "#!/usr/bin/env node\n", "fail.js": "process.exitCode = 1;" }
		);
		await publish({ name: "entry", version: "3.0.0", dependencies: { absent: "1.0.0" } });
		const binDir = path.join(root, "bin");
		const install = version =>
			installGlobal({
				root,
				targetDir: root,
				binDir,
				registry: registry.prefix,
				pkgs: [{ name: "entry", version }],
				scriptPolicy: allowScripts.load({ argv: { "allow-scripts": "entry" } }),
			});
		await install("1.0.0");
		const installed = path.join(modules, "entry");
		const dependency = path.join(installed, "node_modules/build-dep");
		const savedBuild = await helper.readJSON(path.join(installed, "build.json"));
		assert.equal(savedBuild.cwd, await fs.realpath(installed));
		assert.equal(
			savedBuild.dependency,
			await fs.realpath(path.join(dependency, "package.json"))
		);
		const shim = path.join(binDir, "entry");
		const shims = process.platform === "win32" ? [shim, `${shim}.cmd`, `${shim}.ps1`] : [shim];
		const readShims = () => Promise.all(shims.map(file => fs.readFile(file)));
		const oldShims = await readShims();
		const assertRestored = async () => {
			assert.equal((await readPackage(installed)).version, "1.0.0");
			assert.deepEqual(await helper.readJSON(path.join(installed, "build.json")), savedBuild);
			assert.equal(
				await fs.realpath(path.join(dependency, "package.json")),
				savedBuild.dependency
			);
			assert.deepEqual(await readShims(), oldShims);
		};
		await writeJSON(path.join(modules, "entry_tmp/package.json"), { name: "entry_tmp" });
		await assert.rejects(install("2.0.0"), /run postinstall error/);
		await assertRestored();
		await assert.rejects(install("3.0.0"), /absent/);
		await assertRestored();
		assert.equal((await readPackage(path.join(modules, "entry_tmp"))).name, "entry_tmp");
	});

	it("完整安装保留项目外共享的旧 store", async () => {
		const shared = path.join(root, "shared-store");
		await fs.mkdir(shared);
		await fs.writeFile(path.join(shared, "marker"), "shared");
		await fs.mkdir(modules);
		await fs.symlink(shared, path.join(modules, ".store"), "junction");
		await installProject(["install", `--registry=${registry.prefix}`]);
		assert.equal(await fs.readFile(path.join(shared, "marker"), "utf8"), "shared");
		assert.equal(await fs.realpath(path.join(modules, ".store")), await fs.realpath(shared));
	});

	it("registry-only 允许别名, 并在 fetch 和全局入口拒绝远程 tarball", async () => {
		await publish({ name: "ordinary", version: "1.0.0" });
		const registryArg = `--registry=${registry.prefix}`;
		await installProject([
			"install",
			"--registry-only",
			registryArg,
			"alias@npm:ordinary@1.0.0",
		]);
		assert.equal((await readPackage(path.join(modules, "alias"))).name, "ordinary");
		for (const args of [
			["fetch"],
			["install", "--global", `--prefix=${path.join(root, "prefix")}`],
		]) {
			await installProject(
				[...args, "--registry-only", registryArg, registry.prefix + "unused.tgz"],
				1,
				/Only registry.*is remote/
			);
		}
	});

	it("fetch 跳过本地目录的 pack 钩子, rebuild --ignore-scripts 保留阶段", async () => {
		const local = path.join(root, "local-package");
		const script = `node -e "require('fs').writeFileSync('ran', 'yes')"`;
		await writeJSON(path.join(local, "package.json"), {
			name: "local-package",
			version: "1.0.0",
			scripts: { prepack: script },
		});
		const registryArg = `--registry=${registry.prefix}`;
		await installProject(["fetch", registryArg, "./local-package"]);
		await assert.rejects(fs.access(path.join(local, "ran")), { code: "ENOENT" });

		await publish({ name: "rebuild-demo", version: "1.0.0", scripts: { install: script } });
		await installProject(["install", registryArg, "--ignore-scripts", "rebuild-demo"]);
		const installed = path.join(modules, "rebuild-demo");
		await utils.setInstallStage(installed, "install");
		await installProject([
			"rebuild",
			registryArg,
			"--ignore-scripts",
			"--dangerously-allow-all-scripts",
			"rebuild-demo",
		]);
		assert.equal((await utils.getInstallState(installed)).stage, "install");
		await assert.rejects(fs.access(path.join(installed, "ran")), { code: "ENOENT" });
	});

	it("空归档立即返回解压错误", async function () {
		this.timeout(3000);
		await assert.rejects(utils.unpack(Readable.from([]), root), { code: "TAR_BAD_ARCHIVE" });
	});

	it("只发布通过完整性校验的归档, 同版本更换摘要时替换内容", async () => {
		const pkg = { name: "archive-test", version: "1.0.0" };
		const old = await helper.packTarball(root, pkg, { "old.txt": "old" });
		const current = await helper.packTarball(root, pkg, { "current.txt": "current" });
		let expected = old;
		let received = old;
		server = http.createServer((req, res) => {
			if (req.url.endsWith(".tgz")) {
				res.end(received.content);
				received = expected;
				return;
			}
			res.setHeader("content-type", "application/json");
			res.end(
				JSON.stringify({
					"dist-tags": { latest: pkg.version },
					versions: {
						[pkg.version]: {
							...pkg,
							dist: {
								tarball: address(server) + "/archive.tgz",
								integrity: expected.integrity,
							},
						},
					},
				})
			);
		});
		await listen(server);
		const install = () =>
			installLocal({ root, registry: address(server), pkgs: [pkg], ignoreScripts: true });
		await install();
		assert.equal(await fs.readFile(path.join(modules, pkg.name, "old.txt"), "utf8"), "old");
		expected = current;
		await install();
		assert.equal(
			await fs.readFile(path.join(modules, pkg.name, "current.txt"), "utf8"),
			"current"
		);
		await assert.rejects(fs.access(path.join(modules, pkg.name, "old.txt")), {
			code: "ENOENT",
		});
	});

	it("冻结安装拒绝冲突参数和可选子树中缺失的锁条目", async () => {
		await manifest({ optionalDependencies: { "optional-parent": "1.0.0" } });
		await publish({
			name: "optional-parent",
			version: "1.0.0",
			dependencies: { child: "1.0.0" },
		});
		await publish({ name: "child", version: "1.0.0" });
		const args = ["install", "--frozen-lockfile", `--registry=${registry.prefix}`];
		for (const conflicting of [
			"--no-lockfile",
			"--global",
			"--from-package-lock=locked.json",
		]) {
			await installProject([...args, conflicting], 1, /cannot be used with/);
		}
		await assert.rejects(fs.access(modules), { code: "ENOENT" });
		await installProject(["install", "--lockfile", `--registry=${registry.prefix}`]);
		const file = path.join(root, "np-lock.json");
		const lock = JSON.parse(await fs.readFile(file, "utf8"));
		delete lock.packages["child@1.0.0"];
		await writeJSON(file, lock);
		await installProject(args, 1, /child@1\.0\.0 is not in np-lock\.json/);
	});

	it("导入 package-lock 时将已装的范围内版本换成锁里的版本", async () => {
		await publish({ name: "locked-demo", version: "1.0.0" });
		await publish({ name: "locked-demo", version: "1.1.0" });
		const dependencies = { "locked-demo": "^1.0.0" };
		await manifest({ dependencies });
		const registryArg = `--registry=${registry.prefix}`;
		await installProject(["install", "--no-lockfile", registryArg]);
		const installed = path.join(modules, "locked-demo");
		assert.equal((await readPackage(installed)).version, "1.1.0");
		await writeJSON(path.join(root, "imported.json"), {
			lockfileVersion: 3,
			packages: {
				"": { dependencies },
				"node_modules/locked-demo": {
					version: "1.0.0",
					resolved: registry.prefix + "locked-demo/-/locked-demo-1.0.0.tgz",
					integrity: registry.packages["locked-demo"]["1.0.0"].integrity,
				},
			},
		});
		await installProject(["install", "--from-package-lock=imported.json", registryArg]);
		assert.equal((await readPackage(installed)).version, "1.0.0");
	});

	it("复制失败应通知所有等待方并允许重试", async function () {
		this.timeout(5000);
		const src = path.join(root, "copy-src");
		await writeJSON(path.join(src, "package.json"), { name: "copy-demo", version: "1.0.0" });
		const originalCopy = fse.copy;
		const failure = Object.assign(new Error("test copy failed"), { code: "EIO" });
		let rejectCopy;
		const copying = new Promise((_, reject) => {
			rejectCopy = reject;
		});
		let markStarted;
		const started = new Promise(resolve => {
			markStarted = resolve;
		});
		let copies = 0;
		const options = { cache: {}, storeDir: modules };
		mm(fse, "copy", () => {
			copies++;
			markStarted();
			return copying;
		});
		try {
			const attempts = Promise.allSettled([
				utils.copyInstall(src, options),
				utils.copyInstall(src, options),
			]);
			await started;
			rejectCopy(failure);
			for (const attempt of await attempts) {
				assert.equal(attempt.status, "rejected");
				assert.equal(attempt.reason, failure);
			}
			assert.equal(copies, 1);
		} finally {
			mm.restore();
		}
		assert.equal(fse.copy, originalCopy);
		assert.equal((await utils.copyInstall(src, options)).exists, false);
	});

	it("按嵌套 overrides 为不同祖先保留独立的依赖链接", async () => {
		await publish({ name: "leaf", version: "1.0.0" });
		await publish({ name: "leaf", version: "2.0.0" });
		await publish({ name: "shared", version: "1.0.0", dependencies: { leaf: "*" } });
		await publish({ name: "branch-a", version: "1.0.0", dependencies: { shared: "1.0.0" } });
		await publish({ name: "branch-b", version: "1.0.0", dependencies: { shared: "1.0.0" } });
		await manifest({
			dependencies: { "branch-a": "1.0.0", "branch-b": "1.0.0" },
			overrides: { "branch-a": { leaf: "1.0.0" }, "branch-b": { leaf: "2.0.0" } },
		});
		await installLocal({ root, registry: registry.prefix, ignoreScripts: true });
		for (const [branch, version] of [
			["branch-a", "1.0.0"],
			["branch-b", "2.0.0"],
		]) {
			const fromBranch = await localRequire(path.join(modules, branch));
			const fromShared = createRequire(fromBranch.resolve("shared/package.json"));
			assert.equal(fromShared("leaf/package.json").version, version);
		}
	});

	it("workspace 构建前完成根项目 peer 的布局及构建", async () => {
		await publish({
			name: "provider",
			version: "1.0.0",
			scripts: { install: `node -e "require('fs').writeFileSync('built', 'ready')"` },
		});
		await publish({
			name: "consumer",
			version: "1.0.0",
			peerDependencies: { provider: "1.0.0" },
			scripts: {
				install: `node -e "require('fs').accessSync(require.resolve('provider/built'))"`,
			},
		});
		await manifest({ workspaces: ["packages/*"], dependencies: { provider: "1.0.0" } });
		await writeJSON(path.join(root, "packages/app/package.json"), {
			name: "app",
			dependencies: { consumer: "1.0.0" },
		});
		await installProject([
			"install",
			"--dangerously-allow-all-scripts",
			`--registry=${registry.prefix}`,
		]);
	});

	it("普通 prune 保留只通过共享回退链接可达的 peer", async () => {
		const store = path.join(modules, ".np");
		const app = path.join(store, "app@1.0.0/node_modules/app");
		const peer = path.join(store, "peer@1.0.0/node_modules/peer");
		await writeJSON(path.join(app, "package.json"), {
			name: "app",
			peerDependencies: { peer: "*" },
		});
		await writeJSON(path.join(peer, "package.json"), { name: "peer" });
		await fs.mkdir(path.join(store, "node_modules"));
		await fs.symlink(app, path.join(modules, "app"), "junction");
		await fs.symlink(peer, path.join(store, "node_modules/peer"), "junction");
		assert.deepEqual((await prune({ root })).removed, []);
		await fs.access(peer);
	});

	it("并发进程更新不同包时保留全部续跑状态", async () => {
		const store = path.join(modules, ".np");
		const statePath = require.resolve("../../lib/install_state");
		await Promise.all(
			Array.from({ length: 8 }, async (_, index) => {
				const name = `independent-${index}`;
				const dir = path.join(store, `${name}@1.0.0/node_modules`, name);
				await fs.mkdir(dir, { recursive: true });
				await execNode(
					process.execPath,
					[
						"--unhandled-rejections=strict",
						"-e",
						"require(process.argv[1]).update(process.argv[2], { done: true, stage: 'postinstall' })",
						statePath,
						dir,
					],
					{ timeout: 12000 }
				);
			})
		);
		const state = require(statePath);
		const keys = state.keys(store);
		assert.equal(keys.length, 8);
		for (const key of keys)
			assert.equal((await state.get(path.join(store, key))).stage, "postinstall");
	});

	it("脚本超时会终止等待", async function () {
		this.timeout(5000);
		const script = 'node -e "setInterval(() => {}, 1000)"';
		const options = { root, env: {}, console, cacheDir: path.join(root, "cache") };
		await assert.rejects(utils.runScript(root, script, options, false, 100), /timed out after/);
	});

	it("卸载同名命令的另一提供方时保留当前 shim", async () => {
		const bin = { bin: { shared: "cli.js" }, version: "1.0.0" };
		for (const name of ["first", "second"]) {
			await publish({ name, ...bin }, { "cli.js": "#!/usr/bin/env node\n" });
			await installProject(["install", `--registry=${registry.prefix}`, name]);
		}
		const shim = path.join(modules, ".bin/shared");
		const before = await fs.readFile(shim, "utf8");
		assert.match(before, /second/);
		await installProject(["uninstall", "first"]);
		assert.equal(await fs.readFile(shim, "utf8"), before);
	});
});
