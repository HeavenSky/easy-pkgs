// 可重复生成的项目记录内容不变时不重新写入.
"use strict";
const fs = require("node:fs");

exports.writeChanged = (file, content) => {
	try {
		const stat = fs.lstatSync(file);
		if (!stat.isFile()) throw new Error("Expected a regular installer report");
		if (stat.size === Buffer.byteLength(content) && fs.readFileSync(file, "utf8") === content)
			return;
	} catch (err) {
		if (err.code !== "ENOENT") throw err;
	}
	fs.writeFileSync(file, content);
};

exports.readJSON = async file => {
	try {
		return JSON.parse((await fs.promises.readFile(file, "utf8")).trim());
	} catch (err) {
		if (err.code === "ENOENT" || err.code === "ENOTDIR") return {};
		if (err instanceof SyntaxError) err.message += " (file: " + file + ")";
		throw err;
	}
};
