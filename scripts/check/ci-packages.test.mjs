// 验证自动选择与手动全量的范围.
import assert from "node:assert/strict";
import { test } from "node:test";
import { plan } from "./ci-packages.mjs";

test("混合提交排除文档和根文件, 只跑有代码改动的包", () => {
	const result = plan({
		files: [
			"packages/easy-ie8/src/index.js",
			"packages/easy-np/zh/README.md",
			"packages/easy-gonz/docs/demo.js",
			"packages/easy-comb/LICENSE",
			"pnpm-lock.yaml",
		],
	});
	assert.deepEqual(
		result.generic.map(p => p.name),
		["easy-ie8"]
	);
	assert.deepEqual(result.installers, []);
	assert.deepEqual(result.generic[0].compat, ["14.19.3", "16.0.0", "24"]);
	assert.deepEqual(result.official, []);
	assert.deepEqual(result.gonz, []);
});

test("安装器按目录隔离, 共享核心覆盖两包, Windows 不引入额外版本", () => {
	const one = plan({ files: ["packages/easy-np/package.json"] });
	assert.deepEqual(one.installers, ["easy-np"]);
	assert.equal(one.linux.length, 3);
	assert.equal(one.linux[0], "14.19.3");
	assert.equal(one.linux[2], "24.x");
	assert.ok(["16.x", "18.x", "22.x"].includes(one.linux[1]));
	assert.deepEqual(
		one.windows,
		one.linux.filter(v => ["22.x", "24.x"].includes(v))
	);
	const both = plan({ files: ["packages/_official_np_core/store/raw.js"] });
	assert.deepEqual(both.installers, ["easy-np", "easy-npd"]);
});

test("共享语料触发两包抽样, 手动单包或全仓恢复完整版本", () => {
	const result = plan({ files: ["packages/_official_style_suites/suites.json"] });
	assert.deepEqual(result.official, ["easy-comb", "easy-gonz"]);
	assert.match(result.gonz[0], /^6 (8|10|12|14|16|18|20) 22$/);
	const comb = result.generic.find(p => p.name === "easy-comb");
	assert.equal(comb.compat.length, 3);
	assert.equal(comb.compat[0], "14.19.3");
	assert.equal(comb.compat[2], "20");
	const one = plan({ target: "easy-gonz" });
	assert.deepEqual(one.official, ["easy-gonz"]);
	assert.equal(one.gonz.length, 3);
	assert.deepEqual(one.installers, []);
	const all = plan({ target: "all" });
	assert.equal(all.generic.find(p => p.name === "easy-comb").compat.length, 7);
	assert.equal(all.linux.length, 5);
	assert.equal(all.windows.length, 2);
	assert.throws(() => plan({ target: "missing" }), /未找到目标包/);
});
