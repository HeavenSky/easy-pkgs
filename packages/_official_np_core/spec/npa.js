// 解析依赖请求并保留嵌套依赖路径.
"use strict";

const util = require("node:util");
const originalNpa = require("npm-package-arg");

const { assertDeclaration } = require("../lock/lock_url");

module.exports = function npa(arg, { where, nested } = {}) {
	assertDeclaration(arg);
	try {
		return originalNpa(arg, where);
	} catch (error) {
		const { code, message } = error;

		let depsPath = "";
		if (nested) {
			depsPath = util.format(" package: %s", nested.showPath(arg));
		}

		const newError = new Error(util.format("%s%s", message, depsPath));
		newError.code = code;
		throw newError;
	}
};
