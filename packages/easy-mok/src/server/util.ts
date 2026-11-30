// 服务端通用工具: 原子写文件, 内容摘要, 错误类型
import crypto from "crypto";
import fs from "fs";
import path from "path";

export const sha1 = (data: string | Buffer) => crypto.createHash("sha1").update(data).digest("hex");

export const etagOf = (value: unknown) => sha1(JSON.stringify(value === undefined ? null : value));

/** 校验托管目录中的普通文件, 每层都拒绝符号链接。 */
export const storageFilePath = (root: string, relative: unknown, allowMissing = false) => {
	if (
		typeof relative !== "string" ||
		relative.includes("\\") ||
		relative.includes("\0") ||
		/^[A-Za-z]:/.test(relative) ||
		relative.split("/").some(seg => !seg || seg === "." || seg === "..")
	) {
		throw new MockError("FORBIDDEN", 403, "存储文件路径不合法");
	}
	const segments = relative.split("/");
	let current = root;
	try {
		for (let i = 0; i <= segments.length; i++) {
			if (i > 0) current = path.join(current, segments[i - 1]);
			const stat = fs.lstatSync(current);
			if (i === segments.length ? !stat.isFile() : !stat.isDirectory()) {
				throw new MockError("FORBIDDEN", 403, "存储路径必须指向目录内的普通文件");
			}
		}
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT" || !allowMissing) throw err;
		return path.join(root, ...segments);
	}
	return current;
};

export const resultFilePath = (root: string, dir: string, name: unknown) => {
	if (
		typeof name !== "string" ||
		!name ||
		name.includes("/") ||
		name.includes("\\") ||
		name === "." ||
		name === ".."
	) {
		throw new MockError("FORBIDDEN", 403, "响应文件名不合法");
	}
	const relative = path.relative(root, dir).split(path.sep).join("/");
	return storageFilePath(root, relative ? `${relative}/${name}` : name);
};

export const isFinalStatus = (value: unknown): value is number =>
	typeof value === "number" && Number.isInteger(value) && value >= 200 && value <= 599;

export const writeFileAtomic = (file: string, data: string | Buffer) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${crypto.randomBytes(8).toString("hex")}.tmp`;
	try {
		fs.writeFileSync(tmp, data, { flag: "wx" });
		fs.renameSync(tmp, file);
	} catch (err) {
		try {
			fs.unlinkSync(tmp);
		} catch {
			/* 临时文件可能已不存在 */
		}
		throw err;
	}
};

/** 先写同目录临时文件再 rename, 进程中断时不会留下半个文件. */
export const writeJsonAtomic = (file: string, data: unknown) =>
	writeFileAtomic(file, `${JSON.stringify(data, null, "\t")}\n`);

export const restoreFile = (file: string) => {
	let previous: Buffer;
	try {
		previous = fs.readFileSync(file);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		return () => fs.rmSync(file, { force: true });
	}
	return () => writeFileAtomic(file, previous);
};

export const withRollback = <T>(apply: (undo: (action: () => void) => void) => T): T => {
	const rollback: Array<() => void> = [];
	try {
		return apply(action => rollback.push(action));
	} catch (err) {
		const recovery: unknown[] = [];
		for (const action of rollback.reverse()) {
			try {
				action();
			} catch (restoreError) {
				recovery.push(restoreError);
			}
		}
		if (recovery.length) {
			throw new MockError("IO_ERROR", 500, "操作失败, 部分文件无法恢复", undefined, {
				cause: new AggregateError([err, ...recovery]),
			});
		}
		throw err;
	}
};

export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
	!!v &&
	typeof v === "object" &&
	!Array.isArray(v) &&
	(Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** 面向管理接口调用方的错误, code 与 HTTP 状态见方案第 8.1 节 */
export class MockError extends Error {
	code: string;
	status: number;
	details: Record<string, unknown> | undefined;

	constructor(
		code: string,
		status: number,
		message: string,
		details?: Record<string, unknown>,
		opt?: { cause?: unknown }
	) {
		super(message, opt);
		this.code = code;
		this.status = status;
		this.details = details;
	}
}

export const NAME_RE = /^[\p{L}\p{N}_-]{1,64}$/u;

export const assertName = (name: unknown, what: string) => {
	if (typeof name !== "string" || !NAME_RE.test(name)) {
		throw new MockError(
			"INVALID_NAME",
			400,
			`${what}只能包含字母, 数字, 下划线与连字符, 长度 1-64`,
			{ name }
		);
	}
	return name;
};

const pad2 = (n: number) => String(n).padStart(2, "0");
/** 带时区偏移的本地时间, 如 2026-10-26T00:12:03+08:00 */
export const localIso = (d: Date) => {
	const off = -d.getTimezoneOffset();
	const sign = off >= 0 ? "+" : "-";
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}${sign}${pad2(Math.floor(Math.abs(off) / 60))}:${pad2(Math.abs(off) % 60)}`;
};
