// 调试历史: __debug__/history/<YYYYMMDD>/[<HH>/]<HHmmss>_<id>/, 每个日目录与小时目录各有一份只追加的 index.ndjson
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { MockError, resultFilePath } from "../util";
import { META_FILE } from "./names";
import { readJson } from "./store";
import { ensureIgnoredDir } from "./redact";

/** 历史总量缓存的有效期 */
const TOTAL_TTL_MS = 30_000;

export const DAY_SPLIT_BYTES = 50 * 1024 * 1024;
export const WARN_BYTES = 1024 * 1024 * 1024;
const INDEX = "index.ndjson";
const DAY_RE = /^\d{8}$/;
const HOUR_RE = /^\d{2}$/;
const ID_RE = /^\d{8}\/(\d{2}\/)?\d{6}_[0-9a-f]{6}$/;

export type IndexLine = {
	id: string;
	request: string | null;
	env: string | null;
	method: string;
	url: string;
	status: number | null;
	size: number;
	durationMs: number;
	time: number;
	error: string | null;
};

const pad = (n: number) => String(n).padStart(2, "0");
/** 本地时间的 YYYYMMDD, HH, HHmmss */
const stampOf = (d: Date) => ({
	day: `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`,
	hour: pad(d.getHours()),
	time: `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`,
});

const linesOf = (text: string): IndexLine[] =>
	text
		.split("\n")
		.filter(Boolean)
		.flatMap(line => {
			try {
				return [JSON.parse(line) as IndexLine];
			} catch {
				return [];
			}
		});
const readLines = (file: string): IndexLine[] => {
	try {
		return linesOf(fs.readFileSync(file, "utf8"));
	} catch {
		return [];
	}
};

const dirSize = (dir: string) => {
	let total = 0;
	try {
		fs.readdirSync(dir).forEach(n => {
			try {
				total += fs.statSync(path.join(dir, n)).size;
			} catch {
				/* 文件可能刚被删除 */
			}
		});
	} catch {
		/* 目录不存在 */
	}
	return total;
};

export const createHistoryStore = (debugRoot: string) => {
	const root = path.join(debugRoot, "history");
	let total: number | null = null;
	let totalAt = 0;
	let revision = 0;
	let pendingTotal: Promise<number> | undefined;
	const stats = new Map<string, { at: number; bytes: number; count: number }>();
	const dayRevisions = new Map<string, number>();
	if (fs.existsSync(root)) ensureIgnoredDir(root);

	const listDir = (dir: string, re: RegExp) => {
		try {
			return fs.readdirSync(dir).filter(n => re.test(n));
		} catch {
			return [];
		}
	};

	const indexFiles = (day: string) => {
		const dayDir = path.join(root, day);
		return [
			path.join(dayDir, INDEX),
			...listDir(dayDir, HOUR_RE).map(h => path.join(dayDir, h, INDEX)),
		];
	};
	const dayLines = (day: string) => indexFiles(day).flatMap(readLines);

	const dayNames = () => listDir(root, DAY_RE).sort().reverse();
	const dayStats = async (day: string): Promise<{ at: number; bytes: number; count: number }> => {
		const now = Date.now();
		const cached = stats.get(day);
		if (cached && now - cached.at <= TOTAL_TTL_MS) return cached;
		const version = dayRevisions.get(day);
		const next = { at: now, bytes: 0, count: 0 };
		for (const file of indexFiles(day)) {
			const text = await fs.promises.readFile(file, "utf8").catch(() => "");
			const lines = linesOf(text);
			next.bytes += lines.reduce((sum, line) => sum + (line.size || 0), 0);
			next.count += lines.length;
		}
		if (dayRevisions.get(day) !== version) return dayStats(day);
		stats.set(day, next);
		return next;
	};
	const days = async () => {
		const result = [];
		for (const day of dayNames()) {
			const { bytes, count } = await dayStats(day);
			result.push({ day, bytes, count });
		}
		return result;
	};

	// 总量按索引累加并缓存; 超过有效期重新统计, 手动删除历史目录后不必重启也会更新
	const totalBytes = async () => {
		if (total !== null && Date.now() - totalAt <= TOTAL_TTL_MS) return total;
		if (pendingTotal) return pendingTotal;
		const version = revision;
		pendingTotal = days()
			.then(dates => {
				const bytes = dates.reduce((sum, day) => sum + day.bytes, 0);
				if (version === revision) {
					total = bytes;
					totalAt = Date.now();
				}
				return bytes;
			})
			.finally(() => {
				pendingTotal = undefined;
			});
		return pendingTotal;
	};
	const totalStats = async () => {
		const bytes = await totalBytes();
		return { totalBytes: bytes, warn: bytes >= WARN_BYTES };
	};
	const changeDay = (day: string) => {
		dayRevisions.set(day, ++revision);
	};

	/** 为新条目分配目录; 当天已超过 50MB 时改按小时存放 */
	const allocate = async (now = new Date()) => {
		const { day, hour, time } = stampOf(now);
		const dayBytes = (await dayStats(day)).bytes;
		const parts = dayBytes > DAY_SPLIT_BYTES ? [day, hour] : [day];
		const name = `${time}_${crypto.randomBytes(3).toString("hex")}`;
		const id = [...parts, name].join("/");
		const dir = path.join(root, ...parts, name);
		ensureIgnoredDir(root); // 历史不提交
		fs.mkdirSync(dir, { recursive: true });
		return { id, dir, indexFile: path.join(root, ...parts, INDEX) };
	};

	/** 条目目录写完后追加索引行 */
	const commit = (
		slot: { id: string; dir: string; indexFile: string },
		line: Omit<IndexLine, "id" | "size">
	) => {
		const size = dirSize(slot.dir);
		const full: IndexLine = { ...line, id: slot.id, size };
		fs.appendFileSync(slot.indexFile, `${JSON.stringify(full)}\n`);
		const day = slot.id.slice(0, 8);
		changeDay(day);
		const cached = stats.get(day);
		if (cached)
			stats.set(day, { ...cached, bytes: cached.bytes + size, count: cached.count + 1 });
		if (total !== null) total += size;
		return full;
	};

	const dirOf = (id: string) => {
		if (!ID_RE.test(id)) throw new MockError("BAD_REQUEST", 400, `历史标识无效: ${id}`);
		const dir = path.join(root, ...id.split("/"));
		if (!fs.existsSync(dir))
			throw new MockError("NOT_FOUND", 404, `历史条目不存在或已删除: ${id}`);
		return dir;
	};

	const get = (id: string) => {
		const dir = dirOf(id);
		let metaFile: string;
		try {
			metaFile = resultFilePath(root, dir, META_FILE);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
			throw new MockError("NOT_FOUND", 404, "历史条目元数据缺失");
		}
		const { ok, value } = readJson(metaFile);
		if (!ok || !value) throw new MockError("NOT_FOUND", 404, `历史条目元数据缺失: ${id}`);
		return { id, dir, meta: value as Record<string, any> };
	};

	/** 按时间倒序分页; cursor 为上一页最后一条的 id */
	const list = (opt: { request?: string | null; cursor?: string | null; limit?: number }) => {
		const limit = Math.floor(Math.min(Math.max(Number(opt.limit) || 50, 1), 200));
		const items: IndexLine[] = [];
		let passed = !opt.cursor;
		let more = false;
		const cursorDay = opt.cursor?.slice(0, 8);
		if (opt.cursor && !ID_RE.test(opt.cursor)) return { items, next: null };
		for (const day of dayNames()) {
			if (cursorDay && day > cursorDay) continue;
			const lines = dayLines(day).sort((a, b) => b.time - a.time || (a.id < b.id ? 1 : -1));
			for (const line of lines) {
				if (!passed) {
					if (line.id === opt.cursor) passed = true;
					continue;
				}
				if (
					opt.request !== undefined &&
					opt.request !== null &&
					line.request !== opt.request
				)
					continue;
				if (!ID_RE.test(line.id) || !fs.existsSync(path.join(root, ...line.id.split("/"))))
					continue;
				if (items.length === limit) {
					more = true;
					break;
				}
				items.push(line);
			}
			if (more) break;
		}
		return { items, next: more ? items[items.length - 1].id : null };
	};

	const removeDay = (day: string) => {
		if (!DAY_RE.test(day)) throw new MockError("BAD_REQUEST", 400, `日期无效: ${day}`);
		fs.rmSync(path.join(root, day), { recursive: true, force: true });
		changeDay(day);
		stats.delete(day);
		total = null;
	};

	return { root, allocate, commit, get, list, days, removeDay, totalStats };
};

export type HistoryStore = ReturnType<typeof createHistoryStore>;
