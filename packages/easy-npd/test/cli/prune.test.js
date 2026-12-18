const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs/promises");
const coffee = require("coffee");
const helper = require("../support/helper");

describe("test/cli/prune.test.js", () => {
	const [tmp, cleanup] = helper.tmp();
	const store = path.join(tmp, "node_modules");
	const x = path.join(__dirname, "../..", "bin", "x.js");
	const writePkg = dependencies =>
		fs.writeFile(
			path.join(tmp, "package.json"),
			JSON.stringify({ name: "root", version: "1.0.0", dependencies })
		);
	const run = (bin, args) =>
		coffee.fork(bin, args, { cwd: tmp, env: { ...process.env, np_lockfile: "false" } });
	const storeEntries = async () =>
		(await fs.readdir(path.join(store, ".npd"))).filter(name => name.startsWith("_")).sort();
	const stateKeys = () => require("../../lib/install_state").keys(path.join(store, ".npd"));
	const versionEntry = dir => dir.replace(/\+registry\.[\da-f]{32}(?=@)/, "");
	const link = `${tmp}-link`;
	const moved = `${tmp}-moved`;
	const cleanupLinks = async () => {
		await fs.rm(link, { force: true, recursive: true });
		await fs.rm(moved, { force: true, recursive: true });
	};

	beforeEach(async () => {
		await cleanupLinks();
		await cleanup();
	});
	afterEach(async () => {
		await cleanupLinks();
		await cleanup();
	});

	it("should remove versions left by upgrades only when asked, and by uninstalls right away", async () => {
		await writePkg({ debug: "4.3.4", pedding: "1.1.0" });
		await run(helper.npminstall, []).expect("code", 0).end();
		await writePkg({ debug: "3.2.7", pedding: "1.1.0" });
		await run(helper.npminstall, []).expect("code", 0).end();
		// 重装不删除旧版本
		const before = await storeEntries();
		const oldEntry = before.find(entry => versionEntry(entry) === "_debug@4.3.4@debug");
		assert(oldEntry);
		assert((await stateKeys()).includes(oldEntry));

		await run(x, ["prune", "--dry-run"])
			.expect("code", 0)
			.expect("stdout", /would remove _debug@4\.3\.4\+registry\.[\da-f]{32}@debug/)
			.end();
		assert.deepEqual(await storeEntries(), before);

		await run(x, ["prune"])
			.expect("code", 0)
			.expect("stdout", /removed _debug@4\.3\.4\+registry\.[\da-f]{32}@debug/)
			.end();
		// 卸载后立即回收被卸载的版本
		await run(x, ["uninstall", "pedding"]).expect("code", 0).end();
		assert(!(await stateKeys()).some(key => key.startsWith("_pedding@")));
		const after = await storeEntries();
		assert.deepEqual(after.map(versionEntry), ["_debug@3.2.7@debug", "_ms@2.1.3@ms"]);
		assert.deepEqual((await stateKeys()).sort(), after);
		await run(helper.npminstall, []).expect("code", 0).end();
		assert.equal(require(path.join(tmp, "node_modules/debug/package.json")).version, "3.2.7");
	});

	it("should prune selected fields and retain shared versions and peer links", async () => {
		const modules = path.join(tmp, "node_modules");
		const storePackage = (pkg, version) =>
			path.join(modules, ".npd", `_${pkg}@${version}@${pkg}`, pkg);
		const manifest = JSON.stringify({
			dependencies: { app: "1.0.0" },
			devDependencies: { devtool: "1.0.0" },
			clientDependencies: { client: "1.0.0" },
		});
		const pkgFile = path.join(tmp, "package.json");
		await fs.writeFile(pkgFile, manifest);
		await fs.writeFile(path.join(tmp, "np-lock.json"), "{}");
		for (const [name, version, deps] of [
			[
				"app",
				"1.0.0",
				{ dependencies: { shared: "1.0.0" }, peerDependencies: { peer: "*" } },
			],
			["shared", "1.0.0"],
			["shared", "2.0.0"],
			["peer", "1.0.0"],
			["devtool", "1.0.0"],
			["client", "1.0.0"],
		]) {
			const dir = storePackage(name, version);
			await fs.mkdir(dir, { recursive: true });
			await fs.writeFile(
				path.join(dir, "package.json"),
				JSON.stringify({ name, version, ...deps })
			);
		}
		for (const name of ["app", "devtool", "peer", "client"]) {
			await fs.symlink(storePackage(name, "1.0.0"), path.join(modules, name), "junction");
		}
		const sharedDir = path.join(storePackage("app", "1.0.0"), "node_modules", "shared");
		await fs.mkdir(path.dirname(sharedDir), { recursive: true });
		const sharedBridge = path.join(modules, "shared-bridge");
		await fs.symlink(storePackage("shared", "1.0.0"), sharedBridge, "junction");
		await fs.symlink(sharedBridge, sharedDir, "junction");
		await fs.symlink(storePackage("shared", "2.0.0"), path.join(modules, "shared"), "junction");
		const external = path.join(tmp, "external");
		await fs.mkdir(external);
		await fs.symlink(external, path.join(modules, "undeclared"), "junction");

		const binDir = path.join(modules, ".bin");
		await fs.mkdir(binDir);
		for (const name of ["tool", "tool.cmd", "tool.ps1"]) {
			await fs.writeFile(path.join(binDir, name), "../devtool/cli.js");
		}
		await fs.writeFile(path.join(binDir, "other"), "../devtool-other/cli.js");

		await run(x, ["prune", "--only=prod", "--only=client", "--dry-run"])
			.expect("code", 0)
			.expect("stdout", /would remove .*devtool/)
			.notExpect("stdout", /would remove .*client/)
			.end();
		await run(x, ["prune", "--only=typo"])
			.expect("code", 1)
			.expect("stderr", /no typoDependencies/)
			.end();
		await fs.lstat(path.join(modules, "undeclared"));
		assert.deepEqual((await fs.readdir(binDir)).sort(), [
			"other",
			"tool",
			"tool.cmd",
			"tool.ps1",
		]);

		await run(x, ["prune", "--prod"])
			.expect("code", 0)
			.expect("stdout", /removed .*undeclared/)
			.end();
		assert.deepEqual((await fs.readdir(binDir)).sort(), ["other"]);
		for (const name of ["devtool", "client", "undeclared", "shared"]) {
			await assert.rejects(fs.lstat(path.join(modules, name)), { code: "ENOENT" });
		}
		await assert.rejects(fs.stat(storePackage("shared", "2.0.0")), { code: "ENOENT" });
		await fs.stat(external);
		await fs.stat(path.join(modules, "app"));
		await fs.stat(path.join(modules, "peer"));
		assert.equal(
			await fs.realpath(sharedDir),
			await fs.realpath(storePackage("shared", "1.0.0"))
		);
		assert.equal(await fs.readFile(pkgFile, "utf8"), manifest);
		assert.equal(await fs.readFile(path.join(tmp, "np-lock.json"), "utf8"), "{}");

		await run(x, ["prune", "--prod", "--dry-run"])
			.expect("code", 0)
			.notExpect("stdout", /would remove/)
			.end();
	});

	it("should resolve a symlinked project folder and node_modules before comparing link targets", async () => {
		await writePkg({ debug: "4.3.4" });
		await run(helper.npminstall, []).expect("code", 0).end();
		const before = await storeEntries();
		assert(before.length > 0);

		await fs.symlink(tmp, link, "junction");
		await coffee
			.fork(x, ["prune", "--dry-run"], {
				cwd: link,
				env: { ...process.env, np_lockfile: "false" },
			})
			.expect("code", 0)
			.expect("stdout", /Found 0 unreferenced/)
			.end();

		if (process.platform === "win32") return;
		await fs.rename(store, moved);
		await fs.symlink(moved, store);
		await run(x, ["prune"])
			.expect("code", 0)
			.expect("stdout", /Removed 0 unreferenced/)
			.end();
		assert.deepEqual(await storeEntries(), before);
	});
});
