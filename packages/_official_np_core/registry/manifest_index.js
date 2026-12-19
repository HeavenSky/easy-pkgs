// np.db 只保存选版字段和原 JSON 中的字节范围. 老版本仍可读取同一份元数据.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { cachePackument } = require("../lock/lock_url");

const jobs = Symbol("manifest index");
const rank = Symbol("version hints");
const MIN_BYTES = 128 * 1024;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_BATCH = 128;
const APP_ID = 0x4e504931;
const INBOX = ".np-index-v1";
const key = data => createHash("sha256").update(data).digest("hex");
const sqlite = require("../store/sqlite");
const { local, own } = sqlite;
const eligible = bytes => bytes >= MIN_BYTES && bytes <= MAX_BYTES;
const schema = `CREATE TABLE manifests (id TEXT PRIMARY KEY, digest TEXT NOT NULL, expires INTEGER, tags TEXT, count INTEGER);
	CREATE TABLE versions (id TEXT, version TEXT, start INTEGER, bytes INTEGER, node TEXT, deprecated INTEGER, PRIMARY KEY(id, version));`;
const DATABASE = "np.db";

exports.hints = data => data[rank] || data.versions;
exports.reset = data => delete data[rank];
exports.isIndexed = data => !!data?.[rank];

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
		if (
			!meta ||
			meta.count < 1 ||
			meta.count > 20000 ||
			(!allowExpired && !(meta.expires > Date.now())) ||
			meta.digest !== key(bytes)
		)
			return;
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
		return { expired: meta.expires, manifests: { versions, "dist-tags": tags, [rank]: hints } };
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

// 只投递缓存相对键. 每个客户端只清理自己创建的请求, 同一批请求由抢到写锁的子进程统一处理.
exports.flush = async options => {
	const batch = options.cache?.[jobs];
	if (!batch?.size || options.signal?.aborted) return;
	delete options.cache[jobs];
	let request;
	try {
		const root = path.resolve(options.cacheDir);
		if (!local(root)) return;
		const inbox = path.join(root, INBOX);
		await fs.promises.mkdir(inbox, { recursive: true, mode: 0o700 });
		if (!own(inbox, true)) return;
		const folder = path.join(inbox, randomUUID());
		await fs.promises.mkdir(folder, { mode: 0o700 });
		request = folder;
		await fs.promises.writeFile(path.join(request, "keys"), JSON.stringify([...batch]), {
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
	const { expired, manifests } = JSON.parse(bytes);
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

function processRequest(db, entry) {
	if (!/^[a-f0-9-]{36}$/.test(entry)) return;
	const dir = path.join(INBOX, entry);
	const ready = path.join(dir, "ready");
	if (
		!own(dir, true) ||
		fs.existsSync(path.join(dir, "done")) ||
		!own(ready, false) ||
		fs.statSync(ready).size > 65536
	)
		return;
	const keys = JSON.parse(fs.readFileSync(ready, "utf8"));
	if (!Array.isArray(keys) || keys.length > MAX_BATCH) return;
	let indexed = 0;
	for (const file of keys) {
		try {
			if (index(db, file)) indexed++;
		} catch {}
	}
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
