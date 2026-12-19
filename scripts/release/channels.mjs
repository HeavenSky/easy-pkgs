// 只把明确的未发布状态当作新增, 同版本禁止跨渠道.
export function marketplace(raw, item) {
	const versions = raw === "undefined" ? [] : JSON.parse(raw).versions;
	if (!Array.isArray(versions)) throw Error("Marketplace 版本列表无效");
	const matches = versions.filter(v => v.version === item.version);
	for (const v of matches) {
		if (!Array.isArray(v.properties)) throw Error("Marketplace 缺少版本属性");
		const preview = v.properties.some(p => p.key === "Microsoft.VisualStudio.Code.PreRelease");
		if (preview !== item.preview) throw Error("Marketplace 渠道冲突");
	}
	return matches.length > 0;
}
export function openVsx(data, item) {
	if (data === null) return false;
	if (data.version !== item.version || data.preRelease !== item.preview)
		throw Error("Open VSX 版本或渠道不符");
	return true;
}
