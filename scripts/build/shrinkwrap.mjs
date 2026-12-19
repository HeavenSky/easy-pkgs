// 由包目录的 package-lock.json 生成去掉开发依赖的 npm-shrinkwrap.json, 发布时随包附带, 让用户安装时整棵依赖树按已测版本解析
//
// Usage:
//   node scripts/build/shrinkwrap.mjs [包目录]
//   node scripts/build/shrinkwrap.mjs -h
//
// 包目录默认为当前目录, 写入其中的 npm-shrinkwrap.json.
//
// Examples:
//   node scripts/build/shrinkwrap.mjs packages/easy-np
import { showHelp } from "../cli/help.mjs";
import fs from "node:fs";
import path from "node:path";

showHelp();
if (process.argv.length > 3 || process.argv[2]?.startsWith("-")) {
	console.error("只接受一个包目录");
	process.exit(2);
}
const dir = path.resolve(process.argv[2] || ".");
const lock = JSON.parse(fs.readFileSync(path.join(dir, "package-lock.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
const lockedRoot = lock.packages?.[""];
const entries = value => Object.entries(value || {}).sort(([a], [b]) => a.localeCompare(b));
if (
	lock.name !== manifest.name ||
	lock.version !== manifest.version ||
	JSON.stringify(entries(lockedRoot?.dependencies)) !==
		JSON.stringify(entries(manifest.dependencies))
) {
	throw new Error("package-lock.json 与 package.json 不一致, 请先更新安装器锁文件");
}

// lockfileVersion 2 同时有 packages(npm 7+ 读)与 dependencies(npm 6 读), 两边都要去掉 dev 条目
const packages = {};
for (const [key, entry] of Object.entries(lock.packages || {})) {
	if (key === "") {
		const { devDependencies: _devDependencies, ...root } = entry;
		packages[key] = root;
	} else if (!entry.dev) {
		packages[key] = entry;
	}
}

const pruneDeps = deps => {
	if (!deps) {
		return deps;
	}
	const out = {};
	for (const [name, entry] of Object.entries(deps)) {
		if (entry.dev) {
			continue;
		}
		out[name] = entry.dependencies
			? { ...entry, dependencies: pruneDeps(entry.dependencies) }
			: entry;
	}
	return out;
};

const shrinkwrap = { ...lock, packages };
if (lock.dependencies) {
	shrinkwrap.dependencies = pruneDeps(lock.dependencies);
}
const file = path.join(dir, "npm-shrinkwrap.json");
fs.writeFileSync(file, `${JSON.stringify(shrinkwrap, null, 2)}\n`);
console.log(
	`已生成 ${file}: ${Object.keys(packages).length - 1} 个依赖(原 lockfile ${Object.keys(lock.packages || {}).length - 1} 个)`
);
