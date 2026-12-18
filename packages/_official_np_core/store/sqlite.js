// 只打开本地、归当前用户所有且协议匹配的 SQLite 文件, 不接管已有的其他数据库.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

function sqlite() {
	try {
		const driver = process.getBuiltinModule?.("node:sqlite");
		return driver?.Database || driver?.DatabaseSync;
	} catch {
		return undefined;
	}
}

function own(file, directory) {
	const stat = fs.lstatSync(file);
	return (
		(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1) &&
		(!process.getuid || (stat.uid === process.getuid() && !(stat.mode & 0o022)))
	);
}

function local(root) {
	if (!own(root, true)) return false;
	if (process.platform === "win32") return !root.startsWith("\\\\");
	// 仅在已识别的本地文件系统上启用 WAL.
	const type = fs.statfsSync(root).type >>> 0;
	return process.platform === "darwin"
		? [17, 26].includes(type)
		: [0xef53, 0x58465342, 0x9123683e, 0x794c7630, 0x1021994].includes(type);
}

function open(root, name, appId, schema, writable, wal = false) {
	const Database = sqlite();
	if (!Database || !local(root)) return;
	const file = path.join(root, name);
	for (const suffix of ["-wal", "-shm", "-journal"]) {
		if (fs.existsSync(file + suffix) && !own(file + suffix, false)) return;
	}
	const create = writable && !fs.existsSync(file);
	if (create) fs.closeSync(fs.openSync(file, "wx", 0o600));
	if (!own(file, false)) return;
	if (writable && !create) {
		const existing = open(root, name, appId, schema, false);
		if (!existing) return;
		existing.close();
	}
	const db = new Database(file, { readOnly: !writable });
	try {
		db.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=200");
		if (create) {
			if (wal) db.exec("PRAGMA journal_mode=WAL");
			db.exec(`
				BEGIN IMMEDIATE;
				PRAGMA application_id=${appId};
				PRAGMA user_version=1;
				${schema};
				COMMIT`);
		} else if (
			db.prepare("PRAGMA application_id").get().application_id !== appId ||
			db.prepare("PRAGMA user_version").get().user_version !== 1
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
exports.supported = () => !!sqlite();
