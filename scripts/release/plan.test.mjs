// 发布计划和渠道的离线回归检查, 不接触真实服务.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveTarget, select, notes, ciCoverage } from "./plan.mjs";
import { marketplace, openVsx } from "./channels.mjs";

test("推送只认原标签, main 手动发布默认预演, 仅手动单版本可跳过 CI", () => {
	const main = {
		GITHUB_EVENT_NAME: "workflow_dispatch",
		GITHUB_REF: "refs/heads/main",
		GITHUB_SHA: "new",
		TARGETS: "core",
	};
	const publish = { ...main, DRY_RUN: "false" };
	const push = {
		GITHUB_EVENT_NAME: "push",
		GITHUB_REF: "refs/tags/core@1.0.0",
		GITHUB_SHA: "old",
	};
	const lookup = tag => (tag === "core@1.0.0" ? "old" : undefined);
	const skip = { ...publish, SKIP_CI: "true", TARGETS: "core@2.0.0" };
	assert.deepEqual(resolveTarget(skip, lookup), {
		target: skip.TARGETS,
		sha: "new",
		mode: "manual",
	});
	assert.equal(resolveTarget({ ...skip, DRY_RUN: "true" }, lookup).mode, "dry-run");
	assert.equal(resolveTarget({ ...skip, TARGETS: "core@1.0.0" }, lookup).sha, "old");
	for (const TARGETS of ["all", "core", "core,cli", "core@1.0.0,cli@2.0.0"])
		assert.throws(() => resolveTarget({ ...skip, TARGETS }, lookup), /skip_ci/);
	assert.throws(() => resolveTarget({ ...push, SKIP_CI: "true" }, lookup), /skip_ci/);
	for (const SKIP_CI of ["false", "yes"])
		assert.throws(() => resolveTarget({ ...skip, SKIP_CI }, lookup));
	const tagged = { target: "core@1.0.0", sha: "old", mode: "tag" };
	assert.deepEqual(resolveTarget(push, lookup), tagged);
	assert.deepEqual(resolveTarget({ ...publish, TARGETS: tagged.target }, lookup), tagged);
	assert.equal(resolveTarget(main, lookup).mode, "dry-run");
	assert.equal(resolveTarget({ ...main, DRY_RUN: "true" }, lookup).mode, "dry-run");
	for (const target of ["core", "core,cli", "all"]) {
		assert.deepEqual(resolveTarget({ ...publish, TARGETS: target }, lookup), {
			target,
			sha: "new",
			mode: "manual",
		});
	}
	for (const invalid of [
		{ ...push, GITHUB_SHA: "moved" },
		{ ...push, GITHUB_REF: main.GITHUB_REF },
		{ ...publish, GITHUB_REF: "refs/heads/dev" },
		{ ...publish, TARGETS: "core@9.9.9" },
	]) {
		assert.throws(() => resolveTarget(invalid, lookup));
	}
});

const pkg = { name: "@org/core", version: "1.0.0", scripts: { test: "node --test" } };
const app = {
	name: "tools",
	version: "1.0.0-beta.1",
	dependencies: { "@org/core": "workspace:*" },
	scripts: pkg.scripts,
};
const ext = {
	name: "editor",
	publisher: "org",
	version: "1.2.3",
	engines: { vscode: "*" },
	private: true,
	scripts: { test: "test", check: "check", package: "package" },
};
const packages = new Map([
	["cli", app],
	["core", pkg],
	["ext", ext],
]);
test("目录与 npm 身份分离, 上游优先, 重复目标只发布一次", () => {
	const [core, cli] = select(packages, "cli,core cli");
	assert.equal(core.name, "@org/core");
	assert.equal(cli.preview, true);
	assert.equal(select(packages, "all").length, 3);
});
test("拒绝未知目标、错误版本、循环依赖和无测试入口的包", () => {
	for (const input of ["../core", "core@1.0.1", "core@1.0.0-pre", "_internal"])
		assert.throws(() => select(packages, input));
	for (const bad of [
		{ ...pkg, dependencies: { tools: "*" } },
		{ ...pkg, scripts: {} },
	])
		assert.throws(() => select(new Map([...packages, ["core", bad]]), "all"));
});
test("私有插件可发预览, 同版本不能混用渠道或忽略异常响应", () => {
	const [p] = select(packages, "ext@1.2.3-pre");
	assert.equal(p.preview, true);
	assert.equal(openVsx(null, p), false);
	assert.equal(openVsx({ version: p.version, preRelease: true }, p), true);
	assert.throws(() => openVsx({ version: p.version, preRelease: false }, p));
	assert.throws(() => marketplace("{}", p));
	assert.throws(() =>
		marketplace(JSON.stringify({ versions: [{ version: p.version, properties: [] }] }), p)
	);
	assert.equal(marketplace('{"versions":[]}', p), false);
});
test("只取对应版本并将相对链接固定到发布提交", () => {
	for (const title of ["[1.0.0]", "1.0.0", "v1.0.0"]) {
		const body = notes(
			`## ${title} 日期\n\n[说明](./a.md)\n## 0.9.0\nold`,
			"1.0.0",
			"packages/core/CHANGELOG.md",
			"a/b",
			"sha"
		);
		assert.equal(body, "[说明](https://github.com/a/b/blob/sha/packages/core/a.md)");
	}
	assert.throws(() => notes("## 1.0.0\n", "1.0.0"));
});

test("发布只合并同 SHA 的 main 推送及手动成功包, 不以其他任务代替", async () => {
	const push = {
		head_sha: "abc",
		head_branch: "main",
		event: "push",
		status: "completed",
		conclusion: "success",
		name: "packages/easy-ie8",
	};
	const other = { ...push, name: "packages/unrelated" };
	const runs = [
		push,
		{ ...push, event: "workflow_dispatch", name: "packages/easy-np / 24.x" },
		{ ...other, event: "pull_request" },
		{ ...other, head_sha: "old" },
		{ ...other, head_branch: "dev" },
		{ ...other, conclusion: "failure" },
		{ ...other, status: "in_progress" },
	];
	const { covered, pending } = await ciCoverage("abc", runs, async run => [
		{ name: run.name, conclusion: "success" },
		{ name: "packages/skipped", conclusion: "skipped" },
		{ name: "apps/playground", conclusion: "success" },
	]);
	assert.deepEqual([...covered], ["easy-ie8", "easy-np"]);
	assert.equal(pending, true);
	const legacy = await ciCoverage("abc", [push], async () => [
		{ name: "generic (easy-ie8)", conclusion: "success" },
		{ name: "test (easy-npd, 24.x)", conclusion: "success" },
	]);
	assert.deepEqual([...legacy.covered], ["easy-ie8", "easy-npd"]);
});
