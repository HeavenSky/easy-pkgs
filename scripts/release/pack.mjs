// 只在无发布凭据的构建任务中执行包代码, 用最终归档验证消费端安装.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { run } from "./io.mjs";

export function pack(root, plan, out) {
	mkdirSync(out, { recursive: true });
	const pnpm = (args, cwd = root) =>
		run("pnpm", args, { cwd, stdio: "inherit", timeout: 900000 });
	pnpm([...plan.flatMap(p => ["--filter", p.name + "..."]), "--if-present", "run", "build"]);
	const tarballs = [],
		peers = {};
	for (const p of plan) {
		const cwd = join(root, "packages", p.dir);
		const asset = resolve(out, p.asset);
		if (p.extension) {
			pnpm(["run", "check"], cwd);
			pnpm(["run", "package", ...(p.preview ? ["--pre-release"] : [])], cwd);
			copyFileSync(join(cwd, "artifacts", `${p.name}-${p.version}.vsix`), asset);
			const pkg = JSON.parse(run("unzip", ["-p", asset, "extension/package.json"]));
			const xml = run("unzip", ["-p", asset, "extension.vsixmanifest"]);
			if (
				pkg.publisher !== p.publisher ||
				pkg.name !== p.name ||
				pkg.version !== p.version ||
				xml.includes("Microsoft.VisualStudio.Code.PreRelease") !== p.preview
			)
				throw Error(`VSIX 身份或渠道错误: ${p.tag}`);
			continue;
		}
		pnpm(["pack", "--out", asset], cwd);
		const pkg = JSON.parse(run("tar", ["-xzOf", asset, "package/package.json"]));
		if (
			pkg.name !== p.name ||
			pkg.version !== p.version ||
			pkg.private ||
			JSON.stringify(pkg).includes('"workspace:')
		)
			throw Error(`无效的 npm 产物: ${p.tag}`);
		if (pkg.files?.includes("npm-shrinkwrap.json"))
			run("tar", ["-tzf", asset, "package/npm-shrinkwrap.json"]);
		Object.assign(peers, pkg.peerDependencies);
		tarballs.push(asset);
	}
	if (!tarballs.length) return;
	const cwd = mkdtempSync(join(out, "smoke-"));
	try {
		writeFileSync(join(cwd, "package.json"), '{"private":true}');
		const deps = Object.entries(peers)
			.filter(([k]) => !plan.some(p => p.name === k))
			.map(([k, v]) => k + "@" + v);
		run(
			"npm",
			["install", "--ignore-scripts", "--no-audit", "--no-fund", ...tarballs, ...deps],
			{ cwd, stdio: "inherit", timeout: 300000 }
		);
		for (const { name, extension } of plan) {
			if (extension) continue;
			const pkg = JSON.parse(readFileSync(join(cwd, "node_modules", name, "package.json")));
			if (pkg.main || pkg.exports || !pkg.bin)
				run(
					process.execPath,
					["--input-type=module", "-e", "await import(process.argv[1])", name],
					{ cwd }
				);
			const bins =
				typeof pkg.bin === "string" ? [name.split("/").at(-1)] : Object.keys(pkg.bin ?? {});
			for (const bin of bins)
				run(join(cwd, "node_modules/.bin", bin), ["--help"], { cwd, timeout: 15000 });
		}
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
}
