// 校验工作区身份和发布包的必测入口, 防止递归调度静默跳过.
import { globSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
for (const group of ["packages", "apps"]) {
	for (const file of globSync(`${group}/*/package.json`, { cwd: root })) {
		const pkg = JSON.parse(readFileSync(join(root, file), "utf8"));
		const extension = Boolean(pkg.engines?.vscode);
		if (group === "packages" && (extension || pkg.private !== true)) {
			for (const key of extension ? ["test", "check", "package"] : ["test"]) {
				if (!pkg.scripts?.[key]?.trim()) {
					console.error(`${file}: 缺少 scripts.${key}.`);
					process.exitCode = 1;
				}
			}
		}
		const sharedDir = basename(dirname(file)).startsWith("_");
		const sharedName = pkg.name?.startsWith("_") ?? false;
		if (group === "packages" && sharedDir !== sharedName) {
			console.error(`${file}: 共享包的目录名和 name 都要以 _ 开头.`);
			process.exitCode = 1;
		}
		if ((group === "apps" || sharedDir || sharedName) && pkg.private !== true) {
			console.error(`${file}: 内部应用和共享包需要设置 "private": true.`);
			process.exitCode = 1;
		}
	}
}
