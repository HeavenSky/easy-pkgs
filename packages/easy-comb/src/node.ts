// easy-gonz 节点的 content: 叶子节点是字符串, 其余是子节点数组; 调用方已按节点类型确定是哪一种.
import type { Node } from "easy-gonz";

export function text(node: Node): string {
	return node.content as string;
}

export function children(node: Node): Node[] {
	return node.content as Node[];
}

export function sourcePosition(
	position: Node["start"]
): { line: number; column: number } | undefined {
	return Array.isArray(position) ? undefined : position;
}

export function endsWithLineComment(nodes: Node[]): boolean {
	for (let i = nodes.length - 1; i >= 0; i--) {
		const node = nodes[i];
		if (node.is("space") || (node.is("value") && !node.length)) continue;
		if (node.is("singlelineComment")) return true;
		if (node.is("condition") || node.is("declaration") || node.is("value"))
			return endsWithLineComment(children(node));
		return false;
	}
	return false;
}
