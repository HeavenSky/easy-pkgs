// 统一读取本地文件、流或显式源码, 完成转换后才替换输出文件.
"use strict";
const { randomBytes } = require("node:crypto");
const { createReadStream } = require("node:fs");
const { lstat, open, rename, unlink } = require("node:fs/promises");
const { dirname, join } = require("node:path");
const { Transform } = require("node:stream");
const { isReserved, transform } = require("./transform.js");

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
				throw Object.assign(new Error("需要 UTF-8 编码"), { cause });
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
function createTransform(options = {}) {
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
		return await readStream(createReadStream(path, { fd: file.fd, autoClose: false }));
	} finally {
		await file.close();
	}
}

async function writeOutput(output, code) {
	let stat;
	try {
		stat = await lstat(output);
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	if (stat && !stat.isFile()) throw new Error("输出目标不是普通文件");

	// 直接截断目标会在写入失败时损坏旧产物, 尤其是输入和输出同路径时.
	const temp = join(dirname(output), ".easy-ie8-" + randomBytes(12).toString("hex"));
	const file = await open(temp, "wx", stat ? stat.mode & 0o777 : 0o666);
	try {
		try {
			await file.writeFile(code);
		} finally {
			await file.close();
		}
		await rename(temp, output);
	} catch (error) {
		await unlink(temp);
		throw error;
	}
}

async function convert(input, { output, filename, ...options } = {}) {
	let source;
	try {
		if (typeof input === "string" && input) {
			if (/^[a-z][a-z\d+.-]*:\/\//i.test(input)) throw new Error("仅支持本地文件路径");
			filename = filename ?? input;
			source = await readLocal(input);
		} else if (typeof input?.[Symbol.asyncIterator] === "function") {
			filename = filename ?? "<stream>";
			source = await readStream(input);
		} else if (typeof input?.code === "string") {
			filename = filename ?? "<code>";
			source = input.code;
			checkSize(Buffer.byteLength(source));
		} else {
			throw new TypeError("需要本地文件路径、可读流或 { code: 源码 }");
		}
	} catch (cause) {
		const error = new Error((filename ?? "<input>") + ": 读取失败: " + cause.message);
		error.cause = cause;
		throw error;
	}
	const code = transform(source, { ...options, filename });
	if (output !== undefined) {
		try {
			await writeOutput(output, code);
		} catch (cause) {
			throw Object.assign(new Error(output + ": 无法写入目标文件: " + cause.message), {
				cause,
			});
		}
	}
	return code;
}

exports.transform = transform;
exports.isReserved = isReserved;
exports.createTransform = createTransform;
exports.convert = convert;
