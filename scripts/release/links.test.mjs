// 相对链接、图片、代码样本与缺失提交的发布回归.
import assert from "node:assert/strict";
import { test } from "node:test";
import { links } from "./links.mjs";
const rewrite = input => links(input, "packages/demo/CHANGELOG.md", "abc123", "example/repo");
test("相对链接和图片使用发布提交, 并保留查询参数与锚点", () => {
	const result = rewrite(
		[
			'[用法](./docs/guide.md?mode=full#prune "短标题")',
			"[许可证](../../LICENSE)",
			"[本页](#release-notes)",
			"![界面](./docs/images/界面.png)",
			"[空格](<./docs/a b.md>)",
		].join("\n")
	);
	const blob = "https://github.com/example/repo/blob/abc123";
	assert.equal(
		result,
		[
			`[用法](${blob}/packages/demo/docs/guide.md?mode=full#prune "短标题")`,
			`[许可证](${blob}/LICENSE)`,
			`[本页](${blob}/packages/demo/CHANGELOG.md#release-notes)`,
			"![界面](https://raw.githubusercontent.com/example/repo/abc123/packages/demo/docs/images/%E7%95%8C%E9%9D%A2.png)",
			`[空格](<${blob}/packages/demo/docs/a%20b.md>)`,
		].join("\n")
	);
});

test("外部链接和代码样例保持原文", () => {
	const input = [
		"[外部](https://example.com/file.md)",
		"[协议相对](//example.com/file.md)",
		"`[内联](./file.md)`",
		"```md",
		"[代码块](./file.md)",
		"```",
	].join("\n");
	assert.equal(rewrite(input), input);
});

test("缺少发布提交时拒绝生成链接", () => {
	assert.throws(() => links("text", "CHANGELOG.md", "", "example/repo"), /发布提交/);
});
