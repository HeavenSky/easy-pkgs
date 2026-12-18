"use strict";

const path = require("path");
const fs = require("fs/promises");
const { randomUUID } = require("crypto");
const { promisify } = require("util");

const origin = require("./_core/store/origin");
const sleep = promisify(setTimeout);

const STATE_DIR = ".npd-state";
const PACKAGES_DIR = ".npd";
exports.PACKAGES_DIR = PACKAGES_DIR;
const pendingUpdates = new Map();

function locate(realRoot) {
	for (let dir = realRoot; path.dirname(dir) !== dir; dir = path.dirname(dir)) {
		const store = path.dirname(dir);
		const base = path.basename(store);
		if (base !== PACKAGES_DIR && !/^\..+_npd$/.test(base)) continue;
		const entry = path.basename(dir);
		if (!entry.startsWith("_")) return null;
		return { store, file: path.join(store, STATE_DIR, entry, "state.json") };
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

exports.get = async pkgRoot => {
	const location = await open(pkgRoot);
	if (location) return readJSON(location.file);
};

exports.origin = async pkgRoot => {
	const location = await open(pkgRoot);
	if (location) return origin.read(location.store, await readJSON(location.file));
};

exports.update = async (pkgRoot, patch) => {
	const location = await open(pkgRoot);
	if (!location) return;
	await updateEntry(location.file, async () => {
		const previous = await readJSON(location.file);
		const entry = { ...previous, ...patch };
		if (patch.origin) entry.origin = await origin.save(location.store, patch.origin);
		await writeEntry(location.file, entry);
	});
};

exports.reset = async pkgRoot => {
	const location = await open(pkgRoot);
	if (location) {
		await updateEntry(location.file, () => writeEntry(location.file, { done: false }));
	}
};

exports.removeEntries = async (store, shouldDrop) => {
	const entries = await fs.readdir(path.join(store, STATE_DIR)).catch(err => {
		if (err.code !== "ENOENT") throw err;
		return [];
	});
	const removed = entries.filter(entry => entry.startsWith("_") && shouldDrop(entry));
	for (const entry of removed) {
		const dir = path.join(store, STATE_DIR, entry);
		await updateEntry(path.join(dir, "state.json"), () =>
			fs.rm(dir, { recursive: true, force: true })
		);
	}
	return removed;
};
