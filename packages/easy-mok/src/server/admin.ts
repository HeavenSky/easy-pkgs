// 管理接口 /__mock/api/* 与管理页静态资源
import fs from "fs";
import crypto from "crypto";
import path from "path";
import express from "express";
import type { NextFunction, Request as Req, Response as Res } from "express";
import type { IncomingMessage } from "http";
import { compileRoute, keyOfRouteId, parseKey, splitUrl } from "./route";
import { resolveScene } from "./scene";
import type { DisplayKind, Scene, Envelope } from "./scene";
import { normalizeEnvelope } from "./files";
import { compileScript } from "./script";
import { extOfFile, isTextExt, typeOfExt } from "./mime";
import { streamFile } from "./respond";
import { isLoopback } from "./security";
import type { LanControl } from "./lan";
import { createDebugApi } from "./debug/api";
import { DEBUG_DIR } from "./debug/names";
import type { Refs } from "./debug/refs";
import { loadSnapshot, replayHeaders, sceneAvailable } from "./debug/refs";
import { matchRoute } from "./route";
import type { createFileStore } from "./files";
import { MockError, assertName, etagOf, isFinalStatus, writeFileAtomic } from "./util";
import { DROP_HEADERS, SECRET_HEADERS } from "./journal";
import type { createJournal } from "./journal";
import type { RouteEntry, createRegistry } from "./loader";
import type { MockState, createStateStore } from "./state";
import type { createEvents } from "./events";
import { DEFAULT_IGNORE, validateIgnore } from "./ignore";
import type { createIgnore } from "./ignore";

export const UI_DIR = path.join(__dirname, "../../dist/ui");
const FLOAT_LOADER = path.join(__dirname, "../../src/float/loader.js");
const SPA_PATHS = /^\/(routes|logs|groups|diagnostics|debug)?(\/.*)?$/;
const jsonSafe = (value: unknown) => {
	try {
		return JSON.parse(JSON.stringify(value === undefined ? null : value));
	} catch {
		return String(value);
	}
};

/**
 * 发送包内固定文件. pnpm 把包装在 node_modules/.pnpm/ 下, express 5 默认 dotfiles: "ignore" 会按整条路径拒绝;
 * 出错时自行响应, 不交给错误处理中间件打印堆栈.
 */
const sendOwnFile = (res: Res, file: string) => {
	res.sendFile(file, { dotfiles: "allow" }, err => {
		if (!err) {
			return;
		}
		if ((err as NodeJS.ErrnoException).code !== "ECONNABORTED") {
			console.warn("[easy-mok] 发送文件失败:", file, err.message);
		}
		if (res.headersSent) {
			res.end();
			return;
		}
		res.status(Number((err as any).status || (err as any).statusCode) || 404).end();
	});
};

const parseIfMatch = (header: string | undefined) =>
	header ? String(header).replace(/^W\//, "").replace(/^"|"$/g, "") : null;

export interface AdminContext {
	registry: ReturnType<typeof createRegistry>;
	store: ReturnType<typeof createStateStore>;
	journal: ReturnType<typeof createJournal>;
	events: ReturnType<typeof createEvents>;
	fileStore: ReturnType<typeof createFileStore>;
	guard: (req: IncomingMessage) => void;
	bootId: string;
	folder: string;
	/** 调试存储目录, 缺省为 <folder>/__debug__ */
	debugDir?: string;
	version: string;
	float: boolean;
	ignore: ReturnType<typeof createIgnore>;
	/** 局域网开关的运行时状态 */
	lan: LanControl;
	/** 场景引用快照的索引与改写 */
	refs: Refs;
	/** 场景的展示类型, 由 responder 按无参函数的实际返回值给出 */
	sceneKind?: (scene: Scene) => DisplayKind;
}

export const createAdmin = (ctx: AdminContext) => {
	const { registry, store, journal, events, fileStore } = ctx;
	const debugDir = ctx.debugDir || path.join(ctx.folder, DEBUG_DIR);
	const router = express.Router();
	const changed = (scope: string) => events.emit("changed", { scope });

	const routeOf = (id: string) => {
		const route = registry.routes.get(keyOfRouteId(id));
		if (!route) {
			throw new MockError("NOT_FOUND", 404, "路由不存在或已被删除", { id });
		}
		return route;
	};

	const summary = (route: RouteEntry) => {
		const state = store.get();
		const rs = state.routes[route.id] || {};
		const stat = registry.stats.get(route.id);
		return {
			id: route.id,
			key: route.key,
			methods: route.methods,
			path: route.path,
			weight: route.weight,
			source: route.source,
			scenes: [...route.scenes.keys()],
			active: resolveScene({
				routeId: route.id,
				has: n => sceneAvailable(route.scenes.get(n), debugDir),
				state,
			}),
			mode: rs.mode || "mock",
			delay: rs.delay ?? null,
			status: rs.status ?? null,
			hits: stat ? stat.hits : 0,
			lastHit: stat ? stat.lastHit : null,
		};
	};

	const bodyFileInfo = (scene: Scene) => {
		if (!scene.file) {
			return null;
		}
		const ext = extOfFile(scene.file);
		let size = 0;
		let exists = true;
		try {
			size = fs.statSync(fileStore.bodyFilePath((scene.value as Envelope).bodyFile!)).size;
		} catch {
			exists = false;
		}
		return {
			path: String((scene.value as Envelope).bodyFile),
			size,
			contentType: typeOfExt(ext),
			text: isTextExt(ext),
			exists,
		};
	};

	const sceneDetail = (scene: Scene) => {
		let content: unknown;
		if (scene.kind === "function" || scene.kind === "proxy") {
			content = { source: String(scene.value).slice(0, 2048) };
		} else {
			content = jsonSafe(scene.value);
		}
		return {
			name: scene.name,
			source: scene.source,
			kind: ctx.sceneKind ? ctx.sceneKind(scene) : scene.kind,
			editable: scene.source === "json",
			overrides: !!scene.overrides,
			content,
			etag: scene.etag || null,
			bodyFile: bodyFileInfo(scene),
			ref: scene.ref
				? { snapshot: scene.ref, broken: !loadSnapshot(debugDir, scene.ref) }
				: null,
		};
	};

	const diagnostics = () => {
		const state = store.get();
		const list = [...registry.diagnostics];
		store.problems.forEach(message => list.push({ type: "state", message }));
		Object.entries(state.routes).forEach(([id, rs]) => {
			const route = registry.routes.get(keyOfRouteId(id));
			if (!route) {
				list.push({
					type: "stale-state",
					message: `状态中引用了已不存在的路由: ${keyOfRouteId(id)}`,
					routeId: id,
				});
			} else if (rs.scene && !route.scenes.has(rs.scene)) {
				list.push({
					type: "stale-state",
					message: `路由 ${route.key} 手选的场景 ${rs.scene} 已不存在`,
					routeId: id,
					key: route.key,
				});
			}
		});
		Object.entries(state.groups).forEach(([name, map]) => {
			Object.entries(map).forEach(([id, scene]) => {
				const route = registry.routes.get(keyOfRouteId(id));
				if (!route || !route.scenes.has(scene)) {
					list.push({
						type: "stale-state",
						message: `场景组 ${name} 引用了不存在的${route ? `场景 ${scene}` : `路由 ${keyOfRouteId(id)}`}`,
						routeId: id,
					});
				}
			});
		});
		return list;
	};

	/** 局域网开关状态; 可达性按收到本次请求的 server 的监听地址判断, 拿不到时为 unknown */
	const lanInfo = (req?: IncomingMessage) => {
		const { lan } = ctx;
		const server = req ? ((req.socket as any)?.server as { address?: () => unknown }) : null;
		const addr = server && typeof server.address === "function" ? server.address() : null;
		const bound =
			addr && typeof addr === "object" ? (addr as { address: string; port: number }) : null;
		const loopback = bound ? bound.address === "localhost" || isLoopback(bound.address) : null;
		const extra = lan.listening.addresses;
		let reachable: "yes" | "no" | "unknown";
		if (!lan.access) {
			reachable = "no";
		} else if (extra.length) {
			reachable = "yes";
		} else if (loopback === null) {
			reachable = "unknown";
		} else {
			reachable = loopback ? "no" : "yes";
		}
		const listening = extra.length
			? extra
			: lan.access && bound && !loopback
				? [
						`${bound.address.includes(":") ? `[${bound.address}]` : bound.address}:${bound.port}`,
					]
				: [];
		return {
			access: lan.access,
			send: lan.send,
			initial: lan.initial,
			canToggle: !!req && isLoopback(req.socket.remoteAddress || ""),
			reachable,
			listening,
			errors: lan.listening.errors,
		};
	};

	/** 路由推荐: 方法相同(或 ALL)且路径能匹配的全部路由 */
	const routeCandidates = (method: string, pathname: string) =>
		[...registry.routes.values()]
			.filter(
				r =>
					(r.methods.includes(method) || r.methods.includes("ALL")) &&
					matchRoute(r.compiled, pathname)
			)
			.sort((a, b) => b.weight - a.weight || a.order - b.order)
			.map(r => ({ routeId: r.id, key: r.key }));

	const debug = createDebugApi({
		folder: ctx.folder,
		debugDir,
		state: store,
		emit: changed,
		lan: ctx.lan,
		refs: ctx.refs,
		routeCandidates,
	});

	const meta = async (req?: IncomingMessage) => {
		const history = await debug.historyInfo();
		const state = store.get();
		return {
			name: "easy-mok",
			version: ctx.version,
			bootId: ctx.bootId,
			folder: ctx.folder,
			stateFile: store.file,
			enabled: {
				code: registry.codeEnabled,
				state: state.enabled,
				effective: registry.codeEnabled && state.enabled,
			},
			group: state.group,
			logLevel: state.logLevel,
			readOnly: store.readOnly,
			float: ctx.float,
			counts: { routes: registry.routes.size, files: registry.fileCount },
			diagnostics: diagnostics(),
			lan: lanInfo(req),
			debug: history,
			env: { node: process.version, platform: process.platform },
		};
	};

	const wrap =
		(fn: (req: Req, res: Res) => unknown) => async (req: Req, res: Res, next: NextFunction) => {
			try {
				const out = await fn(req, res);
				if (out !== undefined && !res.headersSent) {
					res.json(out);
				}
			} catch (err) {
				next(err);
			}
		};

	const updateState = (mutate: (draft: MockState) => void, scope: string) => {
		try {
			store.update(mutate);
		} catch (err) {
			throw new MockError("IO_ERROR", 500, "写入状态文件失败", undefined, { cause: err });
		}
		changed(scope);
	};

	router.use((req, res, next) => {
		res.setHeader("x-mock-boot", ctx.bootId);
		try {
			ctx.guard(req);
			next();
		} catch (err) {
			next(err);
		}
	});

	// ---- 静态资源 ----
	router.get("/float.js", (_req, res) => {
		res.setHeader("cache-control", "no-cache");
		res.type("application/javascript");
		sendOwnFile(res, FLOAT_LOADER);
	});
	router.use(
		"/ui",
		express.static(UI_DIR, {
			index: false,
			setHeaders: (res, file) => {
				res.setHeader(
					"cache-control",
					/[\\/]assets[\\/]/.test(file)
						? "public, max-age=31536000, immutable"
						: "no-cache"
				);
			},
		})
	);

	// ---- 接口 ----
	const api = express.Router();
	api.use(express.json({ limit: "2mb", strict: false }));

	api.get(
		"/meta",
		wrap(req => meta(req))
	);

	/** 局域网开关只能在本机切换; 局域网用户无法自行放开访问 */
	api.put(
		"/lan",
		wrap(req => {
			if (!isLoopback(req.socket.remoteAddress || "")) {
				throw new MockError("FORBIDDEN", 403, "局域网开关只能在本机的管理页中切换");
			}
			const body = req.body || {};
			["access", "send"].forEach(k => {
				if (k in body && typeof body[k] !== "boolean") {
					throw new MockError("BAD_REQUEST", 400, `${k} 必须是布尔值`, { field: k });
				}
			});
			if (body.send === true && !(body.access ?? ctx.lan.access)) {
				throw new MockError(
					"BAD_REQUEST",
					400,
					"需要先允许局域网访问, 才能允许局域网代发",
					{ field: "send" }
				);
			}
			ctx.lan.set({ access: body.access, send: body.send });
			changed("meta");
			return lanInfo(req);
		})
	);

	api.get(
		"/routes",
		wrap(req => {
			const q = String(req.query.q || "").toLowerCase();
			return [...registry.routes.values()]
				.sort((a, b) => a.order - b.order)
				.filter(r => !q || r.key.toLowerCase().includes(q))
				.map(summary);
		})
	);

	api.get(
		"/routes/:id",
		wrap(req => {
			const route = routeOf(String(req.params.id));
			return { route: summary(route), scenes: [...route.scenes.values()].map(sceneDetail) };
		})
	);

	api.patch(
		"/routes/:id/state",
		wrap(req => {
			const route = routeOf(String(req.params.id));
			const body = req.body || {};
			if ("scene" in body && body.scene !== null && !route.scenes.has(body.scene)) {
				throw new MockError("NOT_FOUND", 404, `场景不存在: ${body.scene}`, {
					field: "scene",
				});
			}
			if (
				"mode" in body &&
				body.mode !== null &&
				body.mode !== "mock" &&
				body.mode !== "pass"
			) {
				throw new MockError("BAD_REQUEST", 400, "mode 只能是 mock 或 pass", {
					field: "mode",
				});
			}
			if (
				"delay" in body &&
				body.delay !== null &&
				!(Number.isInteger(body.delay) && body.delay >= 0 && body.delay <= 60000)
			) {
				throw new MockError("BAD_REQUEST", 400, "延迟必须是 0-60000 的整数毫秒", {
					field: "delay",
				});
			}
			if ("status" in body && body.status !== null && !isFinalStatus(body.status)) {
				throw new MockError("BAD_REQUEST", 400, "状态码必须是 200-599 的整数", {
					field: "status",
				});
			}
			updateState(draft => {
				const rs = { ...draft.routes[route.id] };
				["scene", "mode", "delay", "status"].forEach(k => {
					if (!(k in body)) {
						return;
					}
					if (body[k] === null || (k === "mode" && body[k] === "mock")) {
						delete (rs as any)[k];
					} else {
						(rs as any)[k] = body[k];
					}
				});
				if (Object.keys(rs).length) {
					draft.routes[route.id] = rs;
				} else {
					delete draft.routes[route.id];
				}
			}, "routes");
			return summary(route);
		})
	);

	/** 脚本在宿主进程中执行, 等同于改 mock 源文件: 即使开启 lan 也只接受本机写入, 并在写入前编译检查 */
	const checkScript = (req: Req, key: string, envelope: Envelope) => {
		if (envelope.script === undefined) {
			return;
		}
		if (!isLoopback(req.socket.remoteAddress || "")) {
			throw new MockError("FORBIDDEN", 403, "脚本场景只能在本机的管理页中保存", {
				field: "script",
			});
		}
		try {
			compileScript(envelope.script, ctx.folder, fileStore.sceneFileOf(key));
		} catch (err) {
			throw new MockError(
				"BAD_REQUEST",
				400,
				`脚本无法编译: ${(err as Error).message || err}`,
				{ field: "script" }
			);
		}
	};

	const diskScene = (route: RouteEntry, name: string): Scene | undefined => {
		const scenes = fileStore.readScenes(route.key);
		if (!scenes || !Object.hasOwn(scenes, name)) return undefined;
		const env = scenes[name];
		let stat: fs.Stats | undefined;
		let file: string | undefined;
		if (typeof env?.bodyFile === "string") {
			try {
				file = fileStore.bodyFilePath(env.bodyFile);
				stat = fs.statSync(file);
			} catch (err) {
				if (!(err instanceof MockError) && (err as NodeJS.ErrnoException).code !== "ENOENT")
					throw new MockError("IO_ERROR", 500, "读取场景响应文件失败", undefined, {
						cause: err,
					});
			}
		}
		return {
			name,
			source: "json",
			kind: "envelope",
			value: env,
			etag: fileStore.sceneEtag(env, stat),
			file,
			ref: env?.ref,
			overrides:
				route.scenes.get(name)?.overrides || route.scenes.get(name)?.source === "code",
		};
	};

	const writeScene = (
		route: RouteEntry,
		name: string,
		raw: unknown,
		ifMatch: string | null,
		req: Req,
		force?: boolean,
		stage?: () => () => void
	) => {
		assertName(name, "场景名");
		const envelope = normalizeEnvelope(raw);
		checkScript(req, route.key, envelope);
		if (envelope.bodyFile) fileStore.bodyFilePath(envelope.bodyFile, true);
		const current = diskScene(route, name);
		if (!force && !current && ifMatch) throw new MockError("CONFLICT", 409, "场景已被删除");
		if (current && !force) {
			if (!ifMatch) {
				throw new MockError("CONFLICT", 409, `场景 ${name} 已存在`, {
					current: sceneDetail(current),
				});
			}
			if (ifMatch !== current.etag) {
				throw new MockError("CONFLICT", 409, "场景已被其他人修改", {
					current: sceneDetail(current),
				});
			}
		}
		const rollback = stage?.();
		try {
			fileStore.updateScenes(route.key, map => {
				map[name] = envelope;
			});
		} catch (err) {
			rollback?.();
			throw err;
		}
		registry.reloadNow();
		changed("routes");
		const fresh = routeOf(route.id).scenes.get(name) as Scene;
		return sceneDetail(fresh);
	};

	api.put(
		"/routes/:id/scenes/:name",
		wrap((req, res) => {
			const route = routeOf(String(req.params.id));
			const name = String(req.params.name);
			const existed = !!diskScene(route, name);
			const out = writeScene(
				route,
				name,
				req.body,
				parseIfMatch(req.headers["if-match"]),
				req
			);
			res.status(existed ? 200 : 201);
			return out;
		})
	);

	/** 从调试快照建场景: ref 模式写引用; copy 模式把响应拷进场景(小 JSON 内联, 其余写归属文件) */
	api.post(
		"/routes/:id/scenes/:name/from-snapshot",
		wrap((req, res) => {
			const route = routeOf(String(req.params.id));
			const name = assertName(String(req.params.name), "场景名");
			const body = req.body || {};
			if (body.mode !== "ref" && body.mode !== "copy") {
				throw new MockError("BAD_REQUEST", 400, "mode 只能是 ref 或 copy", {
					field: "mode",
				});
			}
			const sid = debug.snapshots.locate(String(body.snapshot || "")).id;
			const snap = loadSnapshot(debugDir, sid);
			if (!snap) {
				throw new MockError("BAD_REQUEST", 400, "快照响应不可用或不完整, 无法存为场景", {
					field: "snapshot",
				});
			}
			const response = snap.meta.response;
			const current = diskScene(route, name);
			if (current && body.overwrite !== true) {
				throw new MockError("CONFLICT", 409, `场景 ${name} 已存在`, {
					current: sceneDetail(current),
				});
			}
			let envelope: Record<string, unknown>;
			let stage: (() => () => void) | undefined;
			if (body.mode === "ref") {
				envelope = { ref: sid };
			} else {
				// envelope 的响应头只能一名一值: 同名头合并, set-cookie 不拷贝
				const headers: Record<string, string> = {};
				replayHeaders(snap.meta).forEach(([k, v]) => {
					if (k !== "set-cookie") headers[k] = headers[k] ? `${headers[k]}, ${v}` : v;
				});
				envelope = { status: response.status, headers };
				const info = response.body || {};
				const file = snap.file;
				let inline: { ok: boolean; value?: unknown } = { ok: false };
				if (!file) {
					inline = { ok: true, value: "" };
				} else if (
					extOfFile(file) === "json" &&
					info.decoded !== false &&
					info.size <= 1024 * 1024
				) {
					try {
						const text = fs.readFileSync(file, "utf8");
						const value = JSON.parse(text);
						inline = { ok: true, value: typeof value === "string" ? text : value };
					} catch {
						inline = { ok: false };
					}
				}
				if (inline.ok) {
					envelope.body = inline.value;
				} else if (file) {
					const dir = fileStore.ownedDirOf(route.key);
					const target = path.join(
						dir,
						`${name}-${crypto.randomBytes(8).toString("hex")}.raw.${extOfFile(file)}`
					);
					const relative = path
						.relative(fileStore.scenesDir, target)
						.split(path.sep)
						.join("/");
					envelope.bodyFile = relative;
					stage = () => {
						const validated = fileStore.bodyFilePath(relative, true);
						fs.mkdirSync(path.dirname(validated), { recursive: true });
						fs.copyFileSync(file, validated, fs.constants.COPYFILE_EXCL);
						return () => fs.rmSync(validated, { force: true });
					};
				}
			}
			const out = writeScene(route, name, envelope, null, req, true, stage);
			res.status(201);
			return out;
		})
	);

	const fileSceneOf = (req: Req) => {
		const route = routeOf(String(req.params.id));
		const name = String(req.params.name);
		const scene = route.scenes.get(name);
		if (!scene || !scene.file) {
			throw new MockError("NOT_FOUND", 404, `场景 ${name} 没有 bodyFile`);
		}
		return { route, name, scene };
	};

	// 文件原样返回; 管理接口与管理页同源, 用 sandbox 阻止 HTML 与 SVG 中的脚本在此源执行
	api.get("/routes/:id/scenes/:name/body", (req, res, next) => {
		try {
			const { scene } = fileSceneOf(req);
			const file = fileStore.bodyFilePath((scene.value as Envelope).bodyFile!);
			res.setHeader("content-security-policy", "sandbox");
			res.setHeader("x-content-type-options", "nosniff");
			res.setHeader("cache-control", "no-store");
			streamFile(req as any, res, file).catch(err =>
				next(new MockError("NOT_FOUND", 404, (err as Error).message))
			);
		} catch (err) {
			next(err);
		}
	});

	api.put(
		"/routes/:id/scenes/:name/body",
		wrap(req => {
			const route = routeOf(String(req.params.id));
			const name = String(req.params.name);
			const scene = diskScene(route, name);
			if (!scene || !scene.file) {
				const codeScene = route.scenes.get(name);
				if (codeScene?.file && codeScene.source !== "json")
					throw new MockError("READ_ONLY", 409, "代码声明的场景只读, 请修改 mock 源文件");
				throw new MockError("CONFLICT", 409, "场景响应文件已删除或不可编辑");
			}
			const file = fileStore.bodyFilePath((scene.value as Envelope).bodyFile!);
			if (scene.source !== "json") {
				throw new MockError("READ_ONLY", 409, "代码声明的场景只读, 请修改 mock 源文件");
			}
			if (!isTextExt(extOfFile(file))) {
				throw new MockError("BAD_REQUEST", 400, "只有文本类型的文件可以在线编辑");
			}
			const text = (req.body || {}).text;
			if (typeof text !== "string") {
				throw new MockError("BAD_REQUEST", 400, "text 必须是字符串", { field: "text" });
			}
			const ifMatch = parseIfMatch(req.headers["if-match"]);
			if (!ifMatch || ifMatch !== scene.etag) {
				throw new MockError("CONFLICT", 409, "场景已被其他人修改", {
					current: sceneDetail(scene),
				});
			}
			try {
				writeFileAtomic(file, text);
			} catch (err) {
				throw new MockError("IO_ERROR", 500, "写入场景文件失败", undefined, { cause: err });
			}
			registry.reloadNow();
			changed("routes");
			return sceneDetail(routeOf(route.id).scenes.get(name) as Scene);
		})
	);

	api.delete(
		"/routes/:id/scenes/:name",
		wrap((req, res) => {
			const route = routeOf(String(req.params.id));
			const name = String(req.params.name);
			const fromDisk = diskScene(route, name);
			const cached = route.scenes.get(name);
			const scene = fromDisk || (cached?.source === "code" ? cached : undefined);
			if (!scene) {
				throw new MockError("NOT_FOUND", 404, `场景不存在: ${name}`);
			}
			if (scene.source !== "json") {
				throw new MockError("READ_ONLY", 409, "代码声明的场景只读, 请修改 mock 源文件");
			}
			const ifMatch = parseIfMatch(req.headers["if-match"]);
			if (ifMatch && ifMatch !== scene.etag) {
				throw new MockError("CONFLICT", 409, "场景已被其他人修改", {
					current: sceneDetail(scene),
				});
			}
			fileStore.updateScenes(route.key, map => {
				delete map[name];
			});
			registry.reloadNow();
			changed("routes");
			res.status(204).end();
		})
	);

	const keyFromInput = (body: unknown) => {
		const b = (body || {}) as Record<string, any>;
		const methods = Array.isArray(b.methods) ? b.methods.map(m => String(m).toUpperCase()) : [];
		const routePath = typeof b.path === "string" ? b.path.trim() : "";
		if (!methods.length || methods.some(m => !/^[A-Z]+$/.test(m))) {
			throw new MockError("BAD_REQUEST", 400, "请至少选择一个请求方法", { field: "methods" });
		}
		if (!routePath.startsWith("/") || /\s/.test(routePath)) {
			throw new MockError("INVALID_ROUTE", 400, "路径必须以 / 开头且不含空白", {
				field: "path",
			});
		}
		try {
			compileRoute(routePath);
		} catch (err) {
			throw new MockError("INVALID_ROUTE", 400, `路径无法编译: ${(err as Error).message}`, {
				field: "path",
			});
		}
		const weight = Number(b.weight) || 0;
		const key = `${methods.join("|")}${weight ? `:${weight}` : ""} ${routePath}`;
		if (!parseKey(key)) {
			throw new MockError("INVALID_ROUTE", 400, "路由无法解析", { field: "path" });
		}
		if (registry.routes.has(key)) {
			throw new MockError("CONFLICT", 409, `路由已存在: ${key}`, { field: "path" });
		}
		return key;
	};

	/** 写入 __gui__.json(响应体为 null 时也记为 null, 加载时保留); 写入后未能加载则还原两个文件, 不留坏记录 */
	const createGuiRoute = (key: string, envelope: Envelope) => {
		const restore = fileStore.snapshot(key);
		try {
			fileStore.updateGui(routes => {
				routes[key] = envelope.body === undefined ? null : envelope.body;
			});
			const { status, headers, delay, script } = envelope;
			if (
				(status && status !== 200) ||
				(headers && Object.keys(headers).length) ||
				delay ||
				script !== undefined
			) {
				fileStore.updateScenes(key, map => {
					map.default = envelope;
				});
			}
		} catch (err) {
			restore();
			throw err;
		}
		registry.reloadNow(fileStore.guiFile);
		const route = registry.routes.get(key);
		if (!route) {
			const found = registry.diagnostics.filter(
				d => d.file === fileStore.guiFile || d.key === key
			);
			restore();
			registry.reloadNow();
			changed("routes");
			const reason = found.length ? found.map(d => d.message).join("; ") : "未知原因";
			throw new MockError("LOAD_ERROR", 500, `新建的路由未能加载, 已撤销写入: ${reason}`, {
				diagnostics: found,
			});
		}
		changed("routes");
		return route;
	};

	api.post(
		"/routes",
		wrap((req, res) => {
			const key = keyFromInput(req.body);
			const envelope = normalizeEnvelope((req.body || {}).response || { body: null });
			checkScript(req, key, envelope);
			const route = createGuiRoute(key, envelope);
			res.status(201);
			return summary(route);
		})
	);

	api.delete(
		"/routes/:id",
		wrap((req, res) => {
			const route = routeOf(String(req.params.id));
			if (route.source.type !== "gui") {
				throw new MockError("READ_ONLY", 409, "只能删除在管理页中新建的路由");
			}
			fileStore.updateGui(routes => {
				delete routes[route.key];
			});
			fileStore.updateScenes(route.key, map => {
				Object.keys(map).forEach(k => delete map[k]);
			});
			registry.reloadNow();
			updateState(draft => {
				delete draft.routes[route.id];
			}, "routes");
			res.status(204).end();
		})
	);

	const groupEtag = (map: Record<string, string>) => etagOf(Object.entries(map).sort());
	const groupList = () => {
		const { groups, group } = store.get();
		return {
			groups,
			active: group,
			etags: Object.fromEntries(
				Object.entries(groups).map(([name, map]) => [name, groupEtag(map)])
			),
		};
	};
	api.get("/groups", wrap(groupList));

	api.put(
		"/groups/:name",
		wrap(req => {
			const name = assertName(String(req.params.name), "场景组名");
			const body = req.body;
			if (!body || typeof body !== "object" || Array.isArray(body)) {
				throw new MockError(
					"BAD_REQUEST",
					400,
					"场景组内容必须是 { 路由 id: 场景名 } 对象"
				);
			}
			const map: Record<string, string> = {};
			Object.entries(body).forEach(([id, scene]) => {
				if (typeof scene !== "string" || !scene) {
					throw new MockError("BAD_REQUEST", 400, "场景名必须是非空字符串", {
						routeId: id,
					});
				}
				map[id] = scene;
			});
			const ifMatch = parseIfMatch(req.headers["if-match"]);
			updateState(draft => {
				const current = draft.groups[name];
				if (ifMatch && (!current || ifMatch !== groupEtag(current))) {
					throw new MockError("CONFLICT", 409, "场景组已被其他人修改或删除");
				}
				draft.groups[name] = map;
			}, "groups");
			return groupList();
		})
	);

	api.post(
		"/groups/:name/rename",
		wrap(req => {
			const name = String(req.params.name);
			const to = assertName((req.body || {}).to, "场景组名");
			const state = store.get();
			if (!state.groups[name]) {
				throw new MockError("NOT_FOUND", 404, `场景组不存在: ${name}`);
			}
			if (state.groups[to] && to !== name) {
				throw new MockError("CONFLICT", 409, `场景组已存在: ${to}`);
			}
			updateState(draft => {
				const g = draft.groups[name];
				delete draft.groups[name];
				draft.groups[to] = g;
				if (draft.group === name) {
					draft.group = to;
				}
			}, "groups");
			return groupList();
		})
	);

	api.delete(
		"/groups/:name",
		wrap((req, res) => {
			const name = String(req.params.name);
			if (!store.get().groups[name]) {
				throw new MockError("NOT_FOUND", 404, `场景组不存在: ${name}`);
			}
			updateState(draft => {
				delete draft.groups[name];
				if (draft.group === name) {
					draft.group = null;
				}
			}, "groups");
			res.status(204).end();
		})
	);

	api.post(
		"/groups/:name/snapshot",
		wrap((req, res) => {
			const name = assertName(String(req.params.name), "场景组名");
			if (store.get().groups[name] && !(req.body || {}).overwrite) {
				throw new MockError("CONFLICT", 409, `场景组已存在: ${name}`);
			}
			const state = store.get();
			const map: Record<string, string> = {};
			registry.routes.forEach(route => {
				const active = resolveScene({
					routeId: route.id,
					has: n => sceneAvailable(route.scenes.get(n), debugDir),
					state,
				});
				if (active.name !== "default") {
					map[route.id] = active.name;
				}
			});
			updateState(draft => {
				draft.groups[name] = map;
			}, "groups");
			res.status(201);
			return groupList();
		})
	);

	api.patch(
		"/state",
		wrap(req => {
			const body = req.body || {};
			if ("enabled" in body && typeof body.enabled !== "boolean") {
				throw new MockError("BAD_REQUEST", 400, "enabled 必须是布尔值", {
					field: "enabled",
				});
			}
			if ("group" in body && body.group !== null && !store.get().groups[body.group]) {
				throw new MockError("NOT_FOUND", 404, `场景组不存在: ${body.group}`, {
					field: "group",
				});
			}
			if ("logLevel" in body && !["silent", "hit", "all"].includes(body.logLevel)) {
				throw new MockError("BAD_REQUEST", 400, "logLevel 只能是 silent, hit 或 all", {
					field: "logLevel",
				});
			}
			updateState(draft => {
				if ("enabled" in body) {
					draft.enabled = body.enabled;
				}
				if ("group" in body) {
					draft.group = body.group;
				}
				if ("logLevel" in body) {
					draft.logLevel = body.logLevel;
				}
			}, "state");
			return meta(req);
		})
	);

	api.post(
		"/state/cleanup",
		wrap(() => {
			let removed = 0;
			updateState(draft => {
				Object.entries(draft.routes).forEach(([id, rs]) => {
					const route = registry.routes.get(keyOfRouteId(id));
					if (!route) {
						delete draft.routes[id];
						removed++;
						return;
					}
					if (rs.scene && !route.scenes.has(rs.scene)) {
						delete rs.scene;
						removed++;
					}
					if (!Object.keys(rs).length) {
						delete draft.routes[id];
					}
				});
				Object.values(draft.groups).forEach(map => {
					Object.entries(map).forEach(([id, scene]) => {
						const route = registry.routes.get(keyOfRouteId(id));
						if (!route || !route.scenes.has(scene)) {
							delete map[id];
							removed++;
						}
					});
				});
			}, "state");
			return { removed };
		})
	);

	api.delete(
		"/orphans",
		wrap(() => {
			const files = registry.orphans.map(o => o.file);
			files.forEach(file => fileStore.removeFile(file));
			registry.reloadNow();
			changed("routes");
			return { removed: files.length };
		})
	);

	// ---- 请求忽略 ----
	const ignoreConfig = () => {
		const { ignore } = store.get();
		const off = new Set(ignore.disabled);
		return {
			defaults: {
				enabled: ignore.defaults,
				/** 选项 ignoreDefaults: false 时内置规则强制关闭, 管理页开关无效 */
				forcedOff: !ctx.ignore.optionDefaults,
				rules: DEFAULT_IGNORE.map(r => ({
					pattern: r.pattern,
					reason: r.reason,
					enabled: !off.has(r.pattern),
				})),
			},
			options: ctx.ignore.optionRules,
			custom: ignore.custom,
		};
	};

	api.get(
		"/ignore",
		wrap(() => ignoreConfig())
	);

	/** 只校验不保存, 供管理页即时提示 */
	api.post(
		"/ignore/validate",
		wrap(req => {
			const rules = (req.body || {}).rules;
			if (!Array.isArray(rules)) {
				throw new MockError("BAD_REQUEST", 400, "rules 必须是字符串数组", {
					field: "rules",
				});
			}
			return { errors: validateIgnore(rules) };
		})
	);

	api.put(
		"/ignore",
		wrap(req => {
			const body = req.body || {};
			if ("defaults" in body && typeof body.defaults !== "boolean") {
				throw new MockError("BAD_REQUEST", 400, "defaults 必须是布尔值", {
					field: "defaults",
				});
			}
			const known = new Set(DEFAULT_IGNORE.map(r => r.pattern));
			if (
				"disabled" in body &&
				!(
					Array.isArray(body.disabled) &&
					body.disabled.every((p: unknown) => typeof p === "string" && known.has(p))
				)
			) {
				throw new MockError("BAD_REQUEST", 400, "disabled 只能包含内置规则", {
					field: "disabled",
				});
			}
			if ("custom" in body) {
				if (!Array.isArray(body.custom) || body.custom.length > 200) {
					throw new MockError(
						"BAD_REQUEST",
						400,
						"custom 必须是不超过 200 条的字符串数组",
						{ field: "custom" }
					);
				}
				const errors = validateIgnore(body.custom);
				if (errors.length) {
					throw new MockError(
						"INVALID_RULE",
						400,
						`第 ${errors[0].index + 1} 条规则无效: ${errors[0].error}`,
						{ field: "custom", errors }
					);
				}
			}
			updateState(draft => {
				if ("defaults" in body) {
					draft.ignore.defaults = body.defaults;
				}
				if ("disabled" in body) {
					draft.ignore.disabled = body.disabled;
				}
				if ("custom" in body) {
					draft.ignore.custom = body.custom.map((p: string) => p.trim());
				}
			}, "ignore");
			return ignoreConfig();
		})
	);

	api.get(
		"/logs",
		wrap(req => journal.list(req.query as any))
	);

	api.get(
		"/logs/:id",
		wrap(req => {
			const entry = journal.get(String(req.params.id));
			if (!entry) {
				throw new MockError("NOT_FOUND", 404, "日志条目不存在或已滚出缓冲区");
			}
			return entry;
		})
	);

	api.delete(
		"/logs",
		wrap((_req, res) => {
			journal.clear();
			changed("logs");
			res.status(204).end();
		})
	);

	api.post(
		"/logs/:id/scene",
		wrap((req, res) => {
			const entry = journal.get(String(req.params.id));
			if (!entry) {
				throw new MockError("NOT_FOUND", 404, "日志条目不存在或已滚出缓冲区");
			}
			const body = req.body || {};
			const name = assertName(body.name, "场景名");
			const { response } = entry;
			if (response.truncated) {
				throw new MockError("BAD_REQUEST", 400, "响应超过 256KB 已被截断, 无法存为场景");
			}
			if (response.bodyEncoding === "base64") {
				throw new MockError("BAD_REQUEST", 400, "二进制或无法解码的响应不能存为场景");
			}
			const headers: Record<string, string> = {};
			Object.entries(response.headers).forEach(([k, v]) => {
				if (!DROP_HEADERS.has(k) && !SECRET_HEADERS.has(k) && !k.startsWith("x-mock")) {
					headers[k] = v;
				}
			});
			// 空响应(204, DELETE 等无响应体)存为空字符串, 回放时同样不带响应体; JSON 的 null 仍为 null
			const isJsonString =
				response.bodyEncoding === "json" && typeof response.body === "string";
			const responseBody =
				response.bodyEncoding === "none"
					? ""
					: isJsonString
						? JSON.stringify(response.body)
						: response.body;
			const envelope = { status: entry.status || 200, headers, body: responseBody };
			let route: RouteEntry;
			if (body.routeId) {
				route = routeOf(String(body.routeId));
			} else if (entry.routeId) {
				route = routeOf(entry.routeId);
			} else {
				const key = keyFromInput(
					body.create || { methods: [entry.method], path: splitUrl(entry.url).pathname }
				);
				route = createGuiRoute(key, {
					body: responseBody,
					headers: isJsonString ? { "content-type": headers["content-type"] } : undefined,
				});
			}
			const out = writeScene(route, name, envelope, null, req, !!body.overwrite);
			res.status(201);
			return { route: summary(routeOf(route.id)), scene: out };
		})
	);

	api.use("/debug", debug.router);

	api.post(
		"/logs/:id/debug-request",
		wrap((req, res) => {
			const entry = journal.get(String(req.params.id));
			if (!entry) {
				throw new MockError("NOT_FOUND", 404, "日志条目不存在或已滚出缓冲区");
			}
			const out = debug.fromLog(entry, req.body || {});
			res.status(201);
			return out;
		})
	);

	api.get("/events", (req, res) => events.connect(req, res));

	api.use((_req, _res, next) => next(new MockError("NOT_FOUND", 404, "接口不存在")));
	router.use("/api", api);

	// ---- 管理页 ----
	router.get(SPA_PATHS, (req, res) => {
		const index = path.join(UI_DIR, "index.html");
		if (!fs.existsSync(index)) {
			res.status(503)
				.type("text/html; charset=utf-8")
				.send(
					"<!doctype html><meta charset=utf-8><title>easy-mok</title><p>管理页尚未构建: 在 easy-mok 包目录运行 <code>npm run build</code>.</p>"
				);
			return;
		}
		// 资源是相对路径, 按挂载前缀注入 <base>; req.baseUrl 含宿主的挂载路径与 /__mock
		let html = "";
		try {
			html = fs.readFileSync(index, "utf8");
		} catch {
			sendOwnFile(res, index);
			return;
		}
		const base = `${req.baseUrl}/ui/`.replace(/"/g, "&quot;");
		res.setHeader("cache-control", "no-cache");
		res.type("text/html; charset=utf-8").send(
			html.replace(/<head>/i, `<head>\n\t\t<base href="${base}" />`)
		);
	});

	router.use((err: any, _req: Req, res: Res, next: NextFunction) => {
		if (res.headersSent) {
			return next(err);
		}
		let e: MockError;
		if (err instanceof MockError) {
			e = err;
		} else if (err && err.type === "entity.too.large") {
			e = new MockError("PAYLOAD_TOO_LARGE", 413, "请求体超过 2MB");
		} else if (err && err.type === "entity.parse.failed") {
			e = new MockError("BAD_REQUEST", 400, "请求体不是合法的 JSON");
		} else {
			console.error("[easy-mok] 管理接口出错:", err);
			e = new MockError("INTERNAL", 500, "服务内部错误, 详见 dev server 控制台");
		}
		if (e.cause) {
			console.error("[easy-mok]", e.message, e.cause);
		}
		res.status(e.status).json({
			error: {
				code: e.code,
				message: e.message,
				...(e.details ? { details: e.details } : {}),
			},
		});
	});

	return { router, meta, etagOf };
};
