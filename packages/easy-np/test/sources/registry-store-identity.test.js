const assert = require("assert").strict;
const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const helper = require("../support/helper");
const prune = require("../../lib/prune");
const utils = require("../../lib/utils");

const exec = promisify(execFile);
const entry = require.resolve("../..");

describe("registry store archive identity", () => {
	const [root, cleanup] = helper.tmp();
	const modules = path.join(root, "node_modules");
	const store = path.join(modules, ".np");
	const pkg = { name: "variant", version: "1.0.0" };
	const registryList = [];
	const writeProject = async (dir, name, extra) => {
		await fs.mkdir(dir, { recursive: true });
		await fs.writeFile(path.join(dir, "package.json"), JSON.stringify({ name, ...extra }));
	};
	const publish = async (name, content) => {
		const log = [];
		const registry = helper.createRegistry(name, log);
		const archive = await helper.packTarball(root, pkg, { "content.txt": content });
		registry.packages.variant = { [pkg.version]: archive };
		await new Promise(resolve => registry.server.listen(0, "127.0.0.1", resolve));
		registry.prefix = "http://127.0.0.1:" + registry.server.address().port + "/";
		registryList.push(registry);
		return { archive, log, registry };
	};
	const install = (dir, registry) =>
		exec(
			process.execPath,
			[
				"-e",
				"require(process.argv[1]).installLocal({ root: process.argv[2], storeDir: process.argv[3], registry: process.argv[4], cacheDir: process.argv[5], ignoreScripts: true }).catch(error => { console.error(error.message); process.exitCode = 1; })",
				entry,
				dir,
				modules,
				registry.prefix,
				path.join(root, "cache"),
			],
			{ timeout: 20000 }
		);
	const installed = dir => path.join(dir, "node_modules/variant");
	const layout = async dir =>
		path.relative(store, await fs.realpath(installed(dir))).split(path.sep)[0];
	const value = dir => fs.readFile(path.join(installed(dir), "content.txt"), "utf8");

	beforeEach(cleanup);
	afterEach(async () => {
		for (const registry of registryList.splice(0)) registry.server.close();
		await cleanup();
	});

	it("publishes different digests from two independent processes and prunes only unreferenced identities", async () => {
		const a = path.join(root, "packages/a");
		const b = path.join(root, "packages/b");
		await writeProject(root, "app", { workspaces: ["packages/*"] });
		for (const dir of [a, b]) {
			await writeProject(dir, path.basename(dir), { dependencies: { variant: "1.0.0" } });
		}
		const first = await publish("first", "from first");
		const second = await publish("second", "from second");
		// 两个 registry 可提供同一旧 SHA-1 字段, 实际归档由更强的摘要区分。
		second.archive.shasum = first.archive.shasum;
		await Promise.all([install(a, first.registry), install(b, second.registry)]);
		assert.equal(await value(a), "from first");
		assert.equal(await value(b), "from second");
		const slots = await Promise.all([layout(a), layout(b)]);
		for (const slot of slots) assert.match(slot, /^variant@1\.0\.0\+registry\.[a-f0-9]{32}$/);
		assert.notEqual(...slots);
		assert.deepEqual((await prune({ root })).removed, []);

		await install(a, second.registry);
		assert.equal(await value(a), "from second");
		assert.equal(await layout(a), slots[1]);
		assert.deepEqual((await prune({ root })).removed, [slots[0]]);
		await assert.rejects(fs.access(path.join(store, slots[0])), { code: "ENOENT" });
		assert.equal(await value(b), "from second");
	});

	it("忽略无来源后缀的旧实例, 替换失败时保留当前实例", async () => {
		await writeProject(root, "app", { dependencies: { variant: "1.0.0" } });
		const first = await publish("legacy", "legacy data");
		await install(root, first.registry);
		const current = await fs.realpath(installed(root));
		const state = await utils.getInstallState(current);
		const legacy = path.join(store, "variant@1.0.0");
		await fs.rename(path.dirname(path.dirname(current)), legacy);
		const original = path.join(legacy, "node_modules/variant");
		const file = path.join(original, "package.json");
		const manifest = JSON.parse(await fs.readFile(file));
		await fs.writeFile(file, JSON.stringify({ ...manifest, _npArchive: state.archive }));
		await utils.setInstallDone(original, undefined, { archive: state.archive });
		const beforeRequests = first.log.filter(line => line.includes(":tgz:")).length;
		await install(root, first.registry);
		assert.equal(await fs.realpath(installed(root)), current);
		assert.equal(await fs.realpath(original), original);
		assert.equal(first.log.filter(line => line.includes(":tgz:")).length, beforeRequests);

		const failing = await publish("unavailable", "unavailable data");
		failing.registry.behavior.tarballStatus = 404;
		await assert.rejects(install(root, failing.registry), /404/);
		assert.equal(await value(root), "legacy data");
		assert.equal(await fs.realpath(installed(root)), current);
	});
});
