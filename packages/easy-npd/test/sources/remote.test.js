"use strict";

const assert = require("assert");
const path = require("path");
const fs = require("fs/promises");
const npminstall = require("../support/npminstall");
const helper = require("../support/helper");
const { rimraf, mkdirp } = require("../../lib/utils");

const registry = process.env.npm_china
	? "https://registry.npmmirror.com"
	: "https://registry.npmjs.com";

describe("test/sources/remote.test.js", () => {
	const root = path.join(__dirname, "../fixtures", "github");
	const tmp = path.join(__dirname, "../fixtures", "tmp");

	beforeEach(async () => {
		await rimraf(path.join(root, "node_modules"));
		await mkdirp(tmp);
	});
	afterEach(async () => {
		await rimraf(path.join(root, "node_modules"));
		await rimraf(tmp);
	});

	it("should install with remote url", async () => {
		await npminstall({ root });
		let pkg = await helper.readJSON(path.join(root, "node_modules", "pedding", "package.json"));
		assert.equal(pkg.name, "pedding");

		pkg = await helper.readJSON(path.join(root, "node_modules", "taffydb", "package.json"));
		assert.equal(pkg.name, "taffydb");

		const dirs = await fs.readdir(path.join(root, "node_modules"));
		assert.deepEqual(
			dirs.sort(),
			[".npd", "pedding", "taffydb", ".package_versions.json"].sort()
		);
		const versions = (await fs.readdir(path.join(root, "node_modules/.npd"))).map(dir =>
			dir
				.replace(/\+url\.[0-9a-f]{8}@/, "+url.*@")
				.replace(/\+registry\.[0-9a-f]{32}@/, "+registry.*@")
		);
		assert.deepEqual(
			versions.sort(),
			[
				"_pedding@1.0.0+registry.*@pedding",
				"_taffydb@2.7.2+url.*@taffydb",
				".npd-state",
				...(typeof (
					await require("../../lib/install_state").get(
						path.join(root, "node_modules/pedding")
					)
				).origin === "string"
					? ["state.db"]
					: []),
			].sort()
		);
	});

	it("should install remote/taffydb/-/taffydb-2.7.2.tgz", async () => {
		await npminstall({
			root: tmp,
			pkgs: [{ name: null, version: `${registry}/taffydb/-/taffydb-2.7.2.tgz` }],
		});
		const pkg = await helper.readJSON(
			path.join(tmp, "node_modules", "taffydb", "package.json")
		);
		assert.equal(pkg.name, "taffydb");
	});

	it("should install name not match error", async () => {
		try {
			await npminstall({
				root: tmp,
				pkgs: [{ name: "error", version: `${registry}/taffydb/-/taffydb-2.7.2.tgz` }],
			});
		} catch (err) {
			assert(
				/Invalid Package, expected error but found taffydb/.test(err.message),
				err.message
			);
		}
	});
});
