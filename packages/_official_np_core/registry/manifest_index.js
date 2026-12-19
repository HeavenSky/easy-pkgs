// 公共源派生索引. 文件是内容依据, 单写进程合并版本、归档、原始树与测速更新.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { cachePackument } = require("../lock/lock_url");

const jobs = Symbol("manifest index");
const usage = Symbol("content usage");
const renewed = Symbol("revalidated manifests");
const snapshot = Symbol("manifest snapshot");
const rank = Symbol("version hints");
const MIN_BYTES = 128 * 1024;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_BATCH = 128;
const MAX_SLOTS = 512;
const TOUCH_MS = 3600000;
const APP_ID = 0x4e504931;
const INBOX = ".np-index-v1";
const key = data => createHash("sha256").update(data).digest("hex");
const sqlite = require("../store/sqlite");
const { local, own } = sqlite;
const eligible = bytes => bytes >= MIN_BYTES && bytes <= MAX_BYTES;
const schema = `CREATE TABLE manifests (id TEXT PRIMARY KEY, digest TEXT NOT NULL, expires INTEGER, tags TEXT, count INTEGER);
	CREATE TABLE versions (id TEXT, version TEXT, start INTEGER, bytes INTEGER, node TEXT, deprecated INTEGER, PRIMARY KEY(id, version));`;
const DATABASE = "np.db";
const cacheTables = schema => `CREATE TABLE IF NOT EXISTS ${schema}.artifacts (
	slot TEXT PRIMARY KEY, archive_bytes INTEGER NOT NULL, tree_bytes INTEGER,
	archive_used INTEGER NOT NULL, tree_used INTEGER
);
CREATE TABLE IF NOT EXISTS ${schema}.probes (
	source TEXT PRIMARY KEY, measured INTEGER NOT NULL, elapsed_ms INTEGER NOT NULL,
	ranking TEXT NOT NULL, binary_first INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ${schema}.validators (id TEXT PRIMARY KEY, etag TEXT NOT NULL);`;

exports.hints = data => data[rank] || data.versions;
exports.reset = data => delete data[rank];

// 普通只读 WAL 连接也可能新建 -shm. 只在写者退出并完成检查点后读取诊断快照.
exports.statistics = root => {
	const file = path.join(root, DATABASE);
	const busy = () =>
		fs.existsSync(path.join(root, INBOX, "writer.lock")) ||
		fs.existsSync(file + "-journal") ||
		!!fs.lstatSync(file + "-wal", { throwIfNoEntry: false })?.size;
	let db;
	try {
		if (!local(root) || !own(file, false) || busy()) return;
		const before = fs.statSync(file);
		db = sqlite.portable(file, true, false, true);
		db.exec("PRAGMA trusted_schema=OFF");
		if (db.prepare("PRAGMA disk.application_id").get().application_id !== APP_ID) return;
		const { archives, trees, archiveUsed, treeUsed, lastProbeMs } = db
			.prepare(`SELECT count(*) AS archives, count(tree_bytes) AS trees,
			max(archive_used) AS archiveUsed, max(tree_used) AS treeUsed,
			(SELECT max(measured) FROM disk.probes) AS lastProbeMs FROM disk.artifacts`)
			.get();
		const after = fs.statSync(file);
		if (before.ino !== after.ino || before.ctimeMs !== after.ctimeMs || busy()) return;
		const row = { archives, trees, archiveUsed, treeUsed, lastProbeMs };
		if (Object.values(row).every(n => n === null || (Number.isSafeInteger(n) && n >= 0)))
			return row;
	} catch {
		// 缺失、损坏或正在使用的索引不影响磁盘清单.
	} finally {
		try {
			db?.close();
		} catch {}
	}
};

function allowed(options, url, get, mirror) {
	return (
		!options.registryAuthorization &&
		!/[?#]/.test(url) &&
		!!mirror.sourceOf?.(url) &&
		get.authenticated?.(url, options) === false
	);
}

// 会话内只解码实际命中的版本. 文件被旧版改写时摘要失配, 直接用原读取路径.
exports.read = (file, bytes, options, url, get, mirror, revalidate) => {
	const root = options.cacheDir;
	if (!eligible(bytes.length) || !fs.existsSync(path.join(root, DATABASE))) return;
	const allowExpired = options.offline || (options.preferOffline && !revalidate);
	let db;
	try {
		if (!allowed(options, url, get, mirror)) return;
		db = sqlite.acquire(root, DATABASE, APP_ID, schema, false, true);
		if (!db) return;
		const id = key(path.relative(root, file));
		db.exec("BEGIN");
		const meta = db.prepare("SELECT * FROM manifests WHERE id=?").get(id);
		if (!meta || meta.count < 1 || meta.count > 20000 || meta.digest !== key(bytes)) return;
		const stale = !allowExpired && (revalidate || !(meta.expires > Date.now()));
		const etag = stale && db.prepare("SELECT etag FROM validators WHERE id=?").get(id)?.etag;
		if (stale && !validEtag(etag)) return;
		const records = db.prepare("SELECT * FROM versions WHERE id=? ORDER BY rowid").all(id);
		if (records.length !== meta.count || !records.length) return;
		const hints = Object.create(null);
		const versions = Object.create(null);
		for (const { version, start, bytes: length, node, deprecated } of records) {
			if (!(start > 0 && length > 0 && start + length <= bytes.length)) return;
			hints[version] = { deprecated: !!deprecated, engines: { node } };
			Object.defineProperty(versions, version, {
				enumerable: true,
				configurable: true,
				get() {
					let value;
					try {
						const item = JSON.parse(bytes.toString("utf8", start, start + length));
						if (item.version === version)
							value = cachePackument({ versions: { [version]: item } })?.versions[
								version
							];
					} catch {}
					if (!value)
						value = cachePackument(JSON.parse(bytes).manifests)?.versions[version];
					Object.defineProperty(versions, version, { value, enumerable: true });
					return value;
				},
			});
		}
		const tags = JSON.parse(meta.tags);
		if (!tags || typeof tags !== "object" || Array.isArray(tags)) return;
		return {
			expired: meta.expires,
			etag,
			[snapshot]: { id, digest: meta.digest },
			manifests: { versions, "dist-tags": tags, [rank]: hints },
		};
	} catch {
		return;
	} finally {
		try {
			db?.exec("ROLLBACK");
		} catch {
			try {
				db?.discard?.();
			} catch {}
		}
		try {
			db?.close();
		} catch {}
	}
};

function validEtag(tag) {
	return typeof tag === "string" && /^(?:W\/)?"[a-f\d-]{1,128}"$/i.test(tag);
}

// 304 只延长相同内容的有效期. 用旧响应覆盖另一进程的新文件会丢失新版本.
exports.renew = (options, cache, expires) => {
	if (!cache[snapshot] || !options.cache) return false;
	const batch = options.cache[renewed] || (options.cache[renewed] = []);
	if (batch.length < MAX_BATCH) batch.push({ ...cache[snapshot], expires });
	return true;
};

exports.touch = (options, slot, archive, treeBytes) => {
	if (!options.cache) return;
	const slots = options.cache[usage] || (options.cache[usage] = new Map());
	if (slots.size >= MAX_SLOTS && !slots.has(slot)) return;
	try {
		const stat = fs.lstatSync(archive);
		if (stat.isFile() && stat.nlink === 1)
			slots.set(slot, [slot, stat.size, treeBytes ?? slots.get(slot)?.[2] ?? null]);
	} catch {
		// 其他进程可能已替换缓存. 不根据统计记录决定是否信任文件.
	}
};

function pendingSlots(root, slots, now) {
	if (!slots?.size) return [];
	const pending = [...slots.values()];
	let db;
	try {
		db = sqlite.acquire(root, DATABASE, APP_ID, schema, false, true);
		if (!db) return pending;
		const read = db.prepare("SELECT * FROM artifacts WHERE slot=?");
		return pending.filter(([slot, size, tree]) => {
			const row = read.get(slot);
			return (
				!row ||
				row.archive_bytes !== size ||
				row.archive_used < now - TOUCH_MS ||
				(tree !== null && (row.tree_bytes !== tree || row.tree_used < now - TOUCH_MS))
			);
		});
	} catch {
		return pending;
	} finally {
		db?.close();
	}
}

exports.write = async (file, data, options, url, get, mirror) => {
	const bytes = Buffer.from(JSON.stringify(data));
	const temp = file + "." + randomUUID() + ".tmp";
	try {
		await fs.promises.writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
		await fs.promises.rename(temp, file);
	} finally {
		await fs.promises.rm(temp, { force: true }).catch(() => {});
	}
	if (
		!eligible(bytes.length) ||
		!options.cacheDir ||
		!options.cache ||
		!allowed(options, url, get, mirror)
	)
		return;
	const batch = options.cache[jobs] || (options.cache[jobs] = new Set());
	if (batch.size < MAX_BATCH) batch.add(path.relative(options.cacheDir, file));
};

// 只接受相对键和有界的派生记录. 每个客户端只清理自己创建的请求.
exports.flush = async options => {
	const batch = options.cache?.[jobs] || new Set();
	const slots = options.cache?.[usage];
	const renewals = options.cache?.[renewed] || [];
	const probe = options.mirror?.probe;
	if (!options.cacheDir || !options.cache || options.signal?.aborted) return;
	if (!batch.size && !slots?.size && !renewals.length && !probe) return;
	delete options.cache[jobs];
	delete options.cache[usage];
	delete options.cache[renewed];
	let request;
	try {
		const root = path.resolve(options.cacheDir);
		if (!local(root)) return;
		const now = Date.now();
		const content = pendingSlots(root, slots, now);
		if (!batch.size && !content.length && !renewals.length && !probe) return;
		const inbox = path.join(root, INBOX);
		await fs.promises.mkdir(inbox, { recursive: true, mode: 0o700 });
		if (!own(inbox, true)) return;
		const folder = path.join(inbox, randomUUID());
		await fs.promises.mkdir(folder, { mode: 0o700 });
		request = folder;
		const message = { keys: [...batch], content, renewals, probe, now };
		await fs.promises.writeFile(path.join(request, "keys"), JSON.stringify(message), {
			flag: "wx",
			mode: 0o600,
		});
		await fs.promises.rename(path.join(request, "keys"), path.join(request, "ready"));
		const done = path.join(request, "done");
		// 先投递后选举. 已有写者可以接走后续批次, 不必每个项目都再启动一个 Node.
		const release = await require("../store/raw").claim(path.join(inbox, "start.lock"), () =>
			fs.existsSync(done)
		);
		if (release) {
			try {
				if (!fs.existsSync(done)) {
					await promisify(execFile)(process.execPath, [__filename], {
						cwd: root,
						timeout: 8000,
						windowsHide: true,
						env: {
							SystemRoot: process.env.SystemRoot,
							NP_INDEX_REQUEST: path.basename(request),
						},
					});
				}
			} finally {
				release();
			}
		}
		const ack = await fs.promises.readFile(done, "utf8");
		const { pid, indexed } = JSON.parse(ack);
		if (batch.size)
			options.console?.info?.("[cache] indexed %d of %d manifest(s)", indexed, batch.size);
		return pid;
	} catch {
		options.console?.info?.("[cache] Index unavailable; using JSON manifests.");
	} finally {
		if (request)
			await fs.promises.rm(request, { recursive: true, force: true }).catch(() => {});
	}
};

function index(db, relative) {
	if (typeof relative !== "string" || relative.length > 290) return;
	const parts = relative.split(path.sep);
	if (
		parts[0] !== "np-manifests" ||
		!/^[a-f0-9]{32}\.json$/.test(parts[parts.length - 1]) ||
		!/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(parts.slice(1, -1).join("/"))
	)
		return;
	let file = ".";
	for (const [i, part] of parts.entries()) {
		file = path.join(file, part);
		if (!own(file, i < parts.length - 1)) return;
	}
	if (!eligible(fs.statSync(file).size)) return;
	const bytes = fs.readFileSync(file);
	const id = key(relative);
	const digest = key(bytes);
	if (db.prepare("SELECT digest FROM manifests WHERE id=?").get(id)?.digest === digest)
		return true;
	const { expired, manifests, etag } = JSON.parse(bytes);
	const tags = manifests["dist-tags"];
	if (
		!Number.isSafeInteger(expired) ||
		!tags ||
		typeof tags !== "object" ||
		Array.isArray(tags) ||
		Object.keys(tags).some(
			tag =>
				!/^[\w.+-]+$/.test(tag) ||
				typeof tags[tag] !== "string" ||
				!/^[\w.+-]+$/.test(tags[tag])
		)
	)
		return;
	const prefix = '"versions":';
	const section = Buffer.from(prefix + JSON.stringify(manifests.versions));
	let offset = bytes.indexOf(section);
	if (offset === -1 || bytes.lastIndexOf(section) !== offset) return;
	offset += prefix.length + 1;
	const rows = [];
	for (const [version, pkg] of Object.entries(manifests.versions)) {
		const node = pkg.engines?.node;
		if (
			version !== pkg.version ||
			!/^[\w.+-]+$/.test(version) ||
			rows.length >= 20000 ||
			(node != null && (typeof node !== "string" || !/^[\w.*+|\s<>=~^-]*$/.test(node)))
		)
			return;
		offset += version.length + 3;
		const length = Buffer.byteLength(JSON.stringify(pkg));
		rows.push([id, version, offset, length, node ?? null, Number(!!pkg.deprecated)]);
		offset += length + 1;
	}
	if (!rows.length) return;
	db.exec("BEGIN IMMEDIATE");
	try {
		db.prepare("DELETE FROM versions WHERE id=?").run(id);
		db.prepare("DELETE FROM validators WHERE id=?").run(id);
		if (validEtag(etag)) db.prepare("INSERT INTO validators VALUES(?,?)").run(id, etag);
		db.prepare("INSERT OR REPLACE INTO manifests VALUES(?,?,?,?,?)").run(
			id,
			digest,
			expired,
			JSON.stringify(tags),
			rows.length
		);
		const insert = db.prepare("INSERT INTO versions VALUES(?,?,?,?,?,?)");
		for (const row of rows) insert.run(...row);
		db.exec("COMMIT");
		return true;
	} catch (err) {
		db.exec("ROLLBACK");
		throw err;
	}
}

function recordUsage(db, { content, renewals, probe, now }) {
	if (!Number.isSafeInteger(now) || now < 0 || now > Date.now() + 60000) return;
	const id = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
	const size = value => Number.isSafeInteger(value) && value >= 0;
	db.exec("BEGIN IMMEDIATE");
	try {
		const put = db.prepare(`INSERT INTO artifacts VALUES(?,?,?,?,?)
			ON CONFLICT(slot) DO UPDATE SET archive_bytes=excluded.archive_bytes,
			archive_used=excluded.archive_used, tree_bytes=coalesce(excluded.tree_bytes, tree_bytes),
			tree_used=coalesce(excluded.tree_used, tree_used)
			WHERE excluded.archive_used >= archive_used`);
		for (const item of content) {
			if (!Array.isArray(item)) continue;
			const [slot, bytes, tree] = item;
			if (id(slot) && size(bytes) && (tree === null || size(tree)))
				put.run(slot, bytes, tree, now, tree === null ? null : now);
		}
		for (const row of renewals) {
			if (
				!id(row?.id) ||
				!id(row.digest) ||
				!size(row.expires) ||
				row.expires > now + 1800000
			)
				continue;
			db.prepare("UPDATE manifests SET expires=max(expires,?) WHERE id=? AND digest=?").run(
				row.expires,
				row.id,
				row.digest
			);
		}
		if (
			probe &&
			id(probe.source) &&
			size(probe.measured) &&
			probe.measured <= now &&
			size(probe.elapsed) &&
			Array.isArray(probe.ranking) &&
			probe.ranking.length <= 16 &&
			probe.ranking.every(size) &&
			size(probe.binary)
		) {
			db.prepare(`INSERT INTO probes VALUES(?,?,?,?,?)
				ON CONFLICT(source) DO UPDATE SET measured=excluded.measured,
				elapsed_ms=excluded.elapsed_ms, ranking=excluded.ranking, binary_first=excluded.binary_first
				WHERE excluded.measured > measured`).run(
				probe.source,
				probe.measured,
				probe.elapsed,
				JSON.stringify(probe.ranking),
				probe.binary
			);
		}
		db.exec("COMMIT");
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
}

function processRequest(db, entry) {
	if (!/^[a-f0-9-]{36}$/.test(entry)) return;
	const dir = path.join(INBOX, entry);
	const ready = path.join(dir, "ready");
	if (
		!own(dir, true) ||
		fs.existsSync(path.join(dir, "done")) ||
		!own(ready, false) ||
		fs.statSync(ready).size > 131072
	)
		return;
	const message = JSON.parse(fs.readFileSync(ready, "utf8"));
	const { keys, content, renewals } = message;
	if (
		!Array.isArray(keys) ||
		keys.length > MAX_BATCH ||
		!Array.isArray(content) ||
		content.length > MAX_SLOTS ||
		!Array.isArray(renewals) ||
		renewals.length > MAX_BATCH
	)
		return;
	let indexed = 0;
	for (const file of keys) {
		try {
			if (index(db, file)) indexed++;
		} catch {}
	}
	if (content.length || renewals.length || message.probe) recordUsage(db, message);
	const ack = path.join(dir, randomUUID());
	fs.writeFileSync(ack, JSON.stringify({ pid: process.pid, indexed }), { flag: "wx" });
	fs.renameSync(ack, path.join(dir, "done"));
	return true;
}

async function serve() {
	const root = process.cwd();
	const token = process.env.NP_INDEX_REQUEST;
	if (!/^[a-f0-9-]{36}$/.test(token) || !local(root) || !own(INBOX, true)) return;
	const release = await require("../store/raw").claim(path.join(INBOX, "writer.lock"));
	if (!release) return;
	let db;
	try {
		if (
			!fs.existsSync(path.join(INBOX, token, "ready")) ||
			fs.existsSync(path.join(INBOX, token, "done"))
		)
			return;
		db = sqlite.open(root, DATABASE, APP_ID, schema, true, true);
		if (!db) return;
		db.exec(cacheTables(db.schema));
		const deadline = Date.now() + 5000;
		do {
			let served = false;
			for (const entry of new Set([token, ...fs.readdirSync(INBOX).slice(0, 256)])) {
				try {
					if (processRequest(db, entry)) served = true;
				} catch {}
			}
			if (!served) break;
		} while (Date.now() < deadline);
		// 跨项目复用的读连接可能晚于写者退出. 短暂等待活跃快照结束后再发布可只读的主库.
		db.exec(`PRAGMA busy_timeout=250; PRAGMA ${db.schema}.wal_checkpoint(TRUNCATE)`);
	} finally {
		try {
			db?.close();
		} finally {
			release();
		}
	}
}

if (require.main === module)
	serve().catch(() => {
		process.exitCode = 1;
	});
