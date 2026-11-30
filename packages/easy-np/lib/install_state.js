// 依赖包的安装进度标记: 集中记在 store 根目录的状态文件中, 不写入依赖包自己的 package.json
const path = require("node:path");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const { lock } = require("proper-lockfile");

const STATE_FILE = ".np-state.json";
// 包版本目录集中放在 node_modules/.np 下
const STORE_DIR = ".np";
exports.STORE_DIR = STORE_DIR;
// 0.0.2 及更早版本把标记写在包的 package.json 里; 状态文件中没有该包时按旧标记判断, 升级后不必重装整个 node_modules
const LEGACY_DONE_KEY = "__np_done";
const LEGACY_STAGE_KEY = "__np_stage";

// 包实体位于 <storeDir>/.np/<name>@<version>/node_modules/<name>, 状态文件放在 .np 下
function locate(realRoot) {
	let dir = realRoot;
	for (;;) {
		const parent = path.dirname(dir);
		if (parent === dir) return null;
		if (path.basename(parent) === STORE_DIR) {
			const key = path.relative(parent, realRoot).split(path.sep).join("/");
			// 只认 <name>@<version>/node_modules/<name> 结构, 项目路径里碰巧有 .np 目录时不误判
			return key.split("/")[1] === "node_modules"
				? { file: path.join(parent, STATE_FILE), key }
				: null;
		}
		dir = parent;
	}
}

exports.entryDirectory = dir => {
	const location = locate(path.resolve(dir));
	return location && path.join(path.dirname(location.file), location.key.split("/")[0]);
};

async function readEntries(file) {
	try {
		return JSON.parse(await fs.readFile(file, "utf8"))?.packages || {};
	} catch (err) {
		// 状态文件缺失或损坏时视为没有记录: 包会被当作未完成而重新处理, 不会被误判为已完成
		if (err.code === "ENOENT" || err instanceof SyntaxError) return {};
		throw err;
	}
}

async function statSignature(file) {
	const stat = await fs.stat(file).catch(() => null);
	return stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}` : null;
}

class StateFile {
	constructor(file) {
		this.file = file;
		this.entries = {};
		this.signature = undefined;
		// 本进程改过但还没写盘的键; 写盘时只用它们覆盖磁盘内容, 保留其他进程(例如依赖脚本里再次执行的 np)写入的条目
		this.touched = new Set();
		this.queued = null;
		this.last = Promise.resolve();
	}

	// 每次读写前按文件签名判断是否被其他进程改过或已随 node_modules 删除
	async sync() {
		const signature = await statSignature(this.file);
		if (signature === this.signature) return;
		const fileEntries = signature ? await readEntries(this.file).catch(() => ({})) : {};
		// 读完文件再取本进程未写盘的修改: 先取会漏掉读文件期间的 set, 磁盘上的旧值随后被写回
		const pending = {};
		for (const key of this.touched) pending[key] = this.entries[key];
		this.entries = Object.assign(fileEntries, pending);
		this.signature = signature;
	}

	async get(key) {
		await this.sync();
		return this.entries[key];
	}

	async set(key, entry) {
		await this.sync();
		this.entries[key] = entry;
		this.touched.add(key);
		await this.flush();
	}

	async removeWhere(predicate) {
		await this.sync();
		const keys = Object.keys(this.entries).filter(key => this.entries[key] && predicate(key));
		if (!keys.length) return;
		for (const key of keys) {
			this.entries[key] = undefined;
			this.touched.add(key);
		}
		await this.flush();
	}

	async clearStages(keys) {
		await this.sync();
		for (const key of keys) {
			if (!this.entries[key]?.stage) continue;
			const entry = { ...this.entries[key] };
			delete entry.stage;
			this.entries[key] = entry;
			this.touched.add(key);
		}
		if (this.touched.size) await this.flush();
	}

	// 合并并发的写入: 已排队但未开始的写入会带上之后的修改, 调用方都等到包含自己修改的那次写盘完成
	flush() {
		if (!this.queued) {
			const run = this.last.then(() => {
				this.queued = null;
				return this.write();
			});
			this.queued = run;
			this.last = run.catch(() => {});
		}
		return this.queued;
	}

	async write() {
		await fs.mkdir(path.dirname(this.file), { recursive: true });
		const unlock = await lock(this.file, {
			realpath: false,
			stale: 30000,
			retries: { retries: 75, factor: 1.1, minTimeout: 20, maxTimeout: 500, randomize: true },
		});
		try {
			await this.writeLocked();
		} finally {
			await unlock();
		}
	}

	async writeLocked() {
		const keys = [...this.touched];
		// 先写临时文件再改名, 中断或并发读取时不会看到写了一半的 JSON
		const tmpFile = `${this.file}.${randomUUID()}.tmp`;
		let entries;
		try {
			for (let attempt = 0; ; attempt++) {
				try {
					entries = await readEntries(this.file);
					for (const key of keys) {
						if (this.entries[key]) entries[key] = this.entries[key];
						else delete entries[key];
					}
					await fs.writeFile(tmpFile, JSON.stringify({ version: 1, packages: entries }));
					await fs.rename(tmpFile, this.file);
					break;
				} catch (err) {
					// Windows 上文件短暂被占用时, 保留原文件并重试原子替换
					if (attempt === 4 || (err.code !== "EPERM" && err.code !== "EBUSY")) throw err;
					await new Promise(resolve => setTimeout(resolve, 25 * 2 ** attempt));
				}
			}
		} catch (err) {
			await fs.rm(tmpFile, { force: true }).catch(() => {});
			throw err;
		}
		for (const key of keys) {
			if (this.entries[key] === entries[key] || (!this.entries[key] && !entries[key]))
				this.touched.delete(key);
		}
		for (const key in entries) {
			if (!this.touched.has(key)) this.entries[key] = entries[key];
		}
		this.signature = await statSignature(this.file);
	}
}

const stateFiles = new Map();

async function open(pkgRoot) {
	const realRoot = await fs.realpath(pkgRoot).catch(() => path.resolve(pkgRoot));
	const location = locate(realRoot);
	if (!location) return null;
	return { stateFile: stateFileOf(location.file), key: location.key, realRoot };
}

function stateFileOf(file) {
	let stateFile = stateFiles.get(file);
	if (!stateFile) {
		stateFile = new StateFile(file);
		stateFiles.set(file, stateFile);
	}
	return stateFile;
}

async function readLegacy(pkgRoot) {
	try {
		const pkg = JSON.parse(await fs.readFile(path.join(pkgRoot, "package.json"), "utf8"));
		if (!(LEGACY_DONE_KEY in pkg) && !(LEGACY_STAGE_KEY in pkg)) return undefined;
		return { done: pkg[LEGACY_DONE_KEY], stage: pkg[LEGACY_STAGE_KEY] };
	} catch {
		return undefined;
	}
}

// 返回 { done, stage } 或 undefined(没有任何标记)
exports.get = async pkgRoot => {
	const opened = await open(pkgRoot);
	const entry = opened ? await opened.stateFile.get(opened.key) : undefined;
	return entry || (await readLegacy(pkgRoot));
};

// patch 中值为 undefined 的字段被删除; 不在 store 中的目录(无法定位状态文件)仍写入 package.json
exports.update = async (pkgRoot, patch) => {
	const opened = await open(pkgRoot);
	if (!opened) {
		const legacy = {};
		if ("done" in patch) legacy[LEGACY_DONE_KEY] = patch.done;
		if ("stage" in patch) legacy[LEGACY_STAGE_KEY] = patch.stage;
		return legacy;
	}
	const previous = (await opened.stateFile.get(opened.key)) || (await readLegacy(pkgRoot)) || {};
	const entry = { ...previous, ...patch };
	for (const key of Object.keys(entry)) {
		if (entry[key] === undefined) delete entry[key];
	}
	await opened.stateFile.set(opened.key, entry);
	return null;
};

// 重新解压前调用: 写入 done: false 而不是删除记录, 没有记录的包会被当作其他工具装好的而跳过安装
exports.reset = async pkgRoot => {
	const opened = await open(pkgRoot);
	if (opened) await opened.stateFile.set(opened.key, { done: false });
};

exports.remove = async pkgRoot => {
	const opened = await open(pkgRoot);
	if (opened) await opened.stateFile.set(opened.key, undefined);
};

// shouldDrop 收到的是 store 目录名(<name>@<version>), 即记录键的第一段
exports.removeEntries = async (stateDir, shouldDrop) => {
	const realDir = await fs.realpath(stateDir).catch(() => path.resolve(stateDir));
	await stateFileOf(path.join(realDir, STATE_FILE)).removeWhere(key =>
		shouldDrop(key.split("/")[0])
	);
};

exports.clearStages = async pkgRoots => {
	const grouped = new Map();
	const unmanaged = [];
	for (const dir of pkgRoots) {
		const opened = await open(dir);
		if (!opened) {
			unmanaged.push(dir);
			continue;
		}
		const { stateFile, key } = opened;
		if (!grouped.has(stateFile)) grouped.set(stateFile, []);
		grouped.get(stateFile).push(key);
	}
	for (const [stateFile, keys] of grouped) await stateFile.clearStages(keys);
	return unmanaged;
};
