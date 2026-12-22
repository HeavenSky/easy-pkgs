// 按提交差异或手动目标生成 CI 矩阵.
import { execFileSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const installers = ["easy-np", "easy-npd"];
const styles = ["easy-comb", "easy-gonz"];
const shared = new Map([
	["packages/_official_np_core", installers],
	["packages/_official_style_suites", styles],
]);
const compat = {
	"easy-comb": ["14.19.3", "16.0.0", "16.17", "16", "18.3", "18", "20"],
	"easy-mok": ["16.17.0", "18", "20"],
	"easy-ie8": ["14.19.3", "16.0.0", "24"],
};

function projects() {
	return ["packages", "apps"].flatMap(root => {
		if (!existsSync(root)) return [];
		return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
			const dir = path.posix.join(root, entry.name);
			const manifest = path.join(dir, "package.json");
			if (!entry.isDirectory() || entry.name.startsWith(".") || !existsSync(manifest))
				return [];
			const pkg = JSON.parse(readFileSync(manifest, "utf8"));
			return [{ path: dir, name: entry.name, required: root === "packages" && !pkg.private }];
		});
	});
}

export function plan({ target, files }) {
	const manual = target !== undefined;
	const paths = new Set();
	for (const file of manual ? [] : files) {
		if (/(^|\/)docs?\/|\.(md|mdx|rst)$|\/(MIT-)?LICENSE(\.txt)?$/.test(file)) continue;
		const dir = file.split("/").slice(0, 2).join("/");
		paths.add(dir);
		for (const name of shared.get(dir) ?? []) paths.add("packages/" + name);
	}
	const selected = projects().filter(p => {
		if (shared.has(p.path)) return false;
		return manual ? target === "all" || target === p.name : paths.has(p.path);
	});
	if (manual && !selected.length) throw Error("未找到目标包, 请填写包目录名或 all");
	const has = name => selected.some(p => p.path === "packages/" + name);
	const sample = versions =>
		manual || versions.length <= 3
			? versions
			: [versions[0], versions[randomInt(1, versions.length - 1)], versions.at(-1)];
	const generic = selected
		.filter(p => !installers.includes(p.name) || p.path.startsWith("apps/"))
		.map(p => ({ ...p, compat: sample(compat[p.name] ?? []) }));
	const gonz = [];
	if (has("easy-gonz")) {
		const versions = sample([6, 8, 10, 12, 14, 16, 18, 20, 22]);
		while (versions.length) gonz.push(versions.splice(0, 3).join(" "));
	}
	const packages = installers.filter(has);
	const versions = packages.length ? sample(["14.19.3", "16.x", "18.x", "22.x", "24.x"]) : [];
	return {
		generic,
		gonz,
		official: styles.filter(has),
		installers: packages,
		linux: versions,
		windows: versions.filter(v => ["22.x", "24.x"].includes(v)),
	};
}

function changedFiles() {
	const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
	const pr = event.pull_request;
	const emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
	const range = pr
		? [pr.base.sha + "..." + pr.head.sha]
		: [/^0+$/.test(event.before) ? emptyTree : event.before, event.after];
	return execFileSync("git", ["diff", "--name-only", "-z", "--no-renames", ...range, "--"], {
		encoding: "utf8",
		timeout: 30000,
		maxBuffer: 16 * 1024 * 1024,
	}).split("\0");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const options =
		process.env.GITHUB_EVENT_NAME === "workflow_dispatch"
			? { target: process.env.TARGET?.trim() || "all" }
			: { files: changedFiles() };
	for (const [key, value] of Object.entries(plan(options)))
		console.log(`${key}=${JSON.stringify(value)}`);
}
