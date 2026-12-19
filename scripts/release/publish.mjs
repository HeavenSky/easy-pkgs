// 只发布已保存的归档; 不安装工作区依赖, 不运行包的生命周期脚本.
import { createHash } from "node:crypto";
import { readFileSync, appendFileSync } from "node:fs";
import { json, run } from "./io.mjs";
import { marketplace, openVsx } from "./channels.mjs";

const { CHANNEL, PLAN, OVSX_PAT, VSCE_PAT, GITHUB_STEP_SUMMARY } = process.env;
for (const item of JSON.parse(PLAN)) {
	const { extension, tag, version, name, publisher, asset, preview } = item;
	const path = "./bundle/" + asset;
	let exists;
	if (CHANNEL === "npm" && !extension) {
		const registry = `https://registry.npmjs.org/${encodeURIComponent(name)}/${version}`;
		const data = await json(registry, { missing: true });
		exists = data !== null;
		if (exists) {
			const integrity =
				"sha512-" + createHash("sha512").update(readFileSync(path)).digest("base64");
			if (
				data.name !== name ||
				data.version !== version ||
				data.dist?.integrity !== integrity
			)
				throw Error(`npm 同版本内容不一致: ${tag}`);
		} else
			run(
				"npm",
				[
					"publish",
					path,
					"--ignore-scripts",
					"--provenance",
					"--access",
					"public",
					"--tag",
					preview ? "next" : "latest",
				],
				{ stdio: "inherit" }
			);
	} else if (CHANNEL === "marketplace" && extension) {
		if (!VSCE_PAT) throw Error("缺少 VSCE_PAT");
		const cmd = ".github/marketplace/node_modules/.bin/vsce";
		exists = marketplace(
			run(cmd, ["show", publisher + "." + name, "--json"], { maxBuffer: 8388608 }),
			item
		);
		if (!exists) run(cmd, ["publish", "--packagePath", path], { stdio: "inherit" });
	} else if (CHANNEL === "open-vsx" && extension) {
		if (!OVSX_PAT) {
			console.log("未启用 Open VSX");
			continue;
		}
		const data = await json(`https://open-vsx.org/api/${publisher}/${name}/${version}`, {
			missing: true,
		});
		exists = openVsx(data, item);
		if (!exists)
			run(".github/marketplace/node_modules/.bin/ovsx", ["publish", path], {
				stdio: "inherit",
			});
	} else continue;
	const result = `${tag} / ${CHANNEL}: ${exists ? "已存在" : "发布成功"}`;
	console.log(result);
	appendFileSync(GITHUB_STEP_SUMMARY, "- " + result + "\n");
}
