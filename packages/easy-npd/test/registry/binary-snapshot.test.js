"use strict";

const assert = require("assert");
const path = require("path");
const fs = require("fs/promises");
const helper = require("../support/helper");

describe("二进制镜像", () => {
	const [dir, cleanup] = helper.tmp();
	beforeEach(cleanup);
	afterEach(cleanup);

	it("只改写私有实例内的镜像文件, 不生成重试快照或使用包内伪造快照", async () => {
		const binary = require("../../lib/_core/store/binary");
		const pkg = {
			name: "sample",
			version: "1.0.0",
			dist: { tarball: "https://example.org/pkg" },
		};
		const root = path.join(dir, ".npd", "_sample@1.0.0@sample");
		await fs.mkdir(path.join(root, "lib"), { recursive: true });
		const file = path.join(root, "lib/install.js");
		const outside = path.join(root, "../outside");
		await fs.writeFile(file, "official");
		await fs.writeFile(outside, "official");
		await fs.writeFile(path.join(root, "package.json"), JSON.stringify(pkg));
		const options = {
			mirror: { binaryOrder: ["mirror"], binaryPackages: new Map() },
			binaryMirrors: {
				sample: {
					replaceHostFiles: ["lib/install.js", "../outside"],
					replaceHostMap: { official: "mirror" },
				},
			},
			console,
		};
		await fs.writeFile(path.join(root, ".npd-binary-snapshot.json"), "invalid");
		assert.equal(await binary.prepare(pkg, root, options), null);
		assert.equal(await fs.readFile(file, "utf8"), "mirror");
		assert.equal(await fs.readFile(outside, "utf8"), "official");
		assert.equal(
			await fs.readFile(path.join(root, ".npd-binary-snapshot.json"), "utf8"),
			"invalid"
		);
		assert.equal(
			await fs.readFile(path.join(root, "package.json"), "utf8"),
			JSON.stringify(pkg)
		);
	});
});
