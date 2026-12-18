// 仅由基准预跑加载. 独立记录各阶段耗时, 不输出安装参数、包名或路径.
const path = require("node:path");
const lib = path.resolve(path.dirname(process.argv[1]), "../lib");
const stages = {};
const copies = {};
const copyFile = path.join(lib, "_core/store/copy.js");
if (require("node:fs").existsSync(copyFile)) {
	const tree = require(copyFile);
	const copy = tree.copy;
	tree.copy = async (...args) => {
		const method = await copy(...args);
		copies[method] = (copies[method] || 0) + 1;
		return method;
	};
}

function measure(target, key, stage) {
	const original = target[key];
	const timed = async function (...args) {
		const start = performance.now();
		try {
			return await original.apply(this, args);
		} finally {
			const row = (stages[stage] ??= { count: 0, ms: 0 });
			row.count++;
			row.ms += performance.now() - start;
		}
	};
	target[key] = Object.assign(timed, original);
}

const utils = require(path.join(lib, "utils"));
const lock = require(path.join(lib, "np_lock"));
measure(utils, "unpack", "unpack");
measure(lock, "read", "lockRead");
measure(lock, "write", "lockWrite");
const download = require.resolve(path.join(lib, "download/npm"));
require(download);
measure(require.cache[download], "exports", "registry");
measure(require(lib), "installLocal", "install");
process.on("exit", () => {
	const { userCPUTime, systemCPUTime, maxRSS } = process.resourceUsage();
	console.error(
		"NP_BENCH " + JSON.stringify({ stages, copies, userCPUTime, systemCPUTime, maxRSS })
	);
});
