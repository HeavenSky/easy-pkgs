// 读写两个安装器共用的 v1 锁, 布局相关处理由调用方提供.
"use strict";

const path = require("node:path");
const fs = require("node:fs/promises");
const npa = require("npm-package-arg");

const lockUrl = require("./lock_url");

const LOCKFILE_NAME = "np-lock.json";
const LOCKFILE_VERSION = 1;
// 已由其他包管理器锁定版本的项目不生成 np-lock.json, 避免两份锁文件互相矛盾
const FOREIGN_LOCKFILES = [
	"npm-shrinkwrap.json",
	"package-lock.json",
	"pnpm-lock.yaml",
	"yarn.lock",
	"bun.lock",
	"bun.lockb",
];

function keyOf(name, spec) {
	lockUrl.assertDeclaration(spec);
	if (spec.startsWith("workspace:")) return null;
	const arg = npa(`${name}@${spec}`);
	if (arg.type === "alias") return npa(`${arg.subSpec.name}@${arg.subSpec.fetchSpec}`).raw;
	if (arg.type === "file" || arg.type === "directory") return null;
	return arg.raw;
}

module.exports = utils => {
	const lock = { LOCKFILE_NAME, keyOf };
	lock.exists = root => utils.exists(path.join(root, LOCKFILE_NAME));

	// 返回 root 下存在的其他包管理器锁文件名, 按 FOREIGN_LOCKFILES 顺序(npm-shrinkwrap.json 排在 package-lock.json 之前, 与 npm 读取优先级一致)
	lock.foreignLockfiles = async root => {
		const found = [];
		for (const name of FOREIGN_LOCKFILES) {
			if (await utils.exists(path.join(root, name))) found.push(name);
		}
		return found;
	};

	// 返回 { 'name@spec': manifest }; 文件损坏或版本不支持时报错, 不静默回退为联网解析
	lock.read = async (root, snapshot) => {
		const file = path.join(root, LOCKFILE_NAME);
		let data;
		try {
			const text = await fs.readFile(file, "utf8");
			data = JSON.parse(text);
			if (snapshot) snapshot.text = text;
		} catch (err) {
			throw utils.userError(`Cannot read valid JSON from ${file}`, { cause: err });
		}
		if (
			!data ||
			data.lockfileVersion !== LOCKFILE_VERSION ||
			Array.isArray(data.packages) ||
			!data.packages ||
			typeof data.packages !== "object"
		) {
			throw utils.userError(
				`${file} lockfileVersion ${data?.lockfileVersion} is not supported, expected ${LOCKFILE_VERSION}`
			);
		}
		for (const [key, entry] of Object.entries(data.packages)) {
			if (lockUrl.legacyEntryHasCredentials(key, entry)) {
				throw utils.userError(
					"np-lock.json contains legacy URL credentials. Move dependency authentication to source-specific configuration, remove the affected entries from your local lockfile, and regenerate it online. Rotate any previously shared credentials before reuse."
				);
			}
		}
		return data.packages;
	};

	lock.lookup = (tree, raw) => {
		lockUrl.assertDeclaration(raw);
		return Object.prototype.hasOwnProperty.call(tree, raw) ? tree[raw] : undefined;
	};

	// 内容不变时不写盘; 返回是否写入
	lock.write = async (root, packages, snapshot) => {
		const sorted = Object.create(null);
		for (const key of Object.keys(packages).sort()) {
			lockUrl.assertDeclaration(key);
			const entry = utils.omitPackage(packages[key]);
			lockUrl.assertManifest(entry, true);
			lockUrl.assertDeclaration(entry._resolved);
			if (entry.dist?.tarball && npa(key).registry)
				entry.dist = lockUrl.registryDist(entry.dist);
			else lockUrl.assertDeclaration(entry.dist?.tarball);
			if (lockUrl.legacyEntryHasCredentials(key, entry)) {
				throw utils.userError(
					"np-lock.json cannot store embedded URL credentials. Move authentication out of the lockfile sources."
				);
			}
			sorted[key] = entry;
		}
		const content = `${JSON.stringify({ lockfileVersion: LOCKFILE_VERSION, packages: sorted }, null, 2)}\n`;
		const file = path.join(root, LOCKFILE_NAME);
		const read = () =>
			fs.readFile(file, "utf8").catch(err => {
				if (err.code !== "ENOENT") throw err;
				return null;
			});
		const previous = await read();
		if (previous === content) return false;
		const conflict = () =>
			utils.userError("np-lock.json changed during install; check the file and retry.");
		if (snapshot && previous !== snapshot.text) throw conflict();
		const stat = previous === null ? null : await fs.lstat(file);
		if (stat && !stat.isFile()) throw conflict();
		const guard = path.join(root, ".np-lock-write");
		try {
			await fs.mkdir(guard, { mode: 0o700 });
		} catch (err) {
			if (err.code !== "EEXIST") throw err;
			throw utils.userError(
				"np-lock.json is being written. Retry after other installs finish. If interrupted, check .np-lock-write before removing the stale guard."
			);
		}
		const next = path.join(guard, LOCKFILE_NAME);
		let created = false;
		try {
			if ((await read()) !== previous) throw conflict();
			const handle = await fs.open(next, "wx", stat ? stat.mode : 0o666);
			created = true;
			try {
				await handle.writeFile(content);
			} finally {
				await handle.close();
			}
			if ((await read()) !== previous) throw conflict();
			if (previous === null) await fs.link(next, file);
			else {
				await fs.rename(next, file);
				created = false;
			}
			return true;
		} finally {
			if (created) await fs.unlink(next);
			await fs.rmdir(guard);
		}
	};
	return lock;
};
