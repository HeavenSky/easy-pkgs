// 隔离布局: 实例键从 .np 起算, 保留同包不同覆盖规则的目录身份.
const path = require("node:path");

const STORE_DIR = ".np";
exports.STORE_DIR = STORE_DIR;

function locate(realRoot) {
	let dir = realRoot;
	for (;;) {
		const parent = path.dirname(dir);
		if (parent === dir) return null;
		if (path.basename(parent) === STORE_DIR) {
			const key = path.relative(parent, realRoot).split(path.sep).join("/");
			// 只认 <name>@<version>/node_modules/<name> 结构, 项目路径里碰巧有 .np 目录时不误判
			return key.split("/")[1] === "node_modules" ? { store: parent, key } : null;
		}
		dir = parent;
	}
}

exports.entryDirectory = dir => {
	const location = locate(path.resolve(dir));
	return location && path.join(location.store, location.key.split("/")[0]);
};

Object.assign(exports, require("./_core/store/state").create(locate));
