"use strict";

const assert = require("node:assert");
const fs = require("node:fs/promises");
const path = require("node:path");
const coffee = require("coffee");
const helper = require("../support/helper");

describe("test/cli/uninstall-global.test.js", () => {
	const [tmp, cleanup] = helper.tmp();

	beforeEach(cleanup);
	afterEach(cleanup);

	it("should uninstall with global and prefix", async () => {
		await coffee
			.fork(helper.npminstall, [`--prefix=${tmp}`, "-g", "mocha@11"])
			.debug()
			.expect("stdout", /All packages installed/)
			.expect("code", 0)
			.end();

		if (process.platform === "win32") {
			await coffee
				.fork(require.resolve("../../bin/x"), [
					"uninstall",
					`--prefix=${tmp}`,
					"-g",
					"mocha",
				])
				.debug()
				.expect("stdout", /- mocha@\d+\.\d+\.\d+/)
				.expect("code", 0)
				.end();
		} else {
			await coffee
				.fork(require.resolve("../../bin/x"), [
					"uninstall",
					`--prefix=${tmp}`,
					"-g",
					"mocha",
				])
				.debug()
				.expect(
					"stdout",
					/- mocha@\d+\.\d+\.\d+ \.[/\\]test[/\\]fixtures[/\\]\.tmp_[\w-]+[/\\]lib[/\\]node_modules[/\\]mocha/
				)
				.expect(
					"stdout",
					/- mocha@\d+\.\d+\.\d+ \.[/\\]test[/\\]fixtures[/\\]\.tmp_[\w-]+[/\\]bin[/\\]mocha/
				)
				.expect(
					"stdout",
					/- mocha@\d+\.\d+\.\d+ \.[/\\]test[/\\]fixtures[/\\]\.tmp_[\w-]+[/\\]bin[/\\]_mocha/
				)
				.expect("code", 0)
				.end();
		}
	});

	it("should remove all bin shims with global uninstall", async () => {
		await coffee
			.fork(helper.npminstall, [`--prefix=${tmp}`, "-g", "mocha@11"])
			.debug()
			.expect("code", 0)
			.end();

		const binDir = process.platform === "win32" ? tmp : path.join(tmp, "bin");
		if (process.platform !== "win32") {
			const names = await fs.readdir(binDir);
			assert(!names.some(name => /\.(cmd|ps1)$/i.test(name)), names.join(","));
		}
		// 模拟确实指向正被卸载的包的旧版 shim，并保留另一个包的同名入口。
		for (const name of ["mocha.cmd", "mocha.ps1", "_mocha.cmd", "_mocha.ps1"]) {
			const target =
				process.platform === "win32"
					? path.join(tmp, "node_modules/mocha/bin/mocha.js")
					: path.join(tmp, "lib/node_modules/mocha/bin/mocha.js");
			await fs.writeFile(path.join(binDir, name), `node "${target}"\n`);
		}
		const otherShim = path.join(binDir, "mocha.other");
		await fs.writeFile(otherShim, "node ../node_modules/other/bin/cli.js\n");

		await coffee
			.fork(require.resolve("../../bin/x"), ["uninstall", `--prefix=${tmp}`, "-g", "mocha"])
			.debug()
			.expect("code", 0)
			.end();

		const names = await fs.readdir(binDir);
		assert.deepEqual(
			names.filter(name => /^_?mocha(\.|$)/i.test(name)),
			["mocha.other"]
		);
	});
});
