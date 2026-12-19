// 项目 SQLite 事务同时提交包来源、完成标记和脚本恢复点. 不从依赖自己的清单恢复状态.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const sqlite = require("./sqlite");
const origin = require("./origin");
const { createHash } = require("node:crypto");

const schema = `
CREATE TABLE origins (
	id TEXT PRIMARY KEY, archive TEXT NOT NULL, registry TEXT NOT NULL,
	name TEXT NOT NULL, version TEXT NOT NULL, resolved TEXT NOT NULL
);
CREATE TABLE instances (
	id TEXT PRIMARY KEY, done INTEGER, stage TEXT, scripts TEXT,
	archive TEXT, origin TEXT, content TEXT, links TEXT, context TEXT,
	request TEXT, resolved TEXT, hash TEXT, owner TEXT
);
CREATE TABLE branches (root TEXT PRIMARY KEY, policy TEXT NOT NULL, digest TEXT NOT NULL);
CREATE TABLE edges (
	project TEXT, parent TEXT, name TEXT, field TEXT, target TEXT, version TEXT,
	PRIMARY KEY(project,parent,name,field)
);
CREATE INDEX incoming ON edges(target);
CREATE TABLE snapshots (project TEXT PRIMARY KEY, digest TEXT NOT NULL);
`;

function database(store, write, recover) {
	if (write) fs.mkdirSync(store, { recursive: true });
	else if (!fs.existsSync(path.join(store, "state.db"))) return;
	// 崩溃或磁盘满后恢复热日志需要写权限. doctor 等只读查询不能发起恢复.
	const journal = recover && fs.existsSync(path.join(store, "state.db-journal"));
	const open = recover ? sqlite.acquire : sqlite.open;
	const db = open(store, "state.db", 0x4e505332, schema, write || journal);
	if (!db) throw new Error("Unexpected or unsafe state.db");
	return db;
}

function failure(cause) {
	const full = cause.code === "ENOSPC" || cause.errcode === 13 || cause.code === "SQLITE_FULL";
	const message = full
		? "Disk full. Free space before retrying the install."
		: "Cannot access installer state.db. Check free disk space, permissions, the SQLite driver and database integrity.";
	const error = new Error(message);
	error.code = full ? "ENOSPC" : "NP_STATE";
	error.cause = cause;
	error.userError = true;
	return error;
}

const SLOW_COMMIT_NS = 1000000n;
const BATCH_DELAY_MS = 2;
const SLOW_SAMPLES = 3;

function access(store, write, fn, recover = true, samples) {
	let db;
	try {
		db = database(store, write, recover);
		if (!db) return;
		if (write) db.exec("BEGIN IMMEDIATE");
		const result = fn(db);
		if (write) {
			const start = samples && process.hrtime.bigint();
			db.exec("COMMIT");
			if (samples) {
				const slow = process.hrtime.bigint() - start >= SLOW_COMMIT_NS;
				const score = (samples.get(store) || 0) + (slow ? 1 : -1);
				samples.set(store, Math.max(0, Math.min(SLOW_SAMPLES * 2, score)));
			}
		}
		return result;
	} catch (err) {
		if (write && db) {
			try {
				db.exec("ROLLBACK");
			} catch {}
		}
		db?.discard?.();
		throw failure(err);
	} finally {
		db?.close();
	}
}

const batches = new Map();

// 只有物化写入可主动等待合批. 计时在 BEGIN 前结束, 不持锁等待, 提交前不确认.
function queue(store, write, apply, materializing = false) {
	const key = (write ? "w:" : "r:") + store;
	let batch = batches.get(key);
	if (!batch) {
		batch = [];
		batches.set(key, batch);
		const samples = materializing && sqlite.commitSamples();
		const flush = () => {
			batches.delete(key);
			try {
				access(
					store,
					write,
					db => {
						for (const job of batch) job.result = job.apply(db.prepare);
					},
					true,
					samples
				);
				for (const job of batch) job.resolve(job.result);
			} catch (error) {
				for (const job of batch) job.reject(error);
			}
		};
		if (samples && samples.get(store) >= SLOW_SAMPLES) setTimeout(flush, BATCH_DELAY_MS);
		else setImmediate(flush);
	}
	return new Promise((resolve, reject) => batch.push({ apply, resolve, reject }));
}

function read(prepare, key) {
	const row = prepare("SELECT * FROM instances WHERE id=?").get(key);
	if (!row) return;
	const state = {};
	for (const k of ["stage", "scripts", "archive", "origin", "content", "links", "context"]) {
		if (row[k] != null) state[k] = row[k];
	}
	if (row.done != null) state.done = !!row.done;
	if (row.resolved != null) {
		state.source = { _from: row.request, _resolved: row.resolved };
		if (row.hash != null) state.source._contentHash = row.hash;
		if (row.owner != null) state.source._scriptsOwner = row.owner;
	}
	return state;
}

function put(prepare, key, state) {
	const record = state.origin;
	if (record && typeof record === "object") {
		state.origin = origin.digest(record);
		prepare("INSERT OR IGNORE INTO origins VALUES(?,?,?,?,?,?)").run(
			state.origin,
			record.archive,
			record.registry,
			record.name,
			record.version,
			record.resolved
		);
	}
	const source = state.source;
	prepare("INSERT OR REPLACE INTO instances VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
		key,
		state.done == null ? null : Number(state.done),
		state.stage ?? null,
		state.scripts ?? null,
		state.archive ?? null,
		state.origin ?? null,
		state.content ?? null,
		state.links ?? null,
		state.context ?? null,
		source?._from ?? null,
		source?._resolved ?? null,
		source?._contentHash ?? null,
		source?._scriptsOwner ?? null
	);
}

exports.create = locate => {
	async function location(dir) {
		const real = await fs.promises.realpath(dir).catch(err => {
			if (!["ENOENT", "ENOTDIR"].includes(err.code)) throw err;
			return path.resolve(dir);
		});
		return locate(real);
	}
	async function run(dir, write, fn, materializing = false) {
		const item = await location(dir);
		if (item) return queue(item.store, write, prepare => fn(prepare, item.key), materializing);
	}
	// 先解析完路径再统一入队, 避免 realpath 分批返回时把同一阶段拆成许多小事务.
	async function stages(dirs, apply) {
		const items = await Promise.all([...dirs].map(location));
		await Promise.all(
			items.map((item, i) =>
				item ? queue(item.store, true, prepare => apply(prepare, item.key, i)) : null
			)
		);
	}
	return {
		get: dir => run(dir, false, read),
		origin: dir =>
			run(dir, false, (prepare, key) => {
				const record = prepare(`SELECT o.* FROM origins o JOIN instances i
				ON i.origin=o.id AND i.archive=o.archive WHERE i.id=?`).get(key);
				if (record && origin.digest(record) === record.id) return record;
			}),
		update: (dir, patch) =>
			run(
				dir,
				true,
				(prepare, key) => {
					put(prepare, key, { ...read(prepare, key), ...patch });
				},
				patch.done === true
			),
		reset: dir => run(dir, true, (prepare, key) => put(prepare, key, { done: false }), true),
		finishSkipped: (tasks, stage, skipped) =>
			stages(
				tasks.map(task => task.dir),
				(prepare, key, i) => {
					prepare(`INSERT INTO instances (id, stage, scripts) VALUES (?, ?, ?)
						ON CONFLICT(id) DO UPDATE SET stage=excluded.stage,
						scripts=coalesce(excluded.scripts, instances.scripts)`).run(
						key,
						stage,
						skipped[i] ?? null
					);
				}
			),
		clearStages: dirs =>
			stages(dirs, (prepare, key) => {
				prepare("UPDATE instances SET stage=NULL WHERE id=? AND stage IS NOT NULL").run(
					key
				);
			}),
		keys: store =>
			access(store, false, db =>
				db
					.prepare("SELECT id FROM instances ORDER BY id")
					.all()
					.map(row => row.id)
			) || [],
		async removeEntries(store, shouldDrop) {
			if (!fs.existsSync(path.join(store, "state.db"))) return;
			return access(store, true, db => {
				const drop = db.prepare("DELETE FROM instances WHERE id=?");
				const unlink = db.prepare("DELETE FROM edges WHERE parent=? OR target=?");
				let removed = false;
				for (const { id } of db.prepare("SELECT id FROM instances").all()) {
					if (!shouldDrop(id.split("/")[0])) continue;
					unlink.run(id, id);
					drop.run(id);
					removed = true;
				}
				if (removed) db.exec("DELETE FROM snapshots; DELETE FROM branches");
				db.exec(
					"DELETE FROM origins WHERE id NOT IN (SELECT origin FROM instances WHERE origin IS NOT NULL)"
				);
			});
		},
	};
};

exports.incomplete = store =>
	access(
		store,
		false,
		db =>
			db
				.prepare("SELECT count(*) AS n FROM instances WHERE done=0 OR stage IS NOT NULL")
				.get().n,
		false
	) || 0;

exports.branches = (store, policy) =>
	access(store, false, db =>
		Object.fromEntries(
			db
				.prepare("SELECT root, digest FROM branches WHERE policy=?")
				.all(policy)
				.map(row => [row.root, row.digest])
		)
	) || {};

exports.save = (store, project, edges, policy, branches) =>
	access(store, true, db => {
		const hash = createHash("sha256")
			.update(JSON.stringify([edges, policy, branches]))
			.digest("hex");
		if (
			db.prepare("SELECT digest FROM snapshots WHERE project=?").get(project)?.digest === hash
		)
			return;
		db.prepare("INSERT OR REPLACE INTO snapshots VALUES(?,?)").run(project, hash);
		db.prepare("DELETE FROM edges WHERE project=?").run(project);
		const add = db.prepare("INSERT INTO edges VALUES(?,?,?,?,?,?)");
		for (const edge of edges) add.run(project, ...edge);
		if (branches) {
			db.exec("DELETE FROM branches");
			const insert = db.prepare("INSERT INTO branches VALUES(?,?,?)");
			for (const [root, hash] of Object.entries(branches)) insert.run(root, policy, hash);
		}
	});
