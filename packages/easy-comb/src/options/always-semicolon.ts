import gonzales from "easy-gonz";
import type { Node } from "easy-gonz";
import { sourcePosition } from "../node.ts";
import { defineOption } from "../option.ts";
import type { LintError } from "../option.ts";

function eachMissingSemicolon(ast: Node, visit: (node: Node, index: number) => void) {
	if (ast.syntax === "sass") return;

	const rawBlocks = new Set<Node>();
	ast.traverseByType("declaration", declaration => {
		if (!declaration.first("customProperty")) return;
		declaration.traverseByType("block", block => {
			rawBlocks.add(block);
		});
	});

	ast.traverseByType("block", block => {
		if (rawBlocks.has(block)) return;
		let lineComment = false;
		block.eachFor(current => {
			if (current.is("declarationDelimiter")) return null;
			if (current.is("singlelineComment")) lineComment = true;

			const custom = current.is("declaration") && current.first("customProperty");
			// SCSS 将这里的行注释作为自定义属性的值保留.
			if (custom && lineComment) return null;
			const node = current.is("declaration")
				? current.last("value")
				: current.is("include") || current.is("extend")
					? current
					: null;
			if (!node) return;

			let index = node.length;
			while (index > 0) {
				const last = node.get(index - 1)!;
				if (!custom && last.is("block") && ast.syntax !== "css") return null;
				if (
					!last.is("space") &&
					!last.is("multilineComment") &&
					!last.is("singlelineComment")
				)
					break;
				index--;
			}
			visit(node, index);
			return null;
		});
	});
}

export default defineOption({
	name: "always-semicolon",
	syntax: ["css", "less", "sass", "scss"],
	accepts: { boolean: [true, false] },

	lint(ast: Node) {
		const errors: LintError[] = [];
		if (!this.value) return errors;
		eachMissingSemicolon(ast, node => {
			const end = sourcePosition(node.end);
			if (!end) return;
			errors.push({ message: "Missing semicolon", line: end.line, column: end.column + 1 });
		});
		return errors;
	},

	process(ast: Node) {
		if (!this.value) return;
		eachMissingSemicolon(ast, (node, index) => {
			node.insert(
				index,
				gonzales.createNode({
					type: "declarationDelimiter",
					content: ";",
					syntax: node.syntax,
				})
			);
		});
	},

	detect(ast: Node) {
		const detected: boolean[] = [];
		if (ast.syntax === "sass") return detected;
		ast.traverseByType("block", block => {
			block.eachFor(node => {
				if (node.is("declarationDelimiter")) {
					detected.push(true);
					return null;
				}
				if (node.is("declaration")) {
					detected.push(false);
					return null;
				}
			});
		});
		return detected;
	},
});
