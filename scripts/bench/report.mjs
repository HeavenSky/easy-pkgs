// 汇总安装器基准, Linux 要求跨卷样本确实落在另一块卷上.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = name => JSON.parse(readFileSync(`results/${name}.json`, "utf8"));
if (process.env.RUNNER_OS === "Linux") assert.ok(read("cross").crossVolume);
for (const name of ["paired", "project"]) console.table(read(name).summary);
const store = read("store");
for (const size of ["many", "large"]) {
	const row = store[size];
	console.log(size, row.medianMs, row.cloneError || "clone supported");
}
