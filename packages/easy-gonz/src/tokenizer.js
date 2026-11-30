"use strict";

function newlineLength(source, index) {
	var character = source.charAt(index);
	if (character === "\r") return source.charAt(index + 1) === "\n" ? 2 : 1;
	return character === "\n" || character === "\f" ? 1 : 0;
}

function skipEscape(source, index) {
	var end = index + 1;
	while (end < index + 7 && /[0-9a-f]/i.test(source.charAt(end))) end++;
	if (end === index + 1) return end + Math.max(0, newlineLength(source, end) - 1);

	var newline = newlineLength(source, end);
	if (newline) return end + newline - 1;
	var next = source.charAt(end);
	return next === " " || next === "\t" ? end : end - 1;
}

function isDecimalDigit(character) {
	return character >= "0" && character <= "9";
}

function createTokenWriter(tokens, tabSize) {
	var tabWidth = tabSize > 1 ? Number(tabSize) : 1;
	var line = 1;
	var column = 1;

	return function pushToken(type, value) {
		var token = { tn: tokens.length, ln: line, col: column, type: type, value: value };
		var endColumn = column;
		var endLine = line;

		for (var i = 0; i < value.length; i++) {
			var newline = newlineLength(value, i);
			endLine = line;
			if (newline) {
				endColumn = column;
				i += newline - 1;
				line++;
				column = 1;
			} else {
				column += value.charAt(i) === "\t" ? tabWidth : 1;
				endColumn = column - 1;
			}
		}

		token.endLine = endLine;
		token.endColumn = endColumn;
		tokens.push(token);
		return token;
	};
}

module.exports = {
	createTokenWriter: createTokenWriter,
	isDecimalDigit: isDecimalDigit,
	newlineLength: newlineLength,
	skipEscape: skipEscape,
};
