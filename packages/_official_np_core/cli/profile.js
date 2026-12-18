// 依赖脚本嵌套安装必须继承长入口策略, 否则可能意外放行脚本.
"use strict";
module.exports = (name, entry) => {
	const long = name + "-x";
	return {
		use: value => {
			process.env[entry] = value;
		},
		bin: () => (process.env[entry] === long ? long : name),
		defaultArgs: () =>
			process.env[entry] === long
				? {}
				: { lockfile: false, "dangerously-allow-all-scripts": true },
	};
};
