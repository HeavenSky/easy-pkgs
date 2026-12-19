// 在推送渠道前保存不可覆盖的草稿附件, 重试时只分发已保存的字节.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { notes } from "./plan.mjs";
import { digest, github, run } from "./io.mjs";
const { GITHUB_REPOSITORY: repo, SHA, PLAN, FINALIZE } = process.env;
const plan = JSON.parse(PLAN);
mkdirSync("bundle", { recursive: true });
const releases = JSON.parse(
	run("gh", ["api", "--paginate", "--slurp", `repos/${repo}/releases?per_page=100`], {
		maxBuffer: 32 * 1024 * 1024,
	})
).flat();
for (const item of plan) {
	const { dir, tag, version, preview, extension, asset } = item;
	const path = "bundle/" + asset;
	const ref = await github("git/ref/tags/" + tag, { missing: true });
	if (!ref) {
		if (FINALIZE || !item.createTag) throw Error(`标签已删除: ${tag}`);
		await github("git/refs", {
			method: "POST",
			body: JSON.stringify({ ref: "refs/tags/" + tag, sha: SHA }),
		});
	} else {
		const object = ref.object;
		const commit =
			object.type === "tag" ? (await github("git/tags/" + object.sha)).object : object;
		if (commit.type !== "commit" || commit.sha !== SHA)
			throw Error(`标签指向了其他提交: ${tag}`);
	}
	let release = releases.find(r => r.tag_name === tag);
	if (!release) {
		if (FINALIZE) throw Error(`草稿缺失: ${tag}`);
		const file = `packages/${dir}/CHANGELOG.md`;
		const body = notes(run("git", ["show", SHA + ":" + file]), version, file, repo, SHA);
		release = await github("releases", {
			method: "POST",
			body: JSON.stringify({
				tag_name: tag,
				name: tag,
				target_commitish: SHA,
				body,
				draft: true,
				prerelease: preview,
			}),
		});
	}
	if (release.prerelease !== preview) throw Error(`发布渠道不一致: ${tag}`);
	const existing = release.assets.find(a => a.name === asset);
	if (FINALIZE) {
		if (release.draft) {
			if (!existing || existing.digest !== digest(path))
				throw Error(`草稿附件发生变化: ${tag}`);
			await github("releases/" + release.id, {
				method: "PATCH",
				body: JSON.stringify({ draft: false }),
			});
		}
		console.log(`发布完成: ${tag}`);
	} else if (existing) {
		if (existing.state !== "uploaded" || !existing.digest)
			throw Error(`无法确认附件: ${asset}`);
		const response = await fetch(
			`https://api.github.com/repos/${repo}/releases/assets/${existing.id}`,
			{
				headers: {
					Authorization: `Bearer ${process.env.GH_TOKEN}`,
					Accept: "application/octet-stream",
				},
				signal: AbortSignal.timeout(120000),
			}
		);
		if (!response.ok) throw Error(`下载附件失败: ${response.status}`);
		writeFileSync(path, new Uint8Array(await response.arrayBuffer()));
		if (digest(path) !== existing.digest) throw Error(`附件校验失败: ${asset}`);
	} else if (release.draft) {
		const response = await fetch(
			`https://uploads.github.com/repos/${repo}/releases/${release.id}/assets?name=${asset}`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${process.env.GH_TOKEN}`,
					"Content-Type": "application/octet-stream",
				},
				body: readFileSync(path),
				signal: AbortSignal.timeout(120000),
			}
		);
		if (!response.ok || (await response.json()).digest !== digest(path))
			throw Error(`保存附件失败: ${asset}`);
	} else if (extension) throw Error(`已公开的 Release 缺少 ${asset}, 请先核对历史产物`);
}
