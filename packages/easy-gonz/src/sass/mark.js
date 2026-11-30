"use strict";

var TokenType = require("../token-types");
var marker = require("../mark");
var join = require("./join");

function markBlocks(tokens) {
	var blocks = [{ indent: 0, start: -1 }];
	var blankStart = -1;
	var i = 0;

	while (i < tokens.length) {
		var lineStart = i;
		var indent = 0;
		while (
			i < tokens.length &&
			(tokens[i].type === TokenType.Space || tokens[i].type === TokenType.Tab)
		) {
			indent += tokens[i].value.length;
			i++;
		}

		var first = i;
		while (i < tokens.length && tokens[i].type !== TokenType.Newline) i++;
		if (i === first) {
			if (blankStart === -1) blankStart = lineStart;
		} else {
			var boundary = blankStart === -1 ? lineStart : blankStart;
			var block = blocks[blocks.length - 1];

			if (indent > block.indent) {
				blocks.push({ indent: indent, start: boundary });
			} else {
				while (indent < block.indent) {
					tokens[block.start].block_end = boundary - 1;
					blocks.pop();
					block = blocks[blocks.length - 1];
				}

				if (indent !== block.indent) {
					throw {
						line: tokens[first].ln,
						syntax: "sass",
						message: "Inconsistent indentation on line #" + tokens[first].ln,
					};
				}
			}

			blankStart = -1;
		}

		i++;
	}

	for (var level = 1; level < blocks.length; level++) {
		tokens[blocks[level].start].block_end = tokens.length - 1;
	}
}

module.exports = function mark(tokens) {
	join(tokens);
	marker.markBrackets(tokens);
	marker.markWhitespace(tokens, true);
	markBlocks(tokens);
};
