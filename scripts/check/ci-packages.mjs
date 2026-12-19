// 生成工作区 CI 矩阵; 安装器由专属跨平台任务覆盖.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const installers = new Set(["packages/easy-np", "packages/easy-npd"]);
const projects = ["packages", "apps"]
	.flatMap(root => {
		if (!existsSync(root)) return [];
		return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
			const dir = path.posix.join(root, entry.name);
			const manifest = path.join(dir, "package.json");
			if (
				!entry.isDirectory() ||
				entry.name.startsWith(".") ||
				installers.has(dir) ||
				!existsSync(manifest)
			)
				return [];
			const pkg = JSON.parse(readFileSync(manifest, "utf8"));
			return [{ path: dir, name: entry.name, required: root === "packages" && !pkg.private }];
		});
	})
	.sort((a, b) => a.path.localeCompare(b.path));

console.log(`generic=${JSON.stringify(projects)}`);
