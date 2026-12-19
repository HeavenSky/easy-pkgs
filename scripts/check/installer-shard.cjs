// 将安装器测试文件按稳定顺序分配给 Windows 分片.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const shard = Number(process.env.SHARD);
const files = fs
	.readdirSync("test")
	.sort()
	.flatMap(dir => {
		const base = path.join("test", dir);
		return fs.statSync(base).isDirectory()
			? fs
					.readdirSync(base)
					.filter(file => file.endsWith(".test.js"))
					.sort()
					.map(file => path.join(base, file))
			: [];
	});
const selected = files.filter((_, index) => index % 3 === shard - 1);
if (!Number.isInteger(shard) || shard < 1 || shard > 3 || !selected.length)
	throw new Error("无效或空的测试分片");
const result = spawnSync(process.execPath, ["node_modules/mocha/bin/mocha.js", ...selected], {
	stdio: "inherit",
	timeout: 40 * 60 * 1000,
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
