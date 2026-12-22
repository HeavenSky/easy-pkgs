// 在执行任何包脚本之前核验发布说明、仓库标签和目标 SHA 的 CI.
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { packages, select, notes, ciCoverage } from "./plan.mjs";
import { github, output, run } from "./io.mjs";

const { TARGET, MODE, SHA, GITHUB_REPOSITORY: repo } = process.env;
if (run("git", ["rev-parse", "HEAD"], { cwd: "source" }) !== SHA) throw Error("检出提交不匹配");
const tags = new Set(run("git", ["tag", "--list"]).split("\n"));
const plan = select(packages("source"), TARGET).filter(item => {
	const { dir, tag, version, extension, preview } = item;
	const otherChannel = extension && tags.has(`${dir}@${version}${preview ? "" : "-pre"}`);
	if (TARGET === "all" && (tags.has(tag) || otherChannel)) return false;
	if (tags.has(tag) && run("git", ["rev-parse", `refs/tags/${tag}^{commit}`]) !== SHA)
		throw Error(`${tag} 已指向其他提交, 请单独补发该标签`);
	if (otherChannel) throw Error("插件同版本不能跨渠道");
	if (MODE === "tag" && !tags.has(tag)) throw Error(`标签已删除: ${tag}`);
	item.createTag = MODE === "manual" && !tags.has(tag);
	const file = `packages/${dir}/CHANGELOG.md`;
	notes(readFileSync("source/" + file, "utf8"), version, file, repo, SHA);
	const files = run("git", ["ls-files", "-z", "--", `packages/${dir}/`], { cwd: "source" }).split(
		"\0"
	);
	for (const name of files)
		if (name && readFileSync("source/" + name).includes("RELEASE-BLOCKER"))
			throw Error(`${name} 存在发布阻断标记`);
	return true;
});
if (!plan.length) throw Error("没有未打标签的包");
console.log(
	"发布顺序:",
	plan.map(p => p.tag)
);
const skipCi = process.env.SKIP_CI === "true";
if (skipCi) {
	if (plan.length !== 1 || plan[0].tag !== TARGET) throw Error("跳过 CI 必须指定准确版本");
	console.log(`::warning::手动跳过 CI: ${TARGET} (${SHA})`);
}
const jobs = new Map();
for (let i = 0; !skipCi; i++) {
	const { workflow_runs: runs } = await github(
		`actions/workflows/ci.yml/runs?branch=main&head_sha=${SHA}&per_page=100`
	);
	const { covered, pending } = await ciCoverage(SHA, runs, async ({ id, run_attempt }) => {
		const key = `${id}/${run_attempt}`;
		if (!jobs.has(key)) {
			const result = await github(`actions/runs/${id}/jobs?per_page=100`);
			jobs.set(key, result.jobs);
		}
		return jobs.get(key);
	});
	const missing = plan.map(p => p.dir).filter(dir => !covered.has(dir));
	if (!missing.length) break;
	if (i >= 100 || (!pending && i >= 10))
		throw Error(
			`main 上 ${SHA} 缺少成功 CI: ${missing.join(", ")}. 请在同一提交手动运行对应包或 all`
		);
	await sleep(30000);
}
// 单标签补发优先复用已有附件, 不让新工具链重建历史产物.
if (MODE !== "dry-run" && plan.length === 1 && !plan[0].createTag) {
	const [item] = plan;
	const release = await github("releases/tags/" + item.tag, { missing: true });
	if (release?.assets.some(a => a.name === item.asset && a.state === "uploaded" && a.digest))
		output("reuse", true);
}
output("plan", JSON.stringify(plan));
output(
	"extension",
	plan.some(p => p.extension)
);
output(
	"npm",
	plan.some(p => !p.extension)
);
