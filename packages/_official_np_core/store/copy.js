// 私有副本只使用写时复制或独立复制, 不将缓存 inode 链接进项目.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createHash } = require("node:crypto");
const run = promisify(execFile);
const unsupported = new Set(["ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EINVAL", "ENOTTY"]);
const capabilities = Symbol("clone capabilities");
const nativeQueue = Symbol("native copies");
const schedule = require("../registry/schedule");

function normal(stat) {
	return stat.isFile() && stat.nlink === 1 && !(stat.mode & 0o7000);
}

// 只枚举实际目录, 从不拿缓存清单中的字符串拼接源或目标路径.
exports.scan = root => {
	const entries = [];
	let size = 0;
	const hash = createHash("sha256");
	function visit(rel, depth) {
		const dir = path.join(root, rel);
		const parent = fs.lstatSync(dir);
		if (depth > 64 || !parent.isDirectory()) return false;
		for (const name of fs.readdirSync(dir).sort()) {
			const file = path.join(rel, name);
			const stat = fs.lstatSync(path.join(root, file));
			const directory = stat.isDirectory();
			if (!directory && !normal(stat)) return false;
			if (!directory) size += stat.size;
			if (size > 512 * 1024 * 1024 || entries.length >= 50000) return false;
			hash.update(
				JSON.stringify([
					file,
					directory,
					stat.size,
					stat.mode,
					stat.ino,
					stat.ctimeMs,
					stat.mtimeMs,
				])
			);
			entries.push({ file, directory, mode: stat.mode & 0o777 });
			if (directory && !visit(file, depth + 1)) return false;
		}
		return true;
	}
	if (!visit("", 0)) return null;
	return { entries, size, signature: hash.digest("hex") };
};

exports.copy = async (src, dest, tree, session) => {
	const devices = session[capabilities] || (session[capabilities] = new Map());
	const from = fs.statSync(src).dev;
	const to = fs.statSync(path.dirname(dest)).dev;
	let clone = process.platform !== "darwin" && from === to && devices.get(from) !== false;
	// Darwin 的 Node copyFile 可能只有 ENOSYS. cp -c 调用系统 clonefile,
	// 系统允许回退, 不能把 cp 的退出码记成已确认的 reflink 次数.
	if (
		process.platform === "darwin" &&
		from === to &&
		(tree.entries.length >= 32 || tree.size >= 256 * 1024)
	) {
		try {
			const signal = schedule.signal();
			const queue =
				session[nativeQueue] || (session[nativeQueue] = schedule.createQueue(4, 4, signal));
			await queue(from, async () => {
				const copying = run("/bin/cp", ["-cR", path.resolve(src), path.resolve(dest)], {
					timeout: 30000,
					env: { PATH: "/usr/bin:/bin" },
				});
				const detach = schedule.onAbort(signal, () => copying.child.kill());
				try {
					await copying;
				} finally {
					detach();
					schedule.check(signal);
				}
			});
			return "native";
		} catch (err) {
			if (err.code !== "ENOENT") throw err;
		}
	}
	await fs.promises.mkdir(dest);
	let cloned = 0;
	const files = [];
	for (const entry of tree.entries) {
		if (entry.directory) fs.mkdirSync(path.join(dest, entry.file));
		else files.push(entry);
	}
	async function copyFile({ file, mode }) {
		const source = path.join(src, file);
		const target = path.join(dest, file);
		if (clone) {
			try {
				await fs.promises.copyFile(
					source,
					target,
					fs.constants.COPYFILE_FICLONE_FORCE | fs.constants.COPYFILE_EXCL
				);
				cloned++;
				if (mode & process.umask()) await fs.promises.chmod(target, mode);
				return;
			} catch (err) {
				if (!unsupported.has(err.code)) throw err;
				clone = false;
				if (err.code !== "EXDEV") devices.set(from, false);
			}
		}
		await fs.promises.copyFile(source, target, fs.constants.COPYFILE_EXCL);
		if (mode & process.umask()) await fs.promises.chmod(target, mode);
	}
	// 同批写操作全部结束才允许调用方回收 staging.
	for (let i = 0; i < files.length; i += 8) {
		schedule.check();
		const batch = await Promise.allSettled(files.slice(i, i + 8).map(copyFile));
		const failed = batch.find(item => item.status === "rejected");
		if (failed) throw failed.reason;
	}
	return cloned ? "clone" : "copy";
};
