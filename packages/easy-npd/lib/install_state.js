"use strict";

const path = require("path");
const fs = require("fs/promises");
const { randomUUID } = require("crypto");
const { promisify } = require("util");

const sleep = promisify(setTimeout);

const STATE_DIR = ".npd-state";
const OLD_STATE_FILE = ".npd-state.json";
const PACKAGES_DIR = ".npd";
exports.PACKAGES_DIR = PACKAGES_DIR;
const LEGACY_FIELDS = { done: "__npd_done", stage: "__npd_stage", scripts: "__npd_scripts" };

const oldStores = new Map();
const pendingUpdates = new Map();

function locate(realRoot) {
	for (let dir = realRoot; path.dirname(dir) !== dir; dir = path.dirname(dir)) {
		const store = path.dirname(dir);
		const base = path.basename(store);
		if (base !== PACKAGES_DIR && !/^\..+_npd$/.test(base)) continue;
		const entry = path.basename(dir);
		if (!entry.startsWith("_")) return null;
		return {
			store,
			file: path.join(store, STATE_DIR, entry, "state.json"),
			oldKey: path.relative(store, realRoot).split(path.sep).join("/"),
		};
	}
	return null;
}

async function readJSON(file) {
	try {
		return JSON.parse(await fs.readFile(file, "utf8"));
	} catch (err) {
		if (err.code === "ENOENT" || err instanceof SyntaxError) return undefined;
		throw err;
	}
}

async function readOldStore(store) {
	const file = path.join(store, OLD_STATE_FILE);
	const stat = await fs.stat(file).catch(err => {
		if (err.code !== "ENOENT") throw err;
	});
	if (!stat) return {};
	const signature = `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
	let current = oldStores.get(store);
	if (current?.signature !== signature) {
		const entries = readJSON(file).then(data => data?.packages || {});
		current = { signature, entries };
		oldStores.set(store, current);
	}
	return await current.entries;
}

async function readEntry(location, pkgRoot) {
	if (location) {
		const current = await readJSON(location.file);
		if (current !== undefined) return current || undefined;
		const entry = (await readOldStore(location.store))[location.oldKey];
		if (entry) return entry;
	}
	const pkg = await readJSON(path.join(pkgRoot, "package.json"));
	if (!pkg) return undefined;
	const values = {};
	for (const [key, field] of Object.entries(LEGACY_FIELDS)) {
		if (field in pkg) values[key] = pkg[field];
	}
	return Object.keys(values).length ? values : undefined;
}

async function open(pkgRoot) {
	const realRoot = await fs.realpath(pkgRoot).catch(err => {
		if (err.code !== "ENOENT") throw err;
		return path.resolve(pkgRoot);
	});
	return locate(realRoot);
}

async function writeEntry(file, entry) {
	await fs.mkdir(path.dirname(file), { recursive: true });
	const tmp = `${file}.${randomUUID()}.tmp`;
	try {
		await fs.writeFile(tmp, JSON.stringify(entry));
		for (let attempt = 0; ; attempt++) {
			try {
				await fs.rename(tmp, file);
				return;
			} catch (err) {
				if (attempt === 4 || (err.code !== "EPERM" && err.code !== "EBUSY")) throw err;
				await sleep(25 * 2 ** attempt);
			}
		}
	} finally {
		await fs.rm(tmp, { force: true });
	}
}

// 同一进程按包串行推进阶段。不同包的记录各自原子发布，跨进程写入不同包时无需合并全量状态。
async function updateEntry(file, update) {
	const previous = pendingUpdates.get(file) || Promise.resolve();
	const pending = previous.catch(() => {}).then(update);
	pendingUpdates.set(file, pending);
	try {
		await pending;
	} finally {
		if (pendingUpdates.get(file) === pending) pendingUpdates.delete(file);
	}
}

exports.get = async pkgRoot => readEntry(await open(pkgRoot), pkgRoot);

exports.update = async (pkgRoot, patch) => {
	const location = await open(pkgRoot);
	if (!location) {
		const legacy = {};
		for (const [key, value] of Object.entries(patch)) legacy[LEGACY_FIELDS[key]] = value;
		return legacy;
	}
	await updateEntry(location.file, async () => {
		const previous = await readEntry(location, pkgRoot);
		await writeEntry(location.file, { ...previous, ...patch });
	});
	return null;
};

exports.reset = async pkgRoot => {
	const location = await open(pkgRoot);
	if (location) {
		await updateEntry(location.file, () => writeEntry(location.file, { done: false }));
	}
};

// 旧格式保持可读。旧记录被回收后用 null 屏蔽，避免再次回退到旧的完成标记。
async function removeEntry(store, entry, hadOldState) {
	const dir = path.join(store, STATE_DIR, entry);
	const file = path.join(dir, "state.json");
	await updateEntry(file, () =>
		hadOldState ? writeEntry(file, null) : fs.rm(dir, { recursive: true, force: true })
	);
}

exports.removeEntries = async (store, shouldDrop) => {
	const oldEntries = new Set(
		Object.keys(await readOldStore(store)).map(key => key.split("/")[0])
	);
	const entries = await fs.readdir(path.join(store, STATE_DIR)).catch(err => {
		if (err.code !== "ENOENT") throw err;
		return [];
	});
	const removed = [...new Set([...entries, ...oldEntries])].filter(
		entry => entry.startsWith("_") && shouldDrop(entry)
	);
	for (const entry of removed) await removeEntry(store, entry, oldEntries.has(entry));
	return removed;
};
