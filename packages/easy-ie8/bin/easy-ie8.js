#!/usr/bin/env node
// 把本地 ES5 文件、管道或源码转换为 IE8 兼容写法, 输出到标准输出或覆盖指定文件.
//
// Usage:
//   easy-ie8 [选项] <本地路径>
//   easy-ie8 [选项] [-]
//   easy-ie8 [选项] -c <源码>
//   easy-ie8 -h
//
// 选项:
//   -c, --code       直接传入源码, 不能同时指定文件或 -
//   -                从标准输入读取, 管道输入可省略 -
//   --module-marker  允许将简单 __esModule 标记改为赋值, 属性将可枚举
//   --snapshot       允许将静态重新导出的 getter 改为一次性取值, 不再实时更新
//   -o, --output     检查通过后写入或覆盖普通文件, 可与输入同路径. 省略时写到标准输出
//   -h, --help       显示帮助
//
// 输入与输出:
//   输入为 UTF-8 编码的 ES5 普通脚本, 最大 8 MiB. 不下载、不执行、不压缩.
//   诊断写到标准错误, 失败时退出码非 0. 通过语法检查不代表 API 可用.
//
// Examples:
//   easy-ie8 input.js -o output.ie8.js
//   cat vendor.js | easy-ie8 --module-marker
//   easy-ie8 --snapshot - < router.js
//   easy-ie8 -c 'obj.default;'

"use strict";
const { readFileSync } = require("node:fs");
const { parseArgs } = require("@pkgjs/parseargs");
const { convert } = require("../src/index.js");

function usage() {
	const lines = [];
	for (const line of readFileSync(process.argv[1], "utf8").split("\n").slice(1)) {
		if (!line.startsWith("//")) break;
		lines.push(line.replace(/^\/\/ ?/, ""));
	}
	console.log(lines.join("\n"));
}

async function main() {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			help: { type: "boolean", short: "h" },
			code: { type: "string", short: "c" },
			output: { type: "string", short: "o" },
			"module-marker": { type: "boolean" },
			snapshot: { type: "boolean" },
		},
	});
	if (values.help) return usage();
	if (positionals.length > 1 || (values.code !== undefined && positionals.length)) {
		throw new Error("本地路径、标准输入和 --code 只能选一个");
	}
	let input = positionals[0];
	if (values.code !== undefined) input = { code: values.code };
	if (input === undefined && process.stdin.isTTY) return usage();
	if (input === "-" || input === undefined) input = process.stdin;

	let warnings = 0;
	const code = await convert(input, {
		filename: input === process.stdin ? "<stdin>" : undefined,
		output: values.output,
		moduleMarker: values["module-marker"],
		snapshot: values.snapshot,
		onWarning({ line, column, message }) {
			if (++warnings <= 3) console.error(line + ":" + column + ": " + message);
		},
	});
	if (!code && process.argv.length === 2) return usage();
	if (warnings)
		console.error("保留了 " + warnings + " 处属性定义, 请核实目标对象是否受 IE8 支持.");
	if (!values.output) process.stdout.write(code);
}

main().catch(err => {
	console.error("easy-ie8: " + err.message);
	process.exitCode = 1;
});
