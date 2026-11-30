"use strict";

var ParsingError = require("./parsing-error");
var syntaxes = require("./syntaxes");

var isInteger =
	Number.isInteger ||
	function (value) {
		return typeof value === "number" && Math.floor(value) === value;
	};

/**
 * @param {String} css
 * @param {Object} options
 * @returns {Object} AST
 */
function parser(css, options) {
	if (typeof css !== "string") throw new Error("Please, pass a string to parse");

	var syntax = (options && options.syntax) || "css";

	if (!css) return require("./node/empty-node")(syntax);

	var context = (options && options.context) || "stylesheet";
	var tabSize = options && options.tabSize;
	if (!isInteger(tabSize) || tabSize < 1) tabSize = 1;

	let syntaxParser = typeof syntax === "string" && syntaxes[syntax];

	if (!syntaxParser) {
		let message = 'Syntax "' + syntax + '" is not supported yet, sorry';
		return console.error(message);
	}

	var getTokens = syntaxParser.tokenizer;
	var mark = syntaxParser.mark;
	var parse = syntaxParser.parse;

	var tokens = getTokens(css, tabSize);
	try {
		mark(tokens);
		var ast = parse(tokens, context, !(options && options.recover === false));
		if (ast) return ast;
		throw { line: tokens[0].ln, syntax: syntax };
	} catch (e) {
		if (!e.syntax) throw e;
		var error = new ParsingError(e, css);
		if (e.message) error.message = e.message;
		throw error;
	}
}

module.exports = parser;
