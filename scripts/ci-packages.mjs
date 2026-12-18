// 生成通用 CI 矩阵; 内部目录不发布, 两个安装器由跨平台任务覆盖.
import { readdirSync } from "node:fs";

const installers = new Set(["easy-np", "easy-npd"]);
const packages = readdirSync("packages", { withFileTypes: true })
	.filter(entry => entry.isDirectory())
	.map(entry => entry.name)
	.filter(name => !name.startsWith("_") && !name.startsWith(".") && !installers.has(name))
	.sort();

console.log(`generic=${JSON.stringify(packages)}`);
