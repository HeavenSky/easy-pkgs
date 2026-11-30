"use strict";

function tokenEnd(token) {
	return [token.endLine, token.endColumn];
}

function appendNodes(content, nodes) {
	if (!Array.isArray(nodes)) {
		content.push(nodes);
		return;
	}
	for (var i = 0; i < nodes.length; i++) content.push(nodes[i]);
}

function checkGroup(tokens, index, openingType, checkContent) {
	var token = tokens[index];
	if (!token || token.type !== openingType || token.right === undefined) return 0;

	var first = index + 1;
	token.groupRaw = first < token.right && first + checkContent(first) !== token.right;
	return token.right - index + 1;
}

module.exports = { tokenEnd: tokenEnd, appendNodes: appendNodes, checkGroup: checkGroup };
