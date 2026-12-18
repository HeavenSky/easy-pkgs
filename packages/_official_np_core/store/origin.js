// 项目状态只按内容摘要引用不可变来源. 无 SQLite 或提交失败时, 同一记录随安装阶段原子写入 JSON.
"use strict";

const { createHash } = require("node:crypto");
const sqlite = require("./sqlite");

const schema = `CREATE TABLE origins (
	id TEXT PRIMARY KEY, archive TEXT NOT NULL, registry TEXT NOT NULL,
	name TEXT NOT NULL, version TEXT NOT NULL, resolved TEXT NOT NULL
)`;
const open = (store, write) => sqlite.open(store, "state.db", 0x4e505331, schema, write);
const batches = new Map();

// 脚本审批只使用项目记录的声明者, 不能让包内同名字段覆盖它.
exports.attach = (pkg, source) => {
	if (!source) return pkg;
	for (const field of ["_from", "_resolved", "_contentHash", "_scriptsOwner"]) {
		if (typeof source[field] === "string") pkg[field] = source[field];
		else delete pkg[field];
	}
	delete pkg._npdRegistryIdentity;
	delete pkg._npdRegistry;
	delete pkg._npRegistry;
	delete pkg._npArchive;
	return pkg;
};

function fields({ archive, registry, name, version, resolved }) {
	return [archive, registry, name, version, resolved];
}

function digest(record) {
	return createHash("sha256")
		.update(JSON.stringify(fields(record)))
		.digest("hex");
}

exports.record = (pkg, registry, archive) => ({
	archive,
	registry,
	name: pkg.name,
	version: pkg.version,
	resolved: pkg.dist.tarball.split(/[?#]/, 1)[0],
});

function commit(store, batch) {
	batches.delete(store);
	let db;
	let committed = false;
	try {
		db = open(store, true);
		if (!db) return;
		db.exec("BEGIN IMMEDIATE");
		const insert = db.prepare("INSERT OR IGNORE INTO origins VALUES (?,?,?,?,?,?)");
		for (const { id, record } of batch) insert.run(id, ...fields(record));
		db.exec("COMMIT");
		committed = true;
	} catch {
		// 关闭连接会回滚未提交的事务, 不把悬空引用写入安装状态.
	} finally {
		try {
			db?.close();
		} catch {}
		for (const { id, record, resolve } of batch) resolve(committed ? id : record);
	}
}

exports.save = (store, record) => {
	if (!sqlite.supported()) return record;
	let batch = batches.get(store);
	if (!batch) {
		batch = [];
		batches.set(store, batch);
		setImmediate(commit, store, batch);
	}
	return new Promise(resolve => batch.push({ id: digest(record), record, resolve }));
};

exports.read = (store, state) => {
	const ref = state?.origin;
	if (!ref) return;
	let db;
	try {
		let record = ref;
		if (typeof ref === "string") {
			db = open(store, false);
			if (!db) return;
			record = db.prepare("SELECT * FROM origins WHERE id=?").get(ref);
			if (!record || digest(record) !== ref) return;
		}
		if (record.archive === state.archive) return record;
	} catch {
		return;
	} finally {
		try {
			db?.close();
		} catch {}
	}
};
