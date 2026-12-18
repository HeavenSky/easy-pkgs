// 扁平布局按已匹配的祖先和仍可继续的路径区分实例.
const minimatch = require("minimatch");
const create = require("./_core/plan/resolution");
module.exports = create(
	require("./utils"),
	(resolve, overrideRules, resolutionMap, matchedParents) => {
		const scopedRules = overrideRules.filter(rule => rule.parents.length > 0);
		const patterns = [...resolutionMap.values()].flatMap(items =>
			items.flatMap(([pattern]) =>
				pattern === "**" ? [] : new minimatch.Minimatch(pattern).set
			)
		);
		resolve.contextKey = ancestors => {
			const segments = ancestors.flatMap(item => item.name.split("/"));
			return [
				scopedRules.map(rule => matchedParents(rule.parents, ancestors)),
				patterns.map(pattern => globPositions(pattern, segments)),
			];
		};
	}
);

// 保留 glob 匹配当前前缀时可继续的位置。globstar 可以吞掉一个路径段，也可以直接进入下一段。
function globPositions(pattern, segments) {
	const close = positions => {
		for (const index of positions) {
			if (pattern[index] === minimatch.GLOBSTAR) positions.add(index + 1);
		}
		return positions;
	};
	let positions = close(new Set([0]));
	for (const segment of segments) {
		const next = new Set();
		for (const index of positions) {
			const part = pattern[index];
			if (part === minimatch.GLOBSTAR) {
				if (segment && !segment.startsWith(".")) next.add(index);
			} else if (typeof part === "string" ? part === segment : part?.test(segment)) {
				next.add(index + 1);
			}
		}
		positions = close(next);
	}
	return [...positions].sort((left, right) => left - right);
}
