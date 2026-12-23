// 从安装器包目录运行. 只替换由本工具生成且未被修改的 lib/_core.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { builtinModules } = require("node:module");

const files = [
	"cli/commands.js",
	"cli/shells.js",
	"cli/options.js",
	"cli/query.js",
	"plan/inspect.js",
	"plan/files.js",
	"plan/incremental.js",
	"registry/inventory.js",
	"cli/candidates.js",
	"cli/completions.js",
	"spec/npa.js",
	"spec/alias.js",
	"spec/project.js",
	"lock/lock_url.js",
	"lock/np_lock.js",
	"registry/identity.js",
	"registry/digest.js",
	"registry/metadata.js",
	"registry/manifest_index.js",
	"registry/prefetch.js",
	"registry/schedule.js",
	"store/binary.js",
	"store/sqlite.js",
	"store/origin.js",
	"registry/client.js",
	"registry/git.js",
	"registry/http.js",
	"registry/proxy.js",
	"registry/mirror.js",
	"cli/runtime.js",
	"cli/install_progress.js",
	"cli/script_progress.js",
	"cli/script_progress_hook.js",
	"plan/prune.js",
	"spec/dependency_types.js",
	"registry/versions.js",
	"plan/scripts.js",
	"plan/resolution.js",
	"cli/config.js",
	"cli/approve_scripts.js",
	"cli/install.js",
	"cli/profile.js",
	"plan/session.js",
	"store/packages.js",
	"cli/environment.js",
	"store/state.js",
	"plan/graph.js",
	"store/raw.js",
	"store/copy.js",
];
const targets = ["easy-np", "easy-npd"];
const marker = "np-core-files.json";

function checkDirectory(dir) {
	if (!fs.lstatSync(dir).isDirectory()) throw new Error(`不是普通目录: ${dir}`);
}

function digest(data) {
	return createHash("sha256").update(data).digest("hex");
}

function inventory(dir) {
	const hashes = {};
	function visit(rel) {
		const full = path.join(dir, rel);
		checkDirectory(full);
		for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
			const file = rel ? rel + "/" + entry.name : entry.name;
			if (entry.isDirectory()) {
				hashes[file + "/"] = null;
				visit(file);
			} else if (entry.isFile() && file !== marker) {
				hashes[file] = digest(fs.readFileSync(path.join(dir, file)));
			} else if (!entry.isFile()) {
				throw new Error(`拒绝特殊文件: ${file}`);
			}
		}
	}
	visit("");
	return JSON.stringify(hashes, Object.keys(hashes).sort(), 2) + "\n";
}

function verify(dir) {
	const actual = inventory(dir);
	if (fs.readFileSync(path.join(dir, marker), "utf8") !== actual) {
		throw new Error("lib/_core 中有未登记或修改过的文件, 请先备份并移走该目录");
	}
}

function build(packages, name, inputs = files) {
	const source = path.join(packages, "_official_np_core");
	if (!targets.includes(name)) {
		throw new Error("请从 easy-np 或 easy-npd 包目录运行 npm run build");
	}
	checkDirectory(source);
	const lib = path.join(packages, name, "lib");
	checkDirectory(path.join(packages, name));
	checkDirectory(lib);
	const dependencies = targets.map(
		name => require(path.join(packages, name, "package.json")).dependencies
	);
	const stage = fs.mkdtempSync(path.join(lib, ".np-build-"));
	const output = path.join(lib, "_core");
	try {
		const next = path.join(stage, "next");
		fs.mkdirSync(next);
		for (const file of inputs) {
			if (!/^(?:[a-z_]+\/)*[a-z_]+\.js$/.test(file)) throw new Error(`非法路径: ${file}`);
			const input = path.join(source, file);
			if (fs.realpathSync(input) !== input || !fs.lstatSync(input).isFile()) {
				throw new Error(`拒绝非源码文件: ${file}`);
			}
			const data = fs.readFileSync(input);
			const code = data.toString("utf8");
			for (const match of code.matchAll(/\brequire\s*\(\s*(?:(["'])([^"']+)\1\s*\))?/g)) {
				const id = match[2];
				if (id && builtinModules.includes(id.replace(/^node:/, ""))) continue;
				if (id && id.startsWith(".")) {
					const resolved = path.posix.join(path.posix.dirname(file), id);
					if (inputs.includes(resolved) || inputs.includes(resolved + ".js")) continue;
				} else if (
					id &&
					dependencies.every(deps => Object.prototype.hasOwnProperty.call(deps, id))
				) {
					continue;
				}
				throw new Error(`${file}: 未声明的核心依赖 ${id || "(动态加载)"}`);
			}
			const dest = path.join(next, file);
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			fs.writeFileSync(dest, data, { flag: "wx" });
		}
		fs.writeFileSync(path.join(next, marker), inventory(next));
		verify(next);
		const old = path.join(stage, "old");
		if (fs.existsSync(output)) {
			verify(output);
			fs.renameSync(output, old);
		}
		try {
			fs.renameSync(next, output);
		} catch (err) {
			if (fs.existsSync(old)) fs.renameSync(old, output);
			throw err;
		}
	} finally {
		fs.rmSync(stage, { recursive: true, force: true });
	}
}

module.exports = { files, build };
if (require.main === module) {
	const packages = path.resolve(__dirname, "../../packages");
	if (path.dirname(process.cwd()) !== packages) throw new Error("请在安装器包目录运行 build");
	build(packages, path.basename(process.cwd()));
}
