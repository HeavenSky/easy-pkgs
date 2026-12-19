// 在本地构建并验证产物, 不写标签、市场或 Release.
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { packages, select, notes } from "./plan.mjs";
import { pack } from "./pack.mjs";
const root = process.cwd();
const plan = select(packages(root), process.env.TARGET || "all");
for (const p of plan) {
	const file = `packages/${p.dir}/CHANGELOG.md`;
	notes(readFileSync(file, "utf8"), p.version, file, "local/repo", "HEAD");
}
mkdirSync("artifacts", { recursive: true });
const out = mkdtempSync(resolve("artifacts/dry-"));
pack(root, plan, out);
console.log("预演产物:", out);
