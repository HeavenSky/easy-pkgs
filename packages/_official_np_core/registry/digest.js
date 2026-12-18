// 与 npm 一致按 dist.integrity 中最强的算法校验; 只有 manifest 没有可用的 integrity 时才退回 dist.shasum 的 sha1
const INTEGRITY_ALGORITHMS = ["sha512", "sha384", "sha256", "sha1"];
function getExpectedDigest(dist) {
	const entries = String(dist.integrity || "")
		.trim()
		.split(/\s+/)
		.map(item => {
			const index = item.indexOf("-");
			// ssri 允许在摘要后附加 `?opt` 选项, 不参与比较
			return index > 0
				? { algorithm: item.slice(0, index), digest: item.slice(index + 1).split("?")[0] }
				: null;
		})
		.filter(Boolean);
	for (const algorithm of INTEGRITY_ALGORITHMS) {
		const entry = entries.find(item => item.algorithm === algorithm);
		if (entry) return { algorithm, encoding: "base64", digest: entry.digest };
	}
	return { algorithm: "sha1", encoding: "hex", digest: dist.shasum };
}

module.exports = getExpectedDigest;
