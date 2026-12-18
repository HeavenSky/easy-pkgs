// 读取两个安装器共用的用户配置, 值中的等号原样保留.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

module.exports = () => {
	const file = path.join(os.homedir(), ".nprc");
	const values = new Map();
	if (fs.existsSync(file)) {
		for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
			const at = line.indexOf("=");
			if (at < 1) continue;
			const value = line.slice(at + 1);
			values.set(
				line.slice(0, at),
				value === "true" ? true : value === "false" ? false : value
			);
		}
	}
	return { get: key => values.get(key) };
};
