"use strict";

const assert = require("assert");
const path = require("path");
const npminstall = require("../support/npminstall");
const helper = require("../support/helper");
const { existsSync } = require("../../lib/utils");

describe("test/resolution/package-versions.test.js", () => {
	const root = helper.fixtures("package-versions");
	const cleanup = helper.cleanup(root);

	beforeEach(cleanup);
	afterEach(cleanup);

	it("should not record package version when not installRoot", async () => {
		await npminstall({ root, pkgs: [{ name: "koa", version: "latest" }] });
		assert(!existsSync(path.join(root, "node_modules/.package_versions.json")));
		assert(existsSync(path.join(root, "node_modules/koa")));
	});

	it("should record package version when installRoot", async () => {
		await npminstall({ root, pkgs: [] });
		const packageVersions = await helper.readJSON(
			path.join(root, "node_modules/.package_versions.json")
		);
		assert(packageVersions.debug.length === 1);
		const debugPackage = await helper.readJSON(
			path.join(root, "node_modules/debug/package.json")
		);
		assert(debugPackage.version === packageVersions.debug[0]);
	});
});
