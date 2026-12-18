// 扁平布局: 按实例目录定位状态, 作用域包的末段也属于实例键.
"use strict";
const path = require("node:path");

const PACKAGES_DIR = ".npd";
exports.PACKAGES_DIR = PACKAGES_DIR;

function locate(realRoot) {
	for (let dir = realRoot; path.dirname(dir) !== dir; dir = path.dirname(dir)) {
		const store = path.dirname(dir);
		const base = path.basename(store);
		if (base !== PACKAGES_DIR && !/^\..+_npd$/.test(base)) continue;
		const entry = path.basename(dir);
		if (!entry.startsWith("_")) return null;
		return { store, key: path.relative(store, realRoot).split(path.sep).join("/") };
	}
	return null;
}

Object.assign(exports, require("./_core/store/state").create(locate));
