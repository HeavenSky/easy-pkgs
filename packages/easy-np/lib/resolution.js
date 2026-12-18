// 隔离布局按剩余覆盖规则给实例加后缀.
const { createHash } = require("node:crypto");
const create = require("./_core/plan/resolution");
module.exports = create(require("./utils"), (resolve, overrideRules, _map, matchedParents) => {
	const nestedRules = overrideRules.filter(rule => rule.parents.length);
	resolve.hasNestedOverrides = nestedRules.length > 0;
	resolve.instanceSuffix = (ancestors, pkg) => {
		if (!nestedRules.length) return;
		const chain = pkg ? [...ancestors, pkg] : ancestors;
		const remainingRules = nestedRules.map(rule => [
			rule.parents.slice(matchedParents(rule.parents, chain)),
			rule.name,
			rule.keySpec,
			rule.version,
		]);
		const hash = createHash("sha256").update(JSON.stringify(remainingRules)).digest("hex");
		return `override.${hash.slice(0, 16)}`;
	};
});
