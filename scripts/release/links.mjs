// 将发布说明的相对链接固定到对应提交, 不改代码示例.
export function links(body, file, revision, repository) {
	if (!revision || !file || !repository)
		throw Error("需要源文档路径、发布提交和 GITHUB_REPOSITORY");
	const server = "https://github.com";
	const source = new URL(file, "https://repository.invalid/");
	const ref = encodeURIComponent(revision);
	const blobBase = new URL(`/${repository}/blob/${ref}/`, server);
	const rawBase = new URL(`/${repository}/${ref}/`, "https://raw.githubusercontent.com");

	const inlineLink =
		/(`+).*?\1(?!`)|(!?\[[^[\]\n]*\]\([ \t]*)(<[^>\n]+>|(?:\\[()]|\([^()\n]*\)|[^\s()\\])+)(?=[ \t)])/g;
	const external = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

	function rewriteLink(whole, code, open, target) {
		if (code) return whole;
		const angleBrackets = target.startsWith("<");
		const destination = angleBrackets ? target.slice(1, -1) : target.replace(/\\([()])/g, "$1");
		if (external.test(destination)) return whole;

		const location = new URL(destination, source);
		const base = open.startsWith("!") ? rawBase : blobBase;
		const url = `${base.href}${location.pathname.slice(1)}${location.search}${location.hash}`;
		return (
			open + (angleBrackets ? `<${url}>` : url.replaceAll("(", "%28").replaceAll(")", "%29"))
		);
	}

	let fence;
	return body
		.split("\n")
		.map(line => {
			const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
			if (fence) {
				if (marker && marker[1].startsWith(fence) && marker[2].trim() === "")
					fence = undefined;
				return line;
			}
			if (marker) {
				fence = marker[1];
				return line;
			}
			return line.replace(inlineLink, rewriteLink);
		})
		.join("\n");
}
