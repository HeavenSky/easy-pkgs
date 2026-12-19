"use strict";

const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

// 复现 antd-tools 的两个插件共用祖先 TypeScript 的依赖关系, 不下载无关的构建工具.
// 2.2.0 也满足插件的 peer 范围, 但祖先要求 ~2.1.0, 不能直接选最新版本.
module.exports = async function installPeerTree(helper, cwd) {
	const [tmp, prepare] = helper.tmp();
	await prepare();
	const registry = helper.createRegistry("peer", []);
	for (const manifest of [
		{
			name: "antd-tools",
			version: "0.16.1",
			dependencies: { tslint: "~3.15.1", "gulp-typescript": "~3.0.2", typescript: "~2.1.0" },
		},
		{ name: "tslint", version: "3.15.1", peerDependencies: { typescript: ">=1.7.3" } },
		{
			name: "gulp-typescript",
			version: "3.0.2",
			peerDependencies: { typescript: "~2.0.3 || >=2.0.0-dev || >=2.1.0-dev" },
		},
		{ name: "typescript", version: "2.1.6" },
		{ name: "typescript", version: "2.2.0" },
		{ name: "react-countup", version: "1.3.0" },
	]) {
		const { name, version } = manifest;
		const versions = registry.packages[name] || (registry.packages[name] = {});
		versions[version] = { ...(await helper.packTarball(tmp, manifest)), manifest };
	}
	await new Promise((resolve, reject) => {
		registry.server.once("error", reject);
		registry.server.listen(0, "127.0.0.1", resolve);
	});
	try {
		registry.prefix = `http://127.0.0.1:${registry.server.address().port}/`;
		await promisify(execFile)(
			process.execPath,
			[helper.npminstall, `--registry=${registry.prefix}`],
			{ cwd, timeout: 30000 }
		);
	} finally {
		registry.server.close();
	}
};
