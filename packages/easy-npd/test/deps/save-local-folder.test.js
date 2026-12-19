"use strict";

const assert = require("assert");
const path = require("path");
const fs = require("fs/promises");
const coffee = require("coffee");
const helper = require("../support/helper");
const { exists } = require("../../lib/utils");

describe("test/deps/save-local-folder.test.js", () => {
	const [root, cleanup] = helper.tmp();
	const demo = helper.fixtures("demo-install-save-folder");

	beforeEach(cleanup);
	afterEach(cleanup);

	for (const [field, args, version] of [
		["dependencies", [], "^1.0.0"],
		["devDependencies", ["--write=dev"], "^1.0.0"],
		["clientDependencies", ["--write=client"], "^1.0.0"],
		["buildDependencies", ["--write=build", "--write-exact"], "1.0.0"],
		["isomorphicDependencies", ["--write=isomorphic"], "^1.0.0"],
	]) {
		it(`本地目录安装到 ${field} 并保存版本 ${version}`, async () => {
			await coffee
				.fork(helper.npminstall, [...args, demo], { cwd: root })
				.expect("code", 0)
				.end();
			const pkg = JSON.parse(await fs.readFile(path.join(root, "package.json")));
			assert.strictEqual(pkg[field].demo, version);
			assert(await exists(path.join(root, "node_modules/demo")));
		});
	}
});
