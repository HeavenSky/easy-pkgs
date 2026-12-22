// 从清单和目标选择生成有序发布计划, 不从目录名推断 npm 身份.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { links } from "./links.mjs";
import { join } from "node:path";

// ci.yml 的包任务以工作区路径命名. 只凭工作流成功会放行没跑过的包.
export async function ciCoverage(sha, runs, getJobs) {
	const covered = new Set();
	let pending = false;
	for (const run of runs) {
		if (
			run.head_sha !== sha ||
			run.head_branch !== "main" ||
			!["push", "workflow_dispatch"].includes(run.event)
		)
			continue;
		if (run.status !== "completed") pending = true;
		else if (run.conclusion === "success") {
			for (const job of await getJobs(run)) {
				if (job.conclusion !== "success") continue;
				const match = /^packages\/([\w.-]+)(?: \/ [\d.x]+)?$/.exec(job.name);
				if (match) covered.add(match[1]);
				// 已发布标签的旧工作流使用 GitHub 自动生成的矩阵任务名.
				if (run.event === "push") {
					const old = /^(?:generic|test) \(([\w.-]+)(?:, [\d.x]+)?\)$/.exec(job.name);
					if (old) covered.add(old[1]);
				}
			}
		}
	}
	return { covered, pending };
}

// 已有标签始终绑定原提交, 手动跳过 CI 也不能移动标签.
export function resolveTarget(env, lookupTag) {
	const { GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_SHA: head } = env;
	const pushed = event === "push";
	const manual = event === "workflow_dispatch" && ref === "refs/heads/main";
	if (!manual && !(pushed && ref.startsWith("refs/tags/")))
		throw Error("只接受版本标签推送或从 main 手动运行");
	const target = pushed ? ref.slice("refs/tags/".length) : env.TARGETS?.trim();
	if (!target || !/^[\w., @-]+$/.test(target)) throw Error("无效的包选择");
	const publish = pushed || env.DRY_RUN === "false";
	const fullTag = /^[a-z0-9][\w.-]*@[\w.-]+$/i.test(target);
	if (![undefined, "false", "true"].includes(env.SKIP_CI)) throw Error("无效的 skip_ci");
	const skipCi = env.SKIP_CI === "true";
	if (skipCi && (!manual || !fullTag || !target.includes("@")))
		throw Error("skip_ci 仅限 main 手动指定一个目录名@版本");
	if (fullTag) {
		const sha = lookupTag(target);
		if (skipCi && !sha) return { target, sha: head, mode: publish ? "manual" : "dry-run" };
		if (!sha || (pushed && sha !== head)) throw Error("标签不存在或已移动");
		return { target, sha, mode: publish ? "tag" : "dry-run" };
	}
	if (pushed || target.includes("@")) throw Error("请指定单个完整标签");
	return { target, sha: head, mode: publish ? "manual" : "dry-run" };
}

export function packages(root) {
	const result = new Map();
	for (const dir of readdirSync(join(root, "packages")).sort()) {
		const file = join(root, "packages", dir, "package.json");
		if (!existsSync(file) || dir.startsWith("_") || dir.startsWith(".")) continue;
		const p = JSON.parse(readFileSync(file, "utf8"));
		const extension = Boolean(p.engines?.vscode);
		if (!extension && p.private === true) continue;
		if (
			!/^[a-z0-9][a-z0-9._-]*$/i.test(dir) ||
			!/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(p.name ?? "")
		)
			throw Error(`无效的发布目录或包名: ${dir}`);
		result.set(dir, p);
	}
	return result;
}

export function select(manifests, target) {
	const names = new Map([...manifests].map(([dir, p]) => [p.name, dir]));
	if (names.size !== manifests.size) throw Error("包名重复");
	const chosen =
		target === "all" ? [...manifests.keys()] : target.split(/[,\s]+/).filter(Boolean);
	if (!chosen.length) throw Error("未选择发布包");
	const exact = chosen.length === 1 && chosen[0].includes("@");
	const dirs = new Set(exact ? [chosen[0].split("@")[0]] : chosen);
	const plan = [],
		seen = new Set(),
		pending = new Set();
	function visit(dir) {
		if (seen.has(dir)) return;
		if (pending.has(dir)) throw Error(`发布依赖有环: ${dir}`);
		pending.add(dir);
		const p = manifests.get(dir);
		if (!p) throw Error(`不可发布: ${dir}`);
		const { name, version, publisher } = p;
		const extension = Boolean(p.engines?.vscode);
		const match =
			/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(
				version
			);
		if (!match || match[4]?.split(".").some(x => /^0\d+$/.test(x)))
			throw Error(`版本不合法: ${dir}@${version}`);
		if (extension && (match[4] || !/^[\w-]+$/.test(publisher ?? "") || !/^[\w-]+$/.test(name)))
			throw Error(`插件身份或版本不合法: ${dir}`);
		for (const key of extension ? ["test", "check", "package"] : ["test"])
			if (!p.scripts?.[key]?.trim()) throw Error(`${dir} 缺少 ${key}`);
		const stable = `${dir}@${version}`;
		const preview = extension ? exact && target === stable + "-pre" : Boolean(match[4]);
		const tag = stable + (extension && preview ? "-pre" : "");
		if (exact && tag !== target) throw Error(`标签与清单不符: ${target} / ${tag}`);
		const deps = { ...p.dependencies, ...p.optionalDependencies, ...p.peerDependencies };
		for (const key of Object.keys(deps).sort()) {
			const dep = names.get(key);
			if (dirs.has(dep)) visit(dep);
		}
		plan.push({
			dir,
			name,
			version,
			tag,
			preview,
			extension,
			publisher,
			asset: extension ? `${name}-${version}.vsix` : `${dir}-${version}.tgz`,
		});
		pending.delete(dir);
		seen.add(dir);
	}
	for (const dir of dirs) visit(dir);
	return plan;
}

export function notes(markdown, version, file, repo, sha) {
	const section = markdown
		.split(/^## /m)
		.slice(1)
		.find(
			part =>
				part
					.split(/\s/)[0]
					.replace(/^\[|\]$/g, "")
					.replace(/^v/, "") === version
		);
	const body = section?.split("\n").slice(1).join("\n").trim();
	if (!body) throw Error(`${file} 缺少 ${version} 的发布说明`);
	return links(body, file, sha, repo);
}
