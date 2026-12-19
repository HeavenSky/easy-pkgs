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

if (process.env.NP_BENCH_ALLOWED) {
	const select = require.resolve(path.join(lib, "_core/registry/metadata"));
	require(select);
	measure(require.cache[select], "exports", "selectMetadata");
	const file = require.resolve(path.join(lib, "get"));
	const original = require(file);
	const allowed = new Set(JSON.parse(process.env.NP_BENCH_ALLOWED));
	require.cache[file].exports = Object.assign((url, ...args) => {
		if (!allowed.has(new URL(url).origin)) throw new Error("基准禁止非 fixture 网络请求");
		if (process.env.NP_BENCH_FAILURE && String(url).includes("/-/"))
			args[0] = { ...args[0], retry: 0 };
		return original(url, ...args);
	}, original);
}

const utils = require(path.join(lib, "utils"));
const lock = require(path.join(lib, "np_lock"));
measure(utils, "unpack", "unpack");
measure(lock, "read", "lockRead");
measure(lock, "write", "lockWrite");
const download = require.resolve(path.join(lib, "download/npm"));
require(download);
measure(require.cache[download], "exports", "registry");
if (process.env.NP_BENCH_PUBLIC) {
	const raw = require(path.join(lib, "_core/store/raw"));
	const eligible = raw.eligible;
	raw.eligible = (pkg, options, registry, sources) =>
		eligible(pkg, options, registry, {
			...sources,
			fixture: { prefixes: [process.env.NP_BENCH_PUBLIC] },
		});
}
measure(require(lib), "installLocal", "install");
process.on("exit", () => {
	const { userCPUTime, systemCPUTime, maxRSS } = process.resourceUsage();
	console.error(
		"NP_BENCH " + JSON.stringify({ stages, copies, userCPUTime, systemCPUTime, maxRSS })
	);
});

// 等价性检查只在独立子进程中旁路增量, 不修改安装器源码.
if (process.env.NP_EQUIVALENCE) {
	const file = require.resolve(path.join(lib, "_core/plan/incremental"));
	const original = require(file);
	require.cache[file].exports = async (...args) => {
		const result =
			process.env.NP_EQUIVALENCE === "full"
				? { skip: new Set(), save: () => {} }
				: await original(...args);
		console.error(
			"NP_EQUIVALENCE " +
				JSON.stringify({
					skip: result.skip.size,
					full: process.env.NP_EQUIVALENCE === "full",
				})
		);
		return result;
	};
}
