// 只使用本地 SQLite 文件. 全局索引的写权限仅由持有写锁的进程申请.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");

// libsql 的预编译语句可能在 close() 后继续持有文件, Windows 无法立即替换或删除.
// 将本地文件挂接到空连接, 用 DETACH 明确释放句柄, 不需要等待垃圾回收.
function portable(file, readOnly, init = false) {
	const Database = require("libsql");
	const url = pathToFileURL(file);
	url.searchParams.set("mode", readOnly ? "ro" : "rw");
	if (init) return new Database(url.href);
	const db = new Database(":memory:", { timeout: 3000 });
	try {
		db.prepare("ATTACH DATABASE ? AS disk").run(url.href);
	} catch (err) {
		db.close();
		throw err;
	}
	return {
		schema: "disk",
		exec: sql => db.exec(sql),
		prepare: sql => db.prepare(sql),
		close() {
			try {
				if (db.inTransaction) db.exec("ROLLBACK");
				db.exec("DETACH DATABASE disk");
			} finally {
				db.close();
			}
		},
	};
}

function connect(file, readOnly, init) {
	const driver = process.getBuiltinModule?.("node:sqlite");
	const Native = driver?.Database || driver?.DatabaseSync;
	return Native ? new Native(file, { readOnly }) : portable(file, readOnly, init);
}

function own(file, directory) {
	const stat = fs.lstatSync(file);
	return (
		(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1) &&
		(!process.getuid || (stat.uid === process.getuid() && !(stat.mode & 0o022)))
	);
}

const volumes = new Map();
function local(root) {
	if (!own(root, true)) return false;
	if (process.platform === "win32") return !root.startsWith("\\\\");
	const dev = fs.statSync(root).dev;
	if (volumes.has(dev)) return volumes.get(dev);
	let allowed;
	if (fs.statfsSync) {
		const type = fs.statfsSync(root).type >>> 0;
		allowed =
			process.platform === "darwin"
				? [17, 26].includes(type)
				: [0xef53, 0x58465342, 0x9123683e, 0x794c7630, 0x1021994].includes(type);
	} else {
		// Node 14 没有 statfsSync. 无法确认文件系统时不在该卷上启用共享 WAL.
		const mac = process.platform === "darwin";
		const args = mac ? ["-f", "%T", root] : ["-f", "-c", "%T", "--", root];
		try {
			const type = require("node:child_process").execFileSync("/usr/bin/stat", args, {
				encoding: "utf8",
				timeout: 1500,
				stdio: ["ignore", "pipe", "ignore"],
			});
			allowed = /^(apfs|hfs|ext2\/ext3|xfs|btrfs|overlayfs|tmpfs)$/.test(type.trim());
		} catch {
			allowed = false;
		}
	}
	volumes.set(dev, allowed);
	return allowed;
}

// 只发布建表事务已提交的文件. 同时首次安装时, link 不会替换先完成的数据库.
function create(file, appId, schema, wal) {
	const temp = file + "." + randomUUID() + ".tmp";
	fs.closeSync(fs.openSync(temp, "wx", 0o600));
	try {
		const db = connect(temp, false, true);
		try {
			db.exec(`PRAGMA application_id=${appId}; PRAGMA user_version=1;
				BEGIN IMMEDIATE; ${schema}; COMMIT`);
			if (wal) db.exec("PRAGMA journal_mode=WAL");
		} finally {
			db.close();
		}
		try {
			fs.linkSync(temp, file);
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
		}
	} finally {
		fs.unlinkSync(temp);
	}
}

function open(root, name, appId, schema, writable, wal = false) {
	if (wal ? !local(root) : !own(root, true)) return;
	const file = path.join(root, name);
	for (const suffix of ["-wal", "-shm", "-journal"]) {
		const sidecar = file + suffix;
		try {
			if (!own(sidecar, false)) return;
		} catch (err) {
			if (err.code !== "ENOENT") throw err;
		}
	}
	if (!fs.existsSync(file)) {
		if (!writable) return;
		create(file, appId, schema, wal);
	}
	if (!own(file, false)) return;
	const db = connect(file, !writable);
	try {
		db.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000");
		if (
			db.prepare(`PRAGMA ${db.schema || "main"}.application_id`).get().application_id !==
				appId ||
			db.prepare(`PRAGMA ${db.schema || "main"}.user_version`).get().user_version !== 1
		) {
			db.close();
			return;
		}
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}

exports.own = own;
exports.local = local;
exports.open = open;
exports.portable = portable;
