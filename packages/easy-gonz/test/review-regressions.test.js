"use strict";

var assert = require("node:assert/strict");
var test = require("node:test").test;
var gonzales = require("..");

function parsingError(syntax, line) {
	return function (error) {
		return error.name === "Parsing error" && error.syntax === syntax && error.line === line;
	};
}

function nodesOfType(ast, type) {
	var nodes = [];
	ast.traverseByType(type, node => nodes.push(node));
	return nodes;
}

["css", "less", "scss", "sass"].forEach(function (syntax) {
	test(syntax + " preserves complete bracket groups", function () {
		[
			["brackets", "[", "]"],
			["parentheses", "(", ")"],
		].forEach(function ([context, open, close]) {
			var source = open + "a;b" + close;
			var options = { syntax, context };
			var node = gonzales.parse(source, options);
			assert.equal(node.toString(), source);
			assert.equal(node.first("raw").content, "a;b");
			assert.deepEqual(node.end, { line: 1, column: 5 });
			assert.throws(() => gonzales.parse(open + "foo", options), parsingError(syntax, 1));
		});

		var nested = "[1,[2;3],4]";
		var node = gonzales.parse(nested, { syntax, context: "brackets" });
		assert.equal(node.toString(), nested);
		assert.equal(node.first("brackets").first("raw").content, "2;3");
	});

	test(syntax + " retains multiline comment delimiters after editing", function () {
		var options = { syntax };
		var closed = gonzales.parse("/* old */", options).first("multilineComment");
		closed.content = "xy";
		assert.equal(closed.toString(), "/*xy*/");

		var open = gonzales.parse("/* old", options).first("multilineComment");
		open.content = "new";
		assert.equal(open.toString(), "/*new");

		var handMade = gonzales.createNode({ type: "multilineComment", syntax, content: "new" });
		assert.equal(handMade.toString(), "/*new*/");

		var legacy = gonzales.createNode({
			type: "multilineComment",
			syntax,
			content: "old",
			start: { line: 1, column: 1 },
			end: { line: 1, column: 5 },
		});
		assert.equal(legacy.toString(), "/*old");
	});

	test(syntax + " keeps URL spelling and comment-like path characters", function () {
		var address = "https://example.test/a/*b";
		var url = "UrL(" + address + ")";
		var source =
			syntax === "sass" ? "a\n  background: " + url + "\n" : "a{background: " + url + "}";
		var ast = gonzales.parse(source, { syntax });
		assert.equal(ast.toString(), source);
		var nodes = nodesOfType(ast, "uri");
		assert.equal(nodes.length, 1);
		assert.equal(nodes[0].first("raw").content, address);
		assert.equal(nodes[0].toString(), url);
		assert.equal(nodesOfType(ast, "multilineComment").length, 0);

		var quoted = "URL(/* note */'https://example.test/x'/* note */)";
		var uri = gonzales.parse(quoted, { syntax, context: "uri" });
		assert.equal(uri.toString(), quoted);
		assert.equal(uri.first("string").content, "'https://example.test/x'");
	});

	test(syntax + " computes coordinates across CRLF, strings and expanded tabs", function () {
		var body =
			'\t\tcontent: "a\\\r\nb"' + (syntax === "sass" ? "" : ";") + "\r\n\t\tcolor: red\r\n";
		var source = syntax === "sass" ? "a\r\n" + body : "a{\r\n" + body + "}";
		var ast = gonzales.parse(source, { syntax, tabSize: 4 });
		assert.equal(ast.toString(), source);
		var string = nodesOfType(ast, "string")[0];
		assert.deepEqual(string.start, { line: 2, column: 18 });
		assert.deepEqual(string.end, { line: 3, column: 2 });
		var properties = nodesOfType(ast, "property");
		assert.deepEqual(properties[1].start, { line: 4, column: 9 });
		var space = nodesOfType(ast, "space").find(node => node.content.endsWith("\t\t"));
		assert.deepEqual(space.end, { line: 2, column: 8 });
	});

	test(syntax + " consumes one whitespace delimiter in a hex escape", function () {
		[" ", "\t", "\n", "\r", "\r\n", "\f"].forEach(function (whitespace) {
			var ident = "foo\\000020" + whitespace + "bar";
			var ast = gonzales.parse("." + ident, { syntax, context: "selector" });
			assert.equal(ast.toString(), "." + ident);
			assert.equal(ast.length, 1);
			assert.equal(ast.first("class").first("ident").content, ident);
		});
		var selector = gonzales.parse(".\\31  b", { syntax, context: "selector" });
		assert.equal(selector.first("class").first("ident").content, "\\31 ");
		assert.equal(selector.last("typeSelector").first("ident").content, "b");
	});

	test(syntax + " reports failed fragment matches and invalid contexts", function () {
		assert.throws(
			() => gonzales.parse("bold", { syntax, context: "number" }),
			parsingError(syntax, 1)
		);
		assert.throws(
			() => gonzales.parse("bold", { syntax, context: "toString" }),
			function (error) {
				return parsingError(syntax, 1)(error) && /Unsupported context/.test(error.message);
			}
		);
		assert.equal(gonzales.parse("1", { syntax, context: "number" }).toString(), "1");
		assert.deepEqual(gonzales.parse("", { syntax }).start, [0, 0]);
	});

	test(syntax + " stringifies custom node types as plain content", function () {
		var node = gonzales.createNode({ type: "toString", syntax, content: "sample" });
		assert.equal(node.toString(), "sample");
	});
});

test("preserves a square group in a full CSS custom property", function () {
	var source = "a{--x: [a;b]; z:1;}";
	[true, false].forEach(function (recover) {
		var ast = gonzales.parse(source, { recover });
		assert.equal(ast.toString(), source);
		assert.equal(nodesOfType(ast, "brackets")[0].first("raw").content, "a;b");
		assert.equal(nodesOfType(ast, "declaration").length, 2);
	});
});

test("counts CRLF once in strict diagnostics and retains standalone CR", function () {
	["css", "less"].forEach(function (syntax) {
		var malformed = "a {\r\n  b: c;\r\n  x y z;\r\n}";
		assert.throws(
			() => gonzales.parse(malformed, { syntax, recover: false }),
			parsingError(syntax, 3)
		);
	});
	var source = "a{\rb:c;\rd:e;\r}";
	var ast = gonzales.parse(source, { syntax: "scss" });
	assert.equal(ast.toString(), source);
	assert.equal(nodesOfType(ast, "declaration")[1].start.line, 3);
});

test("indented Sass comments respect CR, CRLF and form feed", function () {
	["\r", "\r\n", "\f"].forEach(function (newline) {
		[
			["/*", "multilineComment"],
			["//", "singlelineComment"],
		].forEach(function ([opener, type]) {
			var source = ["a", "  " + opener + " note", "    detail", "  color: red", ""].join(
				newline
			);
			var ast = gonzales.parse(source, { syntax: "sass" });
			assert.equal(ast.toString(), source);
			assert.equal(nodesOfType(ast, type)[0].content, " note" + newline + "    detail");
			assert.equal(nodesOfType(ast, "declaration")[0].start.line, 4);
		});
	});
});

test("indented Sass ignores blank line indentation and diagnoses invalid dedents", function () {
	var source = "a\n    \n  color: red\n    \n  x: y\n    \nb\n  c: d\n";
	var ast = gonzales.parse(source, { syntax: "sass" });
	assert.equal(ast.toString(), source);
	assert.equal(nodesOfType(ast, "ruleset").length, 2);
	assert.equal(nodesOfType(ast, "block").length, 2);
	assert.equal(nodesOfType(ast, "declaration").length, 3);

	var invalid = "a\n  b\n    c: d\n   e: f\nz\n";
	assert.throws(() => gonzales.parse(invalid, { syntax: "sass" }), parsingError("sass", 4));
});

test("traverse methods use live indexes for siblings in the original order", function () {
	["traverse", "traverseByType", "traverseByTypes"].forEach(function (method) {
		var tree = gonzales.parse("a b c d e", { context: "value" });
		var visited = [];
		var call = function (node, index, parent) {
			if (node.type !== "ident") return;
			assert.equal(parent.get(index), node);
			if (method === "traverse") assert.equal(this, undefined);
			else assert.equal(this, node);
			visited.push(node.content);
			if (node.content === "a") parent.removeChild(4);
			if (node.content === "b") {
				parent.removeChild(index);
				parent.insert(
					index,
					gonzales.createNode({ type: "ident", syntax: "css", content: "new" })
				);
			}
			if (node.content === "d") parent.removeChild(0);
		};
		if (method === "traverse") tree.traverse(call);
		else if (method === "traverseByType") tree.traverseByType("ident", call);
		else tree.traverseByTypes(["ident"], call);
		assert.deepEqual(visited, ["a", "b", "d", "e"]);
	});
});

test("CSS and SCSS consume an exponent only when it has digits", function () {
	["css", "scss"].forEach(function (syntax) {
		["1e", "1e+", "1e-"].forEach(function (source) {
			var ast = gonzales.parse(source, { syntax, context: "number" });
			assert.equal(ast.content, "1");
		});
		assert.equal(
			gonzales.parse("1e3px", { syntax, context: "value" }).first().type,
			"dimension"
		);
	});
	["less", "sass"].forEach(function (syntax) {
		var ast = gonzales.parse("1e3px", { syntax, context: "value" });
		assert.deepEqual(
			ast.content.map(node => node.type),
			["number", "ident"]
		);
	});
});
