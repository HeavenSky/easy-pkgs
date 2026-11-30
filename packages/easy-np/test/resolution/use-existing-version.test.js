const coffee = require("coffee");
const path = require("node:path");
const assert = require("node:assert");
const helper = require("../support/helper");

describe("test/resolution/use-existing-version.test.js", () => {
	const cwd = helper.fixtures("try-to-use-one-version");
	const cleanup = helper.cleanup(cwd);

	beforeEach(cleanup);
	afterEach(cleanup);

	it("should replace tarball url to other", async () => {
		await coffee
			.fork(helper.npminstall, ["--detail"], { cwd })
			.debug()
			.expect("code", 0)
			.expect("stdout", /All packages installed/)
			.end();
		let pkg = require(path.join(cwd, "node_modules/@types/react-dom/package.json"));
		pkg = require(
			helper.registryStorePath(
				path.join(cwd, "node_modules"),
				`@types+react-dom@${pkg.version}/node_modules/@types/react/package.json`
			)
		);
		assert(pkg.version === "15.0.4");
	});
});
