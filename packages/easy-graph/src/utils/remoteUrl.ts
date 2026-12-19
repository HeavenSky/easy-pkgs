export function redactRemoteUrls(text: string): string {
	return text.replace(/\b(?:https?|ssh|ftp|git):\/\/[^\s"'<>]+/gi, url => {
		const [address] = url.split(/[?#]/, 1);
		const authorityStart = address.indexOf("://") + 3;
		const pathStart = address.indexOf("/", authorityStart);
		const authorityEnd = pathStart === -1 ? address.length : pathStart;
		const userInfoEnd = address.lastIndexOf("@", authorityEnd - 1);
		return userInfoEnd >= authorityStart
			? address.slice(0, authorityStart) + address.slice(userInfoEnd + 1)
			: address;
	});
}
