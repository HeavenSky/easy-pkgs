// 对构建产物验证标准输入、lint 退出码和两种模块入口.
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import Comb from "easy-comb";

const cli = "bin/csscomb.js";
const input = "a{color:#FFF;top:0}";
const options = { encoding: "utf8", timeout: 5000 };
const output = execFileSync(process.execPath, [cli, "-"], { ...options, input });
assert.match(output, /#fff/);

const fixture = "test/core/process-directory/fixture/a.css";
const lint = spawnSync(process.execPath, [cli, "--lint", fixture], options);
if (lint.error) throw lint.error;
assert([0, 1].includes(lint.status), lint.stderr);

const require = createRequire(import.meta.url);
for (const Formatter of [Comb, require("easy-comb").default]) {
	assert.match(await new Formatter("csscomb").processString("a{color:#FFF}"), /#fff/);
}
