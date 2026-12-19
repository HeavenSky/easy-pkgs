// 在执行任何包脚本之前核验发布说明、仓库标签和目标 SHA 的 CI.
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { packages, select, notes } from "./plan.mjs";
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
for (let i = 0; ; i++) {
	const { workflow_runs: runs } = await github(
		`actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${SHA}&per_page=1`
	);
	const ci = runs[0];
	if (ci?.status === "completed") {
		if (ci.conclusion !== "success" || ci.head_sha !== SHA)
			throw Error(`目标提交 CI 未通过: ${ci.html_url}`);
		break;
	}
	if (i >= 100 || (!ci && i >= 10)) throw Error(`未等到 main 上 ${SHA} 的成功 CI`);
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
