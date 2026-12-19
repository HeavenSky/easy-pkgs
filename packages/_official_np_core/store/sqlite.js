// 只使用本地 SQLite 文件. 全局索引的写权限仅由持有写锁的进程申请.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { AsyncLocalStorage } = require("node:async_hooks");

// libsql 的预编译语句可能在 close() 后继续持有文件, Windows 无法立即替换或删除.
// 将本地文件挂接到空连接, 用 DETACH 明确释放句柄, 不需要等待垃圾回收.
function portable(file, readOnly, init = false, snapshot = false) {
	const Database = require("libsql");
	const url = pathToFileURL(file);
	url.searchParams.set("mode", readOnly ? "ro" : "rw");
	if (readOnly && snapshot) url.searchParams.set("immutable", "1");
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

function valid(stat, directory) {
	return (
		(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1) &&
		(!process.getuid || (stat.uid === process.getuid() && !(stat.mode & 0o022)))
	);
}

function own(file, directory) {
	return valid(fs.lstatSync(file), directory);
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
		// BSD stat 的 %T 是文件类型标记, 不能用它识别挂载卷.
		const args = mac
			? ["-P", "-t", "apfs,hfs", path.resolve(root)]
			: ["-f", "-c", "%T", "--", root];
		try {
			const exec = require("node:child_process").execFileSync;
			const type = exec(mac ? "/bin/df" : "/usr/bin/stat", args, {
				encoding: "utf8",
				timeout: 1500,
				stdio: ["ignore", "pipe", "ignore"],
			});
			allowed = mac
				? /^\/dev\/disk\d+(?:s\d+)*\s/m.test(type)
				: /^(ext2\/ext3|xfs|btrfs|overlayfs|tmpfs)$/.test(type.trim());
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

function inspect(root, file, wal) {
	if (wal ? !local(root) : !own(root, true)) return;
	for (const suffix of ["-wal", "-shm", "-journal"]) {
		const stat = fs.lstatSync(file + suffix, { throwIfNoEntry: false });
		if (stat && !valid(stat, false)) return;
	}
	let stat = fs.lstatSync(file, { throwIfNoEntry: false });
	if (!stat) return null;
	// 首个写者用 link 发布后到 unlink 临时名之间, 同一文件短暂有两个名字.
	// 只重读元信息, 不重放事务, 也不允许持久硬链接通过校验.
	if (stat.isFile() && stat.nlink === 2) {
		const pause = new Int32Array(new SharedArrayBuffer(4));
		for (const ms of [1, 2, 4, 8, 16, 32]) {
			Atomics.wait(pause, 0, 0, ms);
			const next = fs.lstatSync(file, { throwIfNoEntry: false });
			if (!next || next.ino !== stat.ino || next.dev !== stat.dev) return;
			stat = next;
			if (stat.nlink !== 2) break;
		}
	}
	if (valid(stat, false)) return stat;
}

function open(root, name, appId, schema, writable, wal = false) {
	const file = path.join(root, name);
	let stat = inspect(root, file, wal);
	if (stat === undefined) return;
	if (!stat) {
		if (!writable) return;
		create(file, appId, schema, wal);
		stat = inspect(root, file, wal);
		if (!stat) return;
	}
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
		const statements = new Map();
		return {
			schema: db.schema || "main",
			dev: stat.dev,
			ino: stat.ino,
			exec: sql => db.exec(sql),
			prepare(sql) {
				if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
				return statements.get(sql);
			},
			close() {
				statements.clear();
				db.close();
			},
		};
	} catch (error) {
		db.close();
		throw error;
	}
}

// 两个独立打包的安装器在同一进程内也可能并发运行. 只共享连接, 不共享事务或查询结果.
const poolKey = Symbol.for("easy-pkgs.sqlite.pool.v1");
const pool =
	globalThis[poolKey] ||
	(globalThis[poolKey] = { scopes: new AsyncLocalStorage(), files: new Map() });

function discard(file, entry) {
	if (pool.files.get(file) !== entry) return;
	pool.files.delete(file);
	entry.db.close();
}

exports.release = () => {
	const scope = pool.scopes.getStore();
	if (!scope || scope.closed) return;
	scope.closed = true;
	let failure;
	for (const file of scope.files) {
		const entry = pool.files.get(file);
		if (entry && entry.users.delete(scope) && !entry.users.size) {
			try {
				discard(file, entry);
			} catch (error) {
				failure = error;
			}
		}
	}
	if (failure) throw failure;
};

exports.commitSamples = () => pool.scopes.getStore()?.commitSamples;

exports.withPool = work =>
	pool.scopes.run({ files: new Set(), commitSamples: new Map() }, async () => {
		try {
			return await work();
		} finally {
			exports.release();
		}
	});

exports.acquire = (root, name, appId, schema, writable, wal = false) => {
	const scope = pool.scopes.getStore();
	if (!scope || scope.closed) return exports.open(root, name, appId, schema, writable, wal);
	const file = path.resolve(root, name);
	let entry = pool.files.get(file);
	if (entry) {
		const stat = inspect(root, file, wal);
		if (
			!stat ||
			stat.dev !== entry.db.dev ||
			stat.ino !== entry.db.ino ||
			(writable && !entry.writable)
		) {
			discard(file, entry);
			entry = null;
		}
	}
	if (!entry) {
		const db = exports.open(root, name, appId, schema, writable, wal);
		if (!db) return;
		const handle = {
			exec: db.exec,
			prepare: db.prepare,
			close() {},
			discard: () => discard(file, entry),
		};
		entry = { db, writable, users: new Set(), handle };
		pool.files.set(file, entry);
	}
	scope.files.add(file);
	entry.users.add(scope);
	return entry.handle;
};

exports.own = own;
exports.local = local;
exports.open = open;
exports.portable = portable;
