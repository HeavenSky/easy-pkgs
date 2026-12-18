"use strict";

const assert = require("assert");
const fs = require("fs/promises");
const path = require("path");
const npminstall = require("../support/npminstall");
const utils = require("../../lib/utils");
const { readJSON, rimraf, exists } = require("../../lib/utils");
const helper = require("../support/helper");

describe("test/install/basic.test.js", () => {
	const [tmp, cleanup] = helper.tmp();

	beforeEach(cleanup);
	afterEach(cleanup);

	it("should npminstall with options.pkgs", async () => {
		await npminstall({
			root: tmp,
			pkgs: [
				{ name: "@rstacruz/tap-spec", version: "~4.1.1" },
				{ name: "mocha" },
				{ name: "pedding", version: 1 },
				{ name: "contributors" },
			],
		});
		assert(await utils.isInstallDone(path.join(tmp, "node_modules/mocha")));
	});

	it("should handle @types/escodegen@0.0.2 tgz", async () => {
		await npminstall({ root: tmp, pkgs: [{ name: "@types/escodegen", version: "0.0.2" }] });
		assert(await utils.isInstallDone(path.join(tmp, "node_modules/@types/escodegen")));
		assert(await exists(path.join(tmp, "node_modules/@types/escodegen/package.json")));
		assert(
			require(path.join(tmp, "node_modules/@types/escodegen/package.json")).name ===
				"@types/escodegen"
		);
	});

	it("should npminstall not exists package throw error", async () => {
		try {
			await npminstall({ root: tmp, pkgs: [{ name: "mocha1111" }] });
			throw new Error("should not run this");
		} catch (err) {
			console.log(err.stack);
			assert(/response 404 status/.test(err.message));
		}
	});

	it("should npminstall demo project", async () => {
		const demodir = path.join(__dirname, "../fixtures", "demo");
		await rimraf(path.join(demodir, "node_modules"));

		await npminstall({ root: demodir });
		const pkgfile = path.join(demodir, "node_modules", "koa", "package.json");
		let pkg = JSON.parse(await fs.readFile(pkgfile));
		assert.equal(pkg.name, "koa");

		// install again should be faster
		await npminstall({ root: demodir });
		pkg = JSON.parse(await fs.readFile(pkgfile));
		assert.equal(pkg.name, "koa");
	});

	it("should relink exists link file work", async () => {
		await npminstall({ root: tmp, pkgs: [{ name: "pedding", version: "0" }] });
		const v0 = await readJSON(path.join(tmp, "node_modules", "pedding", "package.json"));
		assert.equal(v0.version[0], "0");

		await npminstall({ root: tmp, pkgs: [{ name: "pedding", version: "1" }] });
		const v1 = await readJSON(path.join(tmp, "node_modules", "pedding", "package.json"));
		assert.equal(v1.version[0], "1");
	});

	it("should request registry when not install from package.json", async () => {
		await npminstall({ root: tmp, pkgs: [{ name: "koa-onerror", version: "1.2.0" }] });

		const v1 = await readJSON(path.join(tmp, "node_modules", "koa-onerror", "package.json"));
		assert.equal(v1.version, "1.2.0");

		await npminstall({ root: tmp, pkgs: [{ name: "koa-onerror", version: "1" }] });

		const v2 = await readJSON(path.join(tmp, "node_modules", "koa-onerror", "package.json"));
		assert.equal(v2.version, "1.3.1");
	});

	it("should install chromedriver work", async () => {
		await npminstall({ root: tmp, pkgs: [{ name: "chromedriver", version: "2.10.0" }] });
	});

	describe("_from, _resolved in package.json", () => {
		const root = helper.fixtures("packageMeta");
		const cleanup = helper.cleanup(root);

		beforeEach(cleanup);
		afterEach(cleanup);

		it("registry、URL 与 Git 来源可从项目状态还原且不改写清单", async () => {
			await npminstall({ root });
			const versionDir = await fs.realpath(path.join(root, "node_modules", "debug"));
			assert.match(
				path.basename(versionDir),
				/^_debug@2\.2\.0\+registry\.[\da-f]{32}@debug$/
			);

			const debugPkg = await readJSON(
				path.join(root, "node_modules", "debug", "package.json")
			);
			assert(!("_from" in debugPkg) && !("_resolved" in debugPkg));
			const origin = await require("../../lib/install_state").origin(
				path.join(root, "node_modules/debug")
			);
			assert.equal(origin.name, "debug");
			assert.equal(origin.version, "2.2.0");
			assert.match(origin.resolved, /debug-2\.2\.0\.tgz$/);

			const peddingDir = path.join(root, "node_modules", "pedding");
			const peddingJSON = await readJSON(path.join(peddingDir, "package.json"));
			assert(!("_from" in peddingJSON) && !("_resolved" in peddingJSON));
			const peddingPkg = await require("../../lib/utils").readInstalled(peddingDir);
			assert.equal(
				peddingPkg._from,
				"pedding@https://registry.npmjs.org/pedding/-/pedding-1.0.0.tgz"
			);
			assert.equal(
				peddingPkg._resolved,
				"https://registry.npmjs.org/pedding/-/pedding-1.0.0.tgz"
			);

			const bytesDir = path.join(root, "node_modules", "bytes");
			const bytesJSON = await readJSON(path.join(bytesDir, "package.json"));
			assert(!("_from" in bytesJSON) && !("_resolved" in bytesJSON));
			const bytesPkg = await require("../../lib/utils").readInstalled(bytesDir);
			assert.equal(bytesPkg._from, "bytes@https://github.com/visionmedia/bytes.js.git");
			assert(
				/git\+ssh:\/\/git@github.com\/visionmedia\/bytes\.js\.git#\w+/.test(
					bytesPkg._resolved
				)
			);
		});
	});
});
