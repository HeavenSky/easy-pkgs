const coffee = require("coffee");
const path = require("node:path");
const assert = require("node:assert");
const fs = require("node:fs/promises");
const { createResolver } = require("../../lib/lockfile_resolver");
const npa = require("npm-package-arg");
const helper = require("../support/helper");

describe("test/lockfile/package-lock.test.js", () => {
	const cwd = helper.fixtures("lockfile");
	const lockfile = require(path.join(cwd, "package-lock.json"));
	const cleanup = helper.cleanup(cwd);

	beforeEach(cleanup);
	afterEach(cleanup);

	// the Windows path sucks, shamefully skip these tests
	if (process.platform !== "win32") {
		it("should install successfully", async () => {
			await coffee
				.fork(
					helper.npminstall,
					["--from-package-lock", path.join(cwd, "package-lock.json")],
					{ cwd }
				)
				.debug()
				.expect("code", 0)
				.notExpect(
					"stdout",
					"TypeError: Cannot read properties of undefined (reading 'ignoreOptionalDependencies')"
				)
				.end();
			assert.equal(
				(await helper.readJSON(path.join(cwd, "node_modules/lodash.has3/package.json")))
					.version,
				"3.2.1"
			);
			assert.equal(
				(await helper.readJSON(path.join(cwd, "node_modules/lodash.has/package.json")))
					.version,
				"4.0.0"
			);
		});

		it("should resolve aliased declarations by their npm lockfile path", () => {
			const resolve = createResolver(lockfile);
			const alias = resolve("", "lodash.has3", npa("lodash.has@3"));
			assert.equal(alias.pkgPath, "node_modules/lodash.has3");
			assert.equal(alias.manifest.version, "3.2.1");
		});
	}

	if (process.platform !== "win32") {
		// npm-shrinkwrap.json 与 package-lock.json 格式相同; 全局 gitignore 常忽略 npm-*.json, 用例里临时复制而不放 fixture
		it("should install from an npm-shrinkwrap.json", async () => {
			const shrinkwrap = path.join(cwd, "npm-shrinkwrap.json");
			await fs.copyFile(path.join(cwd, "package-lock.json"), shrinkwrap);
			try {
				await coffee
					.fork(helper.npminstall, ["--from-package-lock", shrinkwrap], { cwd })
					.debug()
					.expect("code", 0)
					.end();
				assert.equal(
					(await helper.readJSON(path.join(cwd, "node_modules/lodash.has/package.json")))
						.version,
					"4.0.0"
				);
			} finally {
				await fs.rm(shrinkwrap, { force: true });
			}
		});
	}

	it("should reject a lockfileVersion 1 lockfile and suggest npm 7 or later", () => {
		assert.throws(
			() => createResolver({ lockfileVersion: 1, dependencies: {} }),
			/lockfileVersion 1 is not supported, regenerate it with npm 7 or later/
		);
	});

	it("should keep location-specific versions for identical declarations", () => {
		const entry = version => ({
			version,
			resolved: `https://registry.example.test/widget-${version}.tgz`,
			integrity: "sha512-AAAA",
		});
		const resolve = createResolver({
			lockfileVersion: 3,
			packages: {
				"": {},
				"node_modules/one": { dependencies: { widget: "^1" } },
				"node_modules/two": { dependencies: { widget: "^1" } },
				"node_modules/one/node_modules/widget": entry("1.0.0"),
				"node_modules/widget": entry("1.1.0"),
			},
		});
		const spec = npa("widget@^1");
		assert.equal(resolve("node_modules/one", "widget", spec).manifest.version, "1.0.0");
		assert.equal(resolve("node_modules/two", "widget", spec).manifest.version, "1.1.0");
		assert.throws(() => resolve("", "widget", spec), /no supported package-lock.json entry/);
		assert.throws(
			() => createResolver({ lockfileVersion: 3 }),
			/must contain a packages object/
		);
	});

	it("should fail when the lockfile can not be loaded", async () => {
		await coffee
			.fork(helper.npminstall, ["--from-package-lock", path.join(cwd, "missing-lock.json")], {
				cwd,
			})
			.debug()
			.expect("code", 1)
			.expect("stderr", /load lockfile from .*missing-lock\.json error/)
			.end();
	});
});
