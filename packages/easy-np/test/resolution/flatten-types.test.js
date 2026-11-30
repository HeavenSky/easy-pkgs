const coffee = require("coffee");
const path = require("node:path");
const assert = require("node:assert");
const fs = require("node:fs/promises");
const helper = require("../support/helper");

describe("test/resolution/flatten-types.test.js", () => {
	const tmp = helper.fixtures("types");
	const cleanup = helper.cleanup(tmp);

	async function getPkg(subPath) {
		return JSON.parse(
			await fs.readFile(
				subPath.startsWith("node_modules/.np/")
					? helper.registryStorePath(
							path.join(tmp, "node_modules"),
							subPath.slice("node_modules/.np/".length)
						)
					: path.join(tmp, subPath)
			)
		);
	}

	beforeEach(cleanup);

	it("should flatten when name starts with @types/", async () => {
		await coffee.fork(helper.npminstall, [], { cwd: tmp }).debug().expect("code", 0).end();
		let pkg = await getPkg("node_modules/@types/react/package.json");
		assert(pkg.version === "0.14.57");
		pkg = await getPkg("node_modules/@types/react-dom/package.json");
		assert(pkg.version === "0.14.23");
		pkg = await getPkg(
			"node_modules/.np/@types+react-dom@0.14.23/node_modules/@types/react/package.json"
		);
		assert(pkg.version === "0.14.57");
	});
});
