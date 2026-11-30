"use strict";

var TokenType = require("./token-types");

function markWhitespace(tokens, splitLines) {
	var start = -1;

	for (var i = 0; i < tokens.length; i++) {
		var token = tokens[i];
		var type = token.type;
		var space =
			type === TokenType.Space || type === TokenType.Tab || type === TokenType.Newline;
		if (space) token.ws = true;

		if (space && !(splitLines && (type === TokenType.Newline || token.joined))) {
			if (start === -1) start = i;
		} else {
			if (start !== -1) tokens[start].ws_last = i - 1;
			start = -1;
			if (space) token.ws_last = i;
		}
	}

	if (start !== -1) tokens[start].ws_last = tokens.length - 1;
}

function markBrackets(tokens) {
	var parentheses = [];
	var squareBrackets = [];
	var curlyBrackets = [];

	for (var i = 0; i < tokens.length; i++) {
		var token = tokens[i];
		var stack;
		switch (token.type) {
			case TokenType.LeftParenthesis:
				parentheses.push(i);
				continue;
			case TokenType.LeftSquareBracket:
				squareBrackets.push(i);
				continue;
			case TokenType.LeftCurlyBracket:
				curlyBrackets.push(i);
				continue;
			case TokenType.RightParenthesis:
				stack = parentheses;
				break;
			case TokenType.RightSquareBracket:
				stack = squareBrackets;
				break;
			case TokenType.RightCurlyBracket:
				stack = curlyBrackets;
				break;
			default:
				continue;
		}

		if (stack.length) {
			token.left = stack.pop();
			tokens[token.left].right = i;
		}
	}
}

function mark(tokens) {
	markBrackets(tokens);
	markWhitespace(tokens, false);
}

module.exports = { mark: mark, markBrackets: markBrackets, markWhitespace: markWhitespace };
