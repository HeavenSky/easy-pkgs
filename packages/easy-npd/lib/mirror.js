const debug = require("debug")("npd:mirror");
module.exports = require("./_core/registry/mirror")(require("./get"), debug);

// 下载源在安装前选定。生命周期脚本的失败不能用于判断脚本是否可以安全重跑。
module.exports.runScript = async (root, cmd, options) => {
	const utils = require("./utils");
	const state = options.mirror;
	if (!state || root === options.root) return await utils.runScript(root, cmd, options);
	const env = { ...options.env };
	for (const key in state.binaryEnvs) delete env[key];
	if (state.binaryOrder[0] === "mirror") Object.assign(env, state.binaryEnvs);
	return await utils.runScript(root, cmd, { ...options, env });
};
