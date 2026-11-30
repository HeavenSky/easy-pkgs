const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs/promises");
const helper = require("../support/helper");
const { useBinarySource } = require("../../lib/download/npm");
const installState = require("../../lib/install_state");

describe("test/registry/binary-snapshot.test.js", () => {
	const [dir, cleanup] = helper.tmp();

	beforeEach(cleanup);
	afterEach(cleanup);

	it("should restore files from the installer snapshot for the verified archive", async () => {
		const official = { host: "https://official.example.com" };
		const storeEntry = path.join(dir, "node_modules/.np/snapshot-pkg@1.0.0");
		const pkgDir = path.join(storeEntry, "node_modules/snapshot-pkg");
		await fs.mkdir(path.join(pkgDir, "lib"), { recursive: true });
		await fs.writeFile(
			path.join(pkgDir, "package.json"),
			JSON.stringify({
				name: "snapshot-pkg",
				version: "1.0.0",
				binary: { host: "https://mirror.example.com" },
			})
		);
		await fs.writeFile(path.join(pkgDir, "lib/install.js"), "rewritten by mirror");
		const archive = "test-archive";
		await installState.update(pkgDir, { done: true, archive });
		await fs.writeFile(
			path.join(storeEntry, ".np-binary-snapshot.json"),
			JSON.stringify({
				archive,
				pkg: { name: "snapshot-pkg", version: "1.0.0", binary: official },
				binary: official,
				files: { "lib/install.js": Buffer.from("original content").toString("base64") },
			})
		);

		// 进程内没有解压时的快照, 模拟中断后继续或 rebuild
		await useBinarySource(pkgDir, "official", {
			mirror: { binaryPackages: new Map() },
			binaryMirrors: { "snapshot-pkg": { host: "https://mirror.example.com" } },
			console,
		});
		assert.equal(
			await fs.readFile(path.join(pkgDir, "lib/install.js"), "utf8"),
			"original content"
		);
		const pkg = await helper.readJSON(path.join(pkgDir, "package.json"));
		assert.deepEqual(pkg.binary, official);
	});

	it("should ignore a snapshot supplied inside an installed package", async () => {
		await fs.writeFile(
			path.join(dir, "package.json"),
			JSON.stringify({ name: "no-snapshot", version: "1.0.0" })
		);
		await fs.writeFile(
			path.join(dir, ".np-binary-snapshot.json"),
			JSON.stringify({
				pkg: { name: "no-snapshot", version: "1.0.0" },
				binary: { host: "https://example.invalid" },
				files: {},
			})
		);
		await useBinarySource(dir, "official", {
			mirror: { binaryPackages: new Map() },
			binaryMirrors: { "no-snapshot": {} },
			console,
		});
		const pkg = await helper.readJSON(path.join(dir, "package.json"));
		assert.equal(pkg.binary, undefined);
	});
});
