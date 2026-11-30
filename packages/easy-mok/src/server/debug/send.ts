// 调试请求的服务端发送: 构建请求体, 经 node:http/https 发出(可走 HTTP 代理), 手动跟随重定向, 边解压边写盘
import crypto from "crypto";
import fs from "fs";
import http from "http";
import https from "https";
import net from "net";
import path from "path";
import tls from "tls";
import zlib from "zlib";
import type { Transform } from "stream";
import { pipeline } from "stream/promises";
import { SECRET_HEADERS } from "../journal";
import { MockError } from "../util";
import { baseType, extOfFile, extOfType, isTextExt, typeOfExt } from "../mime";
import type { ResolvedRequest } from "./vars";

export const BODY_LIMIT = 50 * 1024 * 1024;
const REQ_INLINE_LIMIT = 64 * 1024;
const MAX_REDIRECTS = 10;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export type SentRequest = {
	method: string;
	url: string;
	headers: Array<[string, string]>;
	body:
		| { type: "none" }
		| { type: "text"; text: string }
		| { type: "binary"; file: string; size: number; sha256: string };
};
export type ReceivedResponse = {
	status: number;
	statusText: string;
	httpVersion: string;
	headers: Array<[string, string]>;
	body: {
		file: string | null;
		contentType: string | null;
		charset: string | null;
		size: number;
		sha256: string;
		originalEncoding: string | null;
		decoded: boolean;
		decodeFailed?: boolean;
		truncated: boolean;
	};
	redirects: Array<{ status: number; location: string }>;
};
export type SendResult = {
	request: SentRequest;
	response: ReceivedResponse | null;
	error: { code: string; message: string } | null;
	timing: { durationMs: number; ttfbMs: number | null };
};

/** 发送失败的原因; code 写入历史, 不抛给调用方 */
class SendError extends Error {
	code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
	}
}

const sha256 = (data: Buffer | string) => crypto.createHash("sha256").update(data).digest("hex");
const has = (headers: Array<[string, string]>, name: string) => headers.some(([k]) => k === name);

/** 相对 mock 目录的文件; 越界或不存在时抛 400 */
type FilePart = { file: string; size: number };
type Upload = Buffer | FilePart;

const localFile = (folder: string, rel: unknown): FilePart => {
	if (typeof rel !== "string" || !rel.trim())
		throw new MockError("BAD_REQUEST", 400, "请填写文件路径", { field: "body" });
	const file = path.resolve(folder, rel);
	// 目录归属在 realpath 之后校验: 符号链接指向目录外时, 前缀检查会被绕过
	const root = fs.realpathSync(folder) + path.sep;
	let realFile: string;
	try {
		realFile = fs.realpathSync(file);
	} catch {
		throw new MockError("BAD_REQUEST", 400, `文件不存在: ${rel}`, { field: "body" });
	}
	if (!realFile.startsWith(root))
		throw new MockError("BAD_REQUEST", 400, `文件必须位于 mock 目录内: ${rel}`, {
			field: "body",
		});
	try {
		const stat = fs.statSync(realFile);
		if (!stat.isFile()) throw new Error("not a file");
		return { file: realFile, size: stat.size };
	} catch {
		throw new MockError("BAD_REQUEST", 400, `文件不存在: ${rel}`, { field: "body" });
	}
};
const bytesOf = (part: Upload) => (Buffer.isBuffer(part) ? part.length : part.size);
const checkUploadSize = (size: number) => {
	if (size > BODY_LIMIT)
		throw new MockError("BAD_REQUEST", 413, "调试请求体超过 50 MiB", { field: "body" });
};

/** 按请求体类型生成字节与默认 content-type */
export const buildBody = (
	body: Record<string, any>,
	folder: string
): { data: Buffer | Upload[] | null; type: string | null } => {
	switch (body.type) {
		case "json":
			return {
				data: Buffer.from(JSON.stringify(body.content ?? null)),
				type: "application/json",
			};
		case "text":
			return {
				data: Buffer.from(String(body.content ?? "")),
				type: "text/plain; charset=utf-8",
			};
		case "form": {
			const params = new URLSearchParams();
			(body.fields || []).forEach(
				(r: [string, string, boolean]) =>
					r[2] !== false && r[0] && params.append(r[0], r[1])
			);
			return {
				data: Buffer.from(params.toString()),
				type: "application/x-www-form-urlencoded",
			};
		}
		case "multipart": {
			const boundary = `----easymok${crypto.randomBytes(12).toString("hex")}`;
			const chunks: Upload[] = [];
			let size = 0;
			const append = (...parts: Upload[]) => {
				size += parts.reduce((sum, part) => sum + bytesOf(part), 0);
				checkUploadSize(size);
				chunks.push(...parts);
			};
			const quote = (s: string) => s.replace(/"/g, "%22").replace(/\r|\n/g, " ");
			(body.parts || []).forEach(
				(p: { name: string; value?: string; file?: string; enabled?: boolean }) => {
					if (p.enabled === false || !p.name) return;
					if (p.file !== undefined) {
						const part = localFile(folder, p.file);
						append(
							Buffer.from(
								`--${boundary}\r\ncontent-disposition: form-data; name="${quote(p.name)}"; filename="${quote(path.basename(part.file))}"\r\ncontent-type: ${typeOfExt(extOfFile(part.file))}\r\n\r\n`
							),
							part,
							Buffer.from("\r\n")
						);
					} else {
						append(
							Buffer.from(
								`--${boundary}\r\ncontent-disposition: form-data; name="${quote(p.name)}"\r\n\r\n${p.value ?? ""}\r\n`
							)
						);
					}
				}
			);
			append(Buffer.from(`--${boundary}--\r\n`));
			return { data: chunks, type: `multipart/form-data; boundary=${boundary}` };
		}
		case "binary": {
			const part = localFile(folder, body.file);
			checkUploadSize(part.size);
			return { data: [part], type: typeOfExt(extOfFile(part.file)) };
		}
		default:
			return { data: null, type: null };
	}
};

async function* uploadChunks(parts: Upload[], signal: AbortSignal) {
	for (const part of parts) {
		signal.throwIfAborted();
		if (Buffer.isBuffer(part)) {
			yield part;
		} else if (part.size) {
			let size = 0;
			const input = fs.createReadStream(part.file, { end: part.size - 1, signal });
			for await (const chunk of input) {
				size += chunk.length;
				yield chunk as Buffer;
			}
			if (size !== part.size) throw new SendError("REQUEST_READ_FAILED", "上传文件已变化");
		}
	}
}

/** [名, 值] 列表转 node:http 的头对象, 同名头合并为数组以保留重复项 */
const headerObject = (headers: Array<[string, string]>) => {
	const out: Record<string, string | string[]> = {};
	headers.forEach(([k, v]) => {
		const cur = out[k];
		out[k] = cur === undefined ? v : Array.isArray(cur) ? [...cur, v] : [cur, v];
	});
	return out;
};

type Hop = { res: http.IncomingMessage; ttfbMs: number };

/** 发出单跳请求; 代理为 http://[user:pass@]host:port, https 目标经 CONNECT 隧道 */
const requestOnce = (
	target: URL,
	method: string,
	headers: Array<[string, string]>,
	body: Upload | null,
	settings: { insecureTLS: boolean; proxy: string | null },
	started: number,
	signal: AbortSignal
) =>
	new Promise<Hop>((resolve, reject) => {
		const secure = target.protocol === "https:";
		if (!secure && target.protocol !== "http:") {
			return reject(new SendError("BAD_PROTOCOL", "调试请求只支持 HTTP 和 HTTPS"));
		}
		const port = Number(target.port) || (secure ? 443 : 80);
		const hostHeader = target.host;
		const headerList: Array<[string, string]> = has(headers, "host")
			? headers
			: [["host", hostHeader], ...headers];
		const proxy = settings.proxy ? new URL(settings.proxy) : null;
		const proxyAuth =
			proxy && proxy.username
				? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}`
				: null;
		let req: http.ClientRequest | null = null;
		const fail = (err: Error) => reject(err);
		const onAbort = () => {
			if (req) req.destroy(new SendError("ABORTED", "请求已取消"));
			reject(new SendError("ABORTED", "请求已取消"));
		};
		if (signal.aborted) return onAbort();
		signal.addEventListener("abort", onAbort, { once: true });
		const done = () => signal.removeEventListener("abort", onAbort);
		const start = (
			options: http.RequestOptions,
			mod: typeof http | typeof https,
			cleanup?: () => void
		) => {
			req = mod.request(options, res => {
				done();
				// 响应体读完后释放代理隧道
				if (cleanup) res.on("close", cleanup);
				resolve({ res, ttfbMs: Date.now() - started });
			});
			req.on("error", err => {
				done();
				cleanup?.();
				fail(err);
			});
			if (!body || Buffer.isBuffer(body)) {
				req.end(body ?? undefined);
			} else {
				const input = fs.createReadStream(body.file);
				input.on("error", () =>
					req?.destroy(new SendError("REQUEST_READ_FAILED", "无法读取已准备的请求体"))
				);
				req.once("close", () => input.destroy());
				input.pipe(req);
			}
		};
		const base = { method, headers: headerObject(headerList) };
		if (!proxy) {
			start(
				{
					...base,
					host: target.hostname.replace(/^\[|\]$/g, ""),
					port,
					path: target.pathname + target.search,
					servername: target.hostname,
					rejectUnauthorized: !settings.insecureTLS,
				} as https.RequestOptions,
				secure ? https : http
			);
			return;
		}
		const proxyHost = proxy.hostname.replace(/^\[|\]$/g, "");
		const proxyPort = Number(proxy.port) || 80;
		if (!secure) {
			start(
				{
					...base,
					host: proxyHost,
					port: proxyPort,
					path: target.toString(),
					headers: headerObject(
						proxyAuth ? [...headerList, ["proxy-authorization", proxyAuth]] : headerList
					),
				},
				http
			);
			return;
		}
		const connect = http.request({
			host: proxyHost,
			port: proxyPort,
			method: "CONNECT",
			path: `${target.hostname}:${port}`,
			headers: {
				host: `${target.hostname}:${port}`,
				...(proxyAuth ? { "proxy-authorization": proxyAuth } : {}),
			},
		});
		req = connect;
		connect.once("connect", (res, socket) => {
			if (res.statusCode !== 200) {
				socket.destroy();
				done();
				return fail(new SendError("PROXY_FAILED", `代理拒绝建立隧道: ${res.statusCode}`));
			}
			// agent:false 创建的临时 Agent 不调用请求选项上的 createConnection,
			// 改用显式 Agent 把 TLS 建立在已建立的 CONNECT 隧道上
			const agent = new https.Agent({ keepAlive: false });
			agent.createConnection = () =>
				tls.connect({
					socket,
					// host 参与证书主机名校验, 缺省时按隧道对端(代理)地址校验, IP 目标会误报
					// ALTNAME_INVALID; SNI 不能是 IP 地址
					host: target.hostname.replace(/^\[|\]$/g, ""),
					servername: net.isIP(target.hostname) ? undefined : target.hostname,
					rejectUnauthorized: !settings.insecureTLS,
				});
			const cleanup = () => {
				agent.destroy();
				socket.destroy();
			};
			start(
				{
					...base,
					host: target.hostname.replace(/^\[|\]$/g, ""),
					port,
					path: target.pathname + target.search,
					servername: target.hostname,
					agent,
				} as https.RequestOptions,
				https,
				cleanup
			);
		});
		connect.on("error", err => {
			done();
			fail(err);
		});
		connect.end();
	});

const decoderOf = (encoding: string): Transform | null => {
	if (encoding === "gzip" || encoding === "x-gzip") return zlib.createGunzip();
	if (encoding === "deflate") return zlib.createInflate();
	if (encoding === "br") return zlib.createBrotliDecompress();
	if (encoding === "zstd" && typeof (zlib as any).createZstdDecompress === "function") {
		return (zlib as any).createZstdDecompress() as Transform;
	}
	return null;
};

const truncatedBody = new Error("响应体超过保存上限");
const storageError = () => new SendError("RESPONSE_WRITE_FAILED", "无法保存调试响应体");
class DecodeError extends Error {}

const captureBody = async (
	openSource: () => NodeJS.ReadableStream,
	file: string,
	signal: AbortSignal,
	decoder?: Transform
) => {
	const output = await fs.promises.open(file, "wx").catch(() => {
		throw storageError();
	});
	const hash = crypto.createHash("sha256");
	let size = 0;
	let truncated = false;
	const save = async (chunks: AsyncIterable<Buffer>) => {
		for await (const chunk of chunks) {
			const part = chunk.subarray(0, BODY_LIMIT - size);
			await output.writeFile(part).catch(() => {
				throw storageError();
			});
			hash.update(part);
			size += part.length;
			if (part.length < chunk.length) throw truncatedBody;
		}
	};
	try {
		const source = openSource();
		if (decoder) {
			let firstFailure: "source" | "decoder" | undefined;
			source.once("error", () => {
				firstFailure ??= "source";
			});
			decoder.once("error", () => {
				firstFailure ??= "decoder";
			});
			try {
				await pipeline(source, decoder, save, { signal });
			} catch (err) {
				if (
					firstFailure === "decoder" &&
					!(err instanceof SendError) &&
					err !== truncatedBody &&
					!signal.aborted
				)
					throw new DecodeError();
				throw err;
			}
		} else await pipeline(source, save, { signal });
	} catch (err) {
		if (err !== truncatedBody) throw err;
		truncated = true;
	} finally {
		await output.close().catch(() => {
			throw storageError();
		});
	}
	return { size, truncated, sha256: hash.digest("hex") };
};

/** 压缩响应先保存有界原文, 之后解压; 解压失败时仍可使用完整原文。 */
const saveBody = async (res: http.IncomingMessage, dir: string, signal: AbortSignal) => {
	const contentType =
		typeof res.headers["content-type"] === "string" ? res.headers["content-type"] : null;
	const charset =
		(/charset=([^;]+)/i.exec(contentType || "")?.[1] || "").trim().replace(/^"|"$/g, "") ||
		null;
	const encoding = String(res.headers["content-encoding"] || "")
		.trim()
		.toLowerCase();
	const originalEncoding = encoding && encoding !== "identity" ? encoding : null;
	const decoder = originalEncoding ? decoderOf(originalEncoding) : null;
	const file = path.join(dir, `raw.${extOfType(contentType)}`);
	const rawTmp = path.join(dir, "raw.encoded.tmp");
	const abort = () => res.destroy();
	let responseError: Error | undefined;
	const rememberError = (err: Error) => {
		responseError = err;
	};
	res.on("error", rememberError);
	signal.addEventListener("abort", abort, { once: true });
	try {
		signal.throwIfAborted();
		let captured = await captureBody(
			() => {
				if (responseError) throw responseError;
				return res;
			},
			decoder ? rawTmp : file,
			signal
		);
		let decoded = !originalEncoding || captured.size === 0;
		let decodeFailed = false;
		if (decoder) {
			if (!captured.truncated && captured.size > 0) {
				try {
					captured = await captureBody(
						() => fs.createReadStream(rawTmp),
						file,
						signal,
						decoder
					);
					decoded = true;
				} catch (err) {
					if (!(err instanceof DecodeError)) throw err;
					decodeFailed = true;
				}
			}
			if (!decoded) await fs.promises.rename(rawTmp, file);
		}
		const empty = captured.size === 0 && !captured.truncated;
		if (empty) await fs.promises.rm(file, { force: true });
		return {
			...captured,
			file: empty ? null : path.basename(file),
			contentType: contentType ? baseType(contentType) : null,
			charset,
			originalEncoding,
			decoded,
			...(decodeFailed ? { decodeFailed: true } : {}),
		};
	} catch (err) {
		res.destroy();
		await fs.promises.rm(file, { force: true }).catch(() => {});
		if (signal.aborted) throw new SendError("ABORTED", "请求已取消");
		if (!res.complete && ["ECONNRESET", "ERR_STREAM_PREMATURE_CLOSE"].includes(codeOf(err))) {
			throw new SendError("ABORTED", "响应被中断");
		}
		throw storageError();
	} finally {
		res.removeListener("error", rememberError);
		signal.removeEventListener("abort", abort);
		decoder?.destroy();
		if (decoder) await fs.promises.rm(rawTmp, { force: true }).catch(() => {});
	}
};

const codeOf = (err: any) =>
	err instanceof SendError
		? err.code
		: err && typeof err.code === "string"
			? err.code
			: "SEND_FAILED";

/**
 * 发送解析后的请求, 响应写入 dir. 失败(连接, 超时, 取消, 代理)时返回带 error 的结果, 不抛错;
 * 请求体构建失败(文件不存在等)直接抛 MockError, 由接口返回 400.
 */
export const performSend = async (opts: {
	resolved: ResolvedRequest;
	settings: {
		timeoutMs: number;
		followRedirects: boolean;
		insecureTLS: boolean;
		proxy: string | null;
	};
	folder: string;
	dir: string;
	signal: AbortSignal;
	/** 每一跳发送前取附加的 cookie 头, 收到响应后交回 set-cookie; Cookie jar 由调用方提供 */
	cookies?: {
		header: (url: URL) => string | null;
		store: (url: URL, setCookies: string[]) => void;
	};
}): Promise<SendResult> => {
	const { resolved, settings, dir } = opts;
	const built = buildBody(resolved.body, opts.folder);
	let headers = resolved.headers.filter(
		([k]) => k !== "content-length" && k !== "transfer-encoding"
	);
	if (built.data && !has(headers, "content-type"))
		headers.push(["content-type", built.type as string]);
	if (!has(headers, "accept-encoding")) headers.push(["accept-encoding", "gzip, deflate, br"]);
	const body = Array.isArray(built.data) ? null : built.data;
	const bodySize = Array.isArray(built.data)
		? built.data.reduce((sum, part) => sum + bytesOf(part), 0)
		: (body?.length ?? 0);
	checkUploadSize(bodySize);
	let method = resolved.method;
	let target = new URL(resolved.url);
	const started = Date.now();
	const controller = new AbortController();
	const abort = () => controller.abort();
	opts.signal.addEventListener("abort", abort, { once: true });
	if (opts.signal.aborted) abort();
	const withCookies = (url: URL) => {
		const jar = opts.cookies?.header(url);
		if (!jar) return headers;
		const manual = headers.find(([k]) => k === "cookie");
		if (!manual) return [...headers, ["cookie", jar]] as Array<[string, string]>;
		// 手写的同名 cookie 优先
		const names = new Set(manual[1].split(";").map(p => p.split("=")[0].trim()));
		const extra = jar.split("; ").filter(p => !names.has(p.split("=")[0].trim()));
		return headers.map(h =>
			h === manual && extra.length ? ["cookie", `${manual[1]}; ${extra.join("; ")}`] : h
		) as Array<[string, string]>;
	};
	let outbound: Upload | null = body;
	const sentHeaders = () => {
		const list = withCookies(target);
		const out: Array<[string, string]> = has(list, "host")
			? [...list]
			: [["host", target.host], ...list];
		if (outbound) out.push(["content-length", String(bytesOf(outbound))]);
		return out;
	};
	const request: SentRequest = {
		method,
		url: target.toString(),
		headers: [],
		body: { type: "none" },
	};
	const timer = setTimeout(
		() => controller.abort(new SendError("TIMEOUT", `请求超时(${settings.timeoutMs}ms)`)),
		settings.timeoutMs
	);
	const redirects: ReceivedResponse["redirects"] = [];
	try {
		if (controller.signal.aborted) throw new SendError("ABORTED", "请求已取消");
		const requestFile = path.join(dir, "req.bin");
		if (Array.isArray(built.data)) {
			const hash = crypto.createHash("sha256");
			try {
				await pipeline(
					async function* () {
						for await (const chunk of uploadChunks(
							built.data as Upload[],
							controller.signal
						)) {
							hash.update(chunk);
							yield chunk;
						}
					},
					fs.createWriteStream(requestFile, { flags: "wx" }),
					{ signal: controller.signal }
				);
			} catch {
				await fs.promises.rm(requestFile, { force: true }).catch(() => {});
				if (controller.signal.aborted) {
					throw controller.signal.reason instanceof SendError
						? controller.signal.reason
						: new SendError("ABORTED", "请求已取消");
				}
				throw new SendError("REQUEST_READ_FAILED", "无法准备调试请求体");
			}
			outbound = { file: requestFile, size: bodySize };
			request.body = {
				type: "binary",
				file: "req.bin",
				size: bodySize,
				sha256: hash.digest("hex"),
			};
		} else if (body) {
			const text =
				/^(text\/|application\/(json|x-www-form-urlencoded|xml|javascript))|\+json|\+xml/.test(
					baseType(String(headers.find(([k]) => k === "content-type")?.[1] || ""))
				);
			if (text && body.length <= REQ_INLINE_LIMIT) {
				request.body = { type: "text", text: body.toString("utf8") };
			} else {
				try {
					await fs.promises.writeFile(requestFile, body, {
						signal: controller.signal,
						flag: "wx",
					});
				} catch {
					await fs.promises.rm(requestFile, { force: true }).catch(() => {});
					if (controller.signal.aborted) {
						throw controller.signal.reason instanceof SendError
							? controller.signal.reason
							: new SendError("ABORTED", "请求已取消");
					}
					throw new SendError("REQUEST_WRITE_FAILED", "无法保存调试请求体");
				}
				request.body = {
					type: "binary",
					file: "req.bin",
					size: body.length,
					sha256: sha256(body),
				};
			}
		}
		let hopHeaders = sentHeaders();
		request.headers = hopHeaders;
		for (let hop = 0; ; hop++) {
			const { res, ttfbMs } = await requestOnce(
				target,
				method,
				hopHeaders,
				outbound,
				settings,
				started,
				controller.signal
			).catch(err => {
				throw controller.signal.reason instanceof SendError
					? controller.signal.reason
					: err;
			});
			const setCookies = res.headers["set-cookie"];
			if (setCookies && opts.cookies) {
				try {
					opts.cookies.store(target, setCookies);
				} catch (err) {
					res.destroy();
					throw err;
				}
			}
			const location = res.headers.location;
			if (settings.followRedirects && REDIRECTS.has(res.statusCode || 0) && location) {
				res.destroy();
				if (hop >= MAX_REDIRECTS)
					throw new SendError("TOO_MANY_REDIRECTS", `重定向超过 ${MAX_REDIRECTS} 次`);
				let next: URL;
				try {
					next = new URL(location, target);
				} catch {
					throw new SendError("BAD_REDIRECT", "重定向地址无效");
				}
				if (next.protocol !== "http:" && next.protocol !== "https:")
					throw new SendError("BAD_PROTOCOL", "重定向只支持 HTTP 和 HTTPS");
				redirects.push({ status: res.statusCode as number, location: next.toString() });
				const status = res.statusCode as number;
				if (
					status === 303 ||
					((status === 301 || status === 302) && method !== "GET" && method !== "HEAD")
				) {
					method = status === 303 && method === "HEAD" ? "HEAD" : "GET";
					outbound = null;
					headers = headers.filter(([k]) => k !== "content-type");
				}
				if (next.origin !== target.origin)
					headers = headers.filter(([k]) => k !== "host" && !SECRET_HEADERS.has(k));
				target = next;
				hopHeaders = sentHeaders();
				continue;
			}
			const raw = res.rawHeaders;
			const responseHeaders: Array<[string, string]> = [];
			for (let i = 0; i < raw.length; i += 2)
				responseHeaders.push([raw[i].toLowerCase(), raw[i + 1]]);
			const saved = await saveBody(res, dir, controller.signal).catch(err => {
				throw controller.signal.reason instanceof SendError
					? controller.signal.reason
					: err;
			});
			return {
				request,
				response: {
					status: res.statusCode || 0,
					statusText: res.statusMessage || "",
					httpVersion: res.httpVersion,
					headers: responseHeaders,
					body: saved,
					redirects,
				},
				error: null,
				timing: { durationMs: Date.now() - started, ttfbMs },
			};
		}
	} catch (err) {
		return {
			request,
			response: null,
			error: { code: codeOf(err), message: (err as Error).message || String(err) },
			timing: { durationMs: Date.now() - started, ttfbMs: null },
		};
	} finally {
		clearTimeout(timer);
		opts.signal.removeEventListener("abort", abort);
	}
};

/** 判断一个 raw 文件是否按文本处理(预览, diff) */
export const isTextFile = (file: string) => isTextExt(extOfFile(file));
