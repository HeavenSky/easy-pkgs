// 统一读取本地文件、流或显式源码, 完成转换后才创建输出文件.
import { open, writeFile } from "node:fs/promises";
import { Transform } from "node:stream";
import { transform } from "./transform.js";

export { transform };
export { isReserved } from "./transform.js";

const maxBytes = 8 * 1024 * 1024;

function checkSize(size) {
	if (size > maxBytes) throw new RangeError("输入超过 8 MiB");
}

function byteBuffer() {
	const chunks = [];
	let size = 0;
	return {
		append(chunk) {
			const data = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
			if (!(data instanceof Uint8Array)) throw new TypeError("输入流只能包含文本或字节");
			size += data.byteLength;
			checkSize(size);
			chunks.push(data);
		},
		decode() {
			try {
				return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
					Buffer.concat(chunks, size)
				);
			} catch (cause) {
				throw new Error("需要 UTF-8 编码", { cause });
			} finally {
				chunks.length = 0;
			}
		},
	};
}

async function readStream(stream) {
	const buffer = byteBuffer();
	for await (const chunk of stream) buffer.append(chunk);
	return buffer.decode();
}

// 模块声明和使用可能分属不同分块, 单块解析会丢失作用域, 也会提前输出未校验的内容.
export function createTransform(options = {}) {
	const buffer = byteBuffer();
	return new Transform({
		transform(chunk, encoding, done) {
			try {
				buffer.append(chunk);
			} catch (error) {
				return done(error);
			}
			done();
		},
		flush(done) {
			let code;
			try {
				code = transform(buffer.decode(), { filename: "<stream>", ...options });
			} catch (error) {
				return done(error);
			}
			done(null, code);
		},
	});
}

async function readLocal(path) {
	const file = await open(path, "r");
	try {
		const stat = await file.stat();
		if (!stat.isFile()) throw new Error("需要普通文件");
		checkSize(stat.size);
		return await readStream(file.createReadStream({ autoClose: false }));
	} finally {
		await file.close();
	}
}

export async function convert(input, { output, filename, ...options } = {}) {
	let source;
	try {
		if (typeof input === "string" && input) {
			if (/^[a-z][a-z\d+.-]*:\/\//i.test(input)) throw new Error("仅支持本地文件路径");
			filename ??= input;
			source = await readLocal(input);
		} else if (typeof input?.[Symbol.asyncIterator] === "function") {
			filename ??= "<stream>";
			source = await readStream(input);
		} else if (typeof input?.code === "string") {
			filename ??= "<code>";
			source = input.code;
			checkSize(Buffer.byteLength(source));
		} else {
			throw new TypeError("需要本地文件路径、可读流或 { code: 源码 }");
		}
	} catch (cause) {
		throw new Error((filename ?? "<input>") + ": 读取失败: " + cause.message, { cause });
	}
	const code = transform(source, { ...options, filename });
	if (output !== undefined) {
		try {
			await writeFile(output, code, { flag: "wx" });
		} catch (cause) {
			const reason =
				cause.code === "EEXIST" ? "目标已存在, 请指定新文件" : "无法写入目标文件";
			throw new Error(output + ": " + reason, { cause });
		}
	}
	return code;
}
