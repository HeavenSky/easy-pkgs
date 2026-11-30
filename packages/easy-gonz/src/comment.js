"use strict";

var closures = new WeakMap();

function setClosed(node, closed) {
	closures.set(node, closed);
	return node;
}

/**
 * 未闭合注释最后一个字符的位置
 * @param {string} content 去掉 `/*` 后的注释内容
 * @param {number} line `/*` 所在行
 * @param {number} column `/*` 所在列
 * @returns {!Array} [line, column]
 */
function unclosedEnd(content, line, column) {
	var lines = ("/*" + content).split("\n");
	var n = lines.length;

	// 以换行结尾: 最后一个字符是该换行, 位于倒数第二行行尾之后
	if (n > 1 && lines[n - 1] === "") {
		return [line + n - 2, (n === 2 ? column - 1 : 0) + lines[n - 2].length + 1];
	}

	return [line + n - 1, (n === 1 ? column - 1 : 0) + lines[n - 1].length];
}

/**
 * 注释节点是否未闭合; 缺少位置信息(例: 手工创建的节点)时按闭合处理
 * @param {!Object} node multilineComment 节点
 * @returns {boolean}
 */
function isUnclosed(node, syntax) {
	if (closures.has(node)) return !closures.get(node);
	if (!node.start || !node.end || typeof node.content !== "string") return false;
	if (typeof node.start.column !== "number" || typeof node.end.column !== "number") return false;

	if (syntax === "sass") {
		var lines = node.content.split("\n");
		if (lines.length > 1) return lines[lines.length - 1].length >= node.end.column;
		return node.content.length + 4 !== node.end.column - node.start.column + 1;
	}

	var end = unclosedEnd(node.content, node.start.line, node.start.column);

	return node.end.line === end[0] && node.end.column === end[1];
}

module.exports = { setClosed: setClosed, isUnclosed: isUnclosed };
