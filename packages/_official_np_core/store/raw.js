// 只复用已校验的公共 registry 原始文件. 写 package.json、镜像补丁与安装状态前完成隔离.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { promisify } = require("node:util");
const digest = require("../registry/digest");
const tree = require("./copy");
const schedule = require("../registry/schedule");
const index = require("../registry/manifest_index");
const wait = promisify(setTimeout);
const stateKey = Symbol("raw store");
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

exports.cacheKey = dist => hash(digest(dist));
exports.slot = (name, version, key) => hash(["public-v1", name, version, key]);

function trusted(dir) {
	const stat = fs.lstatSync(dir);
	return (
		stat.isDirectory() &&
		(!process.getuid || (stat.uid === process.getuid() && !(stat.mode & 0o022)))
	);
}

function rootFor(cacheDir) {
	const base = path.resolve(cacheDir);
	fs.mkdirSync(base, { recursive: true });
	if (!trusted(base)) return null;
	let dir = base;
	for (const part of ["np-store", "v1"]) {
		dir = path.join(dir, part);
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		if (!trusted(dir)) return null;
	}
	return dir;
}

exports.eligible = (pkg, options, registry, sources) => {
	const dist = pkg.dist;
	if (
		!options.cacheDir ||
		options.registryAuthorization ||
		options.formatNpmTarballUrl ||
		!dist?.tarball ||
		dist.runtimeTarball ||
		typeof registry !== "string" ||
		typeof dist.tarball !== "string" ||
		/[?#\\]/.test(dist.tarball)
	)
		return false;
	const { algorithm, digest: expected } = digest(dist);
	if (
		algorithm === "sha1" ||
		!expected ||
		Buffer.from(expected, "base64").length !== Number(algorithm.slice(3)) / 8
	)
		return false;
	if (
		!/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(pkg.name) ||
		!/^[\w.+-]+$/.test(pkg.version)
	)
		return false;
	const prefixes = Object.values(sources).flatMap(source => source.prefixes);
	if (options.registry && !prefixes.includes(options.registry.replace(/\/+$/, "") + "/"))
		return false;
	return (
		prefixes.includes(registry.replace(/\/+$/, "") + "/") &&
		prefixes.some(prefix => dist.tarball.startsWith(prefix)) &&
		dist.tarball.includes("/-/")
	);
};

function archiveSignature(file) {
	const stat = fs.lstatSync(file);
	if (!stat.isFile()) throw new Error("Not a regular archive");
	return [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
}

function identity(dir, pkg) {
	const file = path.join(dir, "package.json");
	const stat = fs.lstatSync(file);
	if (!stat.isFile() || stat.size > 1024 * 1024) return false;
	const data = JSON.parse(fs.readFileSync(file, "utf8"));
	return data.name === pkg.name && data.version === pkg.version;
}

function hit(entry, pkg, miss) {
	try {
		if (!trusted(entry.dir)) return miss("untrusted");
		const marker = path.join(entry.dir, "complete.json");
		const stat = fs.lstatSync(marker);
		if (!stat.isFile() || stat.size > 1024) return miss("marker");
		const record = JSON.parse(fs.readFileSync(marker, "utf8"));
		if (record.id !== entry.id) return miss("identity");
		if (record.archive !== archiveSignature(entry.archive)) return miss("archive");
		const files = tree.scan(entry.src);
		if (!files || files.signature !== record.signature) return miss("tree");
		if (!identity(entry.src, pkg)) return miss("identity");
		return { files, marker, lastUse: stat.mtimeMs };
	} catch (err) {
		return miss(err.code === "ENOENT" ? "missing" : "unreadable");
	}
}

exports.inspect = hit;

async function claim(lock, completed) {
	const owner = path.join(lock, process.pid + "-" + randomUUID());
	const deadline = Date.now() + 5000;
	for (;;) {
		if (completed?.()) return;
		try {
			fs.mkdirSync(lock, { mode: 0o700 });
			fs.writeFileSync(owner, "", { flag: "wx" });
			return () => {
				fs.unlinkSync(owner);
				fs.rmdirSync(lock);
			};
		} catch (err) {
			if (err.code !== "EEXIST" || Date.now() >= deadline) return;
			let file;
			try {
				if (!trusted(lock)) return;
				[file] = fs.readdirSync(lock);
			} catch (error) {
				// 发现冲突后, 原持有者可能已经释放锁.
				if (error.code === "ENOENT") continue;
				throw error;
			}
			if (/^[1-9]\d*-[\da-f-]{36}$/.test(file)) {
				try {
					process.kill(Number(file.split("-")[0]), 0);
				} catch (error) {
					if (error.code === "ESRCH") {
						// 只删除已退出持有者的唯一凭据. 新持有者的目录非空, rmdir 不会删掉它.
						try {
							fs.unlinkSync(path.join(lock, file));
							fs.rmdirSync(lock);
						} catch {}
						continue;
					}
				}
			}
			await wait(40);
		}
	}
}

exports.claim = claim;

async function save(entry, pkg, dir, options) {
	const archive = archiveSignature(entry.archive);
	const files = tree.scan(dir);
	if (!files || !identity(dir, pkg)) return;
	// 同一摘要刷新归档时, 只更新来源证明, 不反复隔离仍然完整的旧树.
	if (fs.existsSync(entry.dir)) {
		if (!trusted(entry.dir)) return;
		const marker = path.join(entry.dir, "complete.json");
		const stat = fs.lstatSync(marker);
		if (!stat.isFile() || stat.size > 1024) return;
		const record = JSON.parse(fs.readFileSync(marker, "utf8"));
		if (record.id !== entry.id) return;
		if (tree.scan(entry.src)?.signature === record.signature && identity(entry.src, pkg)) {
			const temp = marker + "." + randomUUID();
			try {
				fs.writeFileSync(temp, JSON.stringify({ ...record, archive }), { flag: "wx" });
				fs.renameSync(temp, marker);
				return files.size;
			} finally {
				await fs.promises.rm(temp, { force: true });
			}
		}
	}
	const stage = fs.mkdtempSync(entry.dir + ".tmp-");
	try {
		const src = path.join(stage, "tree");
		await schedule.materialize(options, files.size, () =>
			tree.copy(dir, src, files, options.cache)
		);
		const saved = tree.scan(src);
		if (!saved || saved.entries.length !== files.entries.length || !identity(src, pkg)) return;
		fs.writeFileSync(
			path.join(stage, "complete.json"),
			JSON.stringify({ id: entry.id, archive, signature: saved.signature })
		);
		if (fs.existsSync(entry.dir)) {
			// 只隔离能辨认归属的旧槽位, 不删除未知文件或原地改动已发布树.
			fs.renameSync(entry.dir, entry.dir + ".invalid-" + randomUUID());
		}
		fs.renameSync(stage, entry.dir);
		return saved.size;
	} finally {
		await fs.promises.rm(stage, { recursive: true, force: true });
	}
}

exports.prepare = async (pkg, options, registry, sources, dest, extract) => {
	if (!exports.eligible(pkg, options, registry, sources)) return extract();
	const key = exports.cacheKey(pkg.dist);
	const id = exports.slot(pkg.name, pkg.version, key);
	const archive = path.join(
		options.cacheDir,
		"np-tgz",
		pkg.name,
		pkg.version + "-" + key + ".tgz"
	);
	if (options.cacheMode !== "expanded") {
		await extract();
		index.touch(options, id, archive);
		return;
	}
	const session = options.cache;
	if (!session[stateKey]) {
		let root;
		try {
			root = rootFor(options.cacheDir);
		} catch {}
		session[stateKey] = { root, pending: new Map() };
	}
	const { root, pending } = session[stateKey];
	if (!root) return extract();
	const dir = path.join(root, id);
	const entry = { id, dir, src: path.join(dir, "tree"), archive };
	let reported = false;
	const miss = reason => {
		if (!reported)
			options.console?.info?.("[store] miss:%s %s@%s", reason, pkg.name, pkg.version);
		reported = true;
	};
	const restore = async () => {
		if (options.refreshCache) return miss("refresh");
		const found = hit(entry, pkg, miss);
		if (!found) return false;
		try {
			const method = await schedule.materialize(options, found.files.size, () =>
				tree.copy(entry.src, dest, found.files, session)
			);
			index.touch(options, id, archive, found.files.size);
			options.console?.info?.("[store] %s %s@%s", method, pkg.name, pkg.version);
			return true;
		} catch (err) {
			// 隔离副本失败不能删除或重下仍然有效的 tgz.
			await fs.promises.rm(dest, { recursive: true, force: true });
			if (!["ENOENT", "ESTALE"].includes(err.code)) throw err;
			return false;
		}
	};
	if (await restore()) return;
	if (pending.has(id)) {
		await pending.get(id);
		if (await restore()) return;
		return extract();
	}
	const work = (async () => {
		let release;
		try {
			release = await claim(dir + ".lock");
		} catch {}
		if (!release) return extract();
		try {
			if (await restore()) return;
			await extract();
			try {
				const size = await save(entry, pkg, dest, options);
				index.touch(options, id, archive, size);
			} catch (err) {
				options.console?.info?.("[store] skipped cache write: %s", err.code);
			}
		} finally {
			try {
				release();
			} catch {}
		}
	})();
	pending.set(id, work);
	try {
		await work;
	} finally {
		pending.delete(id);
	}
};
