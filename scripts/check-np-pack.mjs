// 按发布顺序打包并预热独立 npm 缓存, 再离线验证两个安装器的核心清单和实际入口.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const root = path.join(import.meta.dirname, "../packages");
const core = path.join(root, "_official_np_core");
const read = file => fs.readFileSync(file, "utf8");
const metadata = dir => JSON.parse(read(path.join(dir, "package.json")));
const { files } = createRequire(import.meta.url)("./build-np-core.cjs");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "np-pack-")));

function run(cwd, bin, args, env = process.env) {
	return execFileSync(bin, args, { cwd, env, encoding: "utf8", timeout: 60000 });
}

const install = [
	"install",
	"--offline",
	"--ignore-scripts",
	"--no-audit",
	"--no-fund",
	"--cache",
	path.join(tmp, "npm-cache"),
];

function checkPackage(name) {
	const source = path.join(root, name);
	const pkg = metadata(source);
	const stage = path.join(tmp, name);
	fs.mkdirSync(stage);
	for (const file of ["package.json", "package-lock.json", ...pkg.files]) {
		if (file === "npm-shrinkwrap.json") continue;
		fs.cpSync(path.join(source, file), path.join(stage, file), { recursive: true });
	}
	run(stage, process.execPath, [path.join(import.meta.dirname, "shrinkwrap.mjs")]);
	const [packed] = Object.values(
		JSON.parse(run(stage, "npm", ["pack", "--json", "--ignore-scripts"]))
	);
	const included = packed.files.map(file => file.path);
	assert.ok(
		included.includes("npm-shrinkwrap.json"),
		"发布包缺少 npm-shrinkwrap.json, 请用发布工作流的 Node 24 / npm 11 构建"
	);
	assert.deepEqual(
		included.filter(file => file.startsWith("lib/_core/")).sort(),
		[...files, "np-core-files.json"].map(file => "lib/_core/" + file).sort()
	);
	const project = fs.mkdtempSync(path.join(tmp, "installed-"));
	fs.writeFileSync(path.join(project, "package.json"), '{"name":"local","private":true}');
	const archive = path.join(stage, packed.filename);
	// npm ci 按锁文件拉取 tgz, 不一定留有 npm install 解析依赖范围需要的元数据.
	const warm = fs.mkdtempSync(path.join(tmp, "warm-"));
	fs.copyFileSync(path.join(project, "package.json"), path.join(warm, "package.json"));
	run(warm, "npm", [...install.filter(arg => arg !== "--offline"), archive]);
	run(project, "npm", [...install, archive]);
	const dir = path.join(project, "node_modules", name);
	const hash = createHash("sha256");
	for (const file of files) {
		const data = read(path.join(dir, "lib/_core", file));
		assert.equal(data, read(path.join(core, file)), file);
		hash.update(file).update(data);
	}
	assert.deepEqual(metadata(dir).dependencies, pkg.dependencies);
	const local = createRequire(path.join(project, "package.json"));
	for (const dep of Object.keys(pkg.dependencies)) {
		const resolved = createRequire(path.join(dir, "package.json")).resolve(dep);
		assert.ok(resolved.startsWith(project + path.sep), dep);
	}
	const api = local(name);
	assert.equal(api.installLocal, api);
	assert.equal(typeof api, "function");
	const cwd = fs.mkdtempSync(path.join(tmp, "app-"));
	const fixture = path.join(cwd, "leaf");
	fs.mkdirSync(fixture);
	fs.writeFileSync(path.join(fixture, "package.json"), '{"name":"leaf","version":"1.0.0"}');
	fs.writeFileSync(path.join(fixture, "index.js"), "module.exports = 42;");
	fs.writeFileSync(
		path.join(cwd, "package.json"),
		'{"name":"demo","version":"1.0.0","dependencies":{"leaf":"file:./leaf"}}'
	);
	const env = { HOME: cwd, PATH: process.env.PATH, TMPDIR: tmp };
	const cli = (entry, ...args) =>
		run(cwd, process.execPath, [path.join(dir, entry), ...args], env);
	for (const entry of Object.values(pkg.bin)) assert.match(cli(entry, "-h"), /Usage:/);
	for (const shell of ["bash", "zsh"]) {
		assert.match(cli("bin/x.js", "completions", shell), /_easy_np/);
	}
	cli("bin/x.js", "install", "--offline", "--ignore-scripts");
	assert.equal(createRequire(path.join(cwd, "package.json"))("leaf"), 42);
	const digest = hash.digest("hex");
	console.log(name, packed.integrity, digest);
	return { digest, archive };
}

try {
	const installers = ["easy-np", "easy-npd"].map(checkPackage);
	assert.equal(installers[0].digest, installers[1].digest);
	for (const order of [installers, [...installers].reverse()]) {
		const prefix = fs.mkdtempSync(path.join(tmp, "global-"));
		for (const { archive } of order) {
			run(prefix, "npm", [...install, "-g", "--prefix", prefix, archive]);
		}
		for (const bin of ["np", "np-x", "npd", "npd-x"]) {
			const output = run(prefix, path.join(prefix, "bin", bin), ["-v"], {
				HOME: prefix,
				PATH: process.env.PATH,
				TMPDIR: tmp,
			});
			assert.ok(output.startsWith(bin + " v"));
		}
	}
} finally {
	fs.rmSync(tmp, { recursive: true, force: true });
}
