// 在可丢弃的工作树中验证单包构建、旧文件清理及失败保护.
import assert from "node:assert/strict";
import coreBuild from "../build/np-core.cjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { test } from "node:test";

function fixture(t) {
	const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "core-")));
	t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
	const packages = path.join(tmp, "packages");
	for (const name of ["easy-np", "easy-npd"]) {
		const src = path.join(import.meta.dirname, "../../packages", name);
		const dest = path.join(packages, name);
		fs.mkdirSync(path.join(dest, "lib"), { recursive: true });
		fs.copyFileSync(path.join(src, "package.json"), path.join(dest, "package.json"));
	}
	const source = path.join(packages, "_official_np_core");
	const output = path.join(packages, "easy-np/lib/_core");
	const core = path.join(import.meta.dirname, "../../packages/_official_np_core");
	const pkg = { files: [...coreBuild.files] };
	for (const file of pkg.files) {
		fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
		fs.copyFileSync(path.join(core, file), path.join(source, file));
	}
	function build(error) {
		const run = () => coreBuild.build(packages, "easy-np", pkg.files);
		if (error) assert.throws(run, error);
		else run();
	}
	return { source, output, pkg, build };
}

test("单包重建删除已撤下的生成文件, 保留未知文件并拒绝覆盖", t => {
	const { source, output, pkg, build } = fixture(t);
	const file = "cli/old.js";
	fs.writeFileSync(path.join(source, file), "module.exports = 1;");
	pkg.files.push(file);
	build();
	assert.equal(fs.readFileSync(path.join(output, file), "utf8"), "module.exports = 1;");
	pkg.files.pop();
	build();
	assert.ok(!fs.existsSync(path.join(output, file)));
	const unknown = path.join(output, "notes");
	fs.writeFileSync(unknown, "keep");
	build(/未登记/);
	assert.equal(fs.readFileSync(unknown, "utf8"), "keep");
});

test("拒绝越界、链接、未声明依赖或缺少的相对导入, 失败不替换原产物", t => {
	const { source, output, pkg, build } = fixture(t);
	build();
	const file = pkg.files[0];
	const dest = path.join(output, file);
	const original = fs.readFileSync(dest, "utf8");
	pkg.files.push("../other.js");
	build(/非法路径/);
	pkg.files.pop();
	for (const id of ["unknown-module", "./missing"]) {
		fs.writeFileSync(path.join(source, file), `require("${id}");`);
		build(/未声明/);
	}
	fs.symlinkSync(output, path.join(source, "outside"), "junction");
	pkg.files.push("outside/cli/commands.js");
	fs.writeFileSync(path.join(source, file), original);
	build(/非源码/);
	assert.equal(fs.readFileSync(dest, "utf8"), original);
});

test("scope 优先于镜像, 物理身份沿用两种尾斜杠约定", async () => {
	const { createSource } = await import("../../packages/_official_np_core/registry/identity.js");
	const options = { registry: "https://mirror", mirror: { officialRegistry: "https://public/" } };
	for (const trimSlash of [false, true]) {
		const { identity, mirrorFor, registryFor } = createSource({
			config: { get: key => key === "@a:registry" && "https://private/a" },
			foreignConfig: { registry: () => null },
			utils: { stripUrlAuth: value => value },
			trimSlash,
		});
		assert.equal(mirrorFor("@a/pkg", options), null);
		assert.equal(registryFor("@a/pkg", options), "https://private/a");
		assert.equal(registryFor("pkg", options), "https://public/");
		assert.notEqual(identity("@a/pkg", options), identity("pkg", options));
		assert.equal(
			identity("pkg", options) === identity("pkg", { registry: "https://public" }),
			trimSlash
		);
	}
});

test("摘要使用最强可用算法, 旧 manifest 仍可使用 shasum", async () => {
	const { default: digest } = await import("../../packages/_official_np_core/registry/digest.js");
	assert.deepEqual(digest({ integrity: "sha1-weak sha512-strong?opt" }), {
		algorithm: "sha512",
		encoding: "base64",
		digest: "strong",
	});
	assert.deepEqual(digest({ shasum: "legacy" }), {
		algorithm: "sha1",
		encoding: "hex",
		digest: "legacy",
	});
});

test("同会话并发只请求一次, 失败通知全部等待者后可重试, 新会话不复用", async () => {
	const { default: select } =
		await import("../../packages/_official_np_core/registry/metadata.js");
	const { EventEmitter, once } = await import("node:events");
	function session() {
		const events = new EventEmitter();
		events.await = async key => (await once(events, key))[0];
		return { cache: {}, events };
	}
	let calls = 0;
	const services = {
		async getFullPackageMeta() {
			if (++calls === 1) throw new Error("断流");
			return { versions: { "1.0.0": {} }, "dist-tags": { latest: "1.0.0" } };
		},
		debug() {},
		utils: { findMaxSatisfyingVersion: (spec, tags) => tags[spec] },
	};
	const run = options => select({ name: "fixture", fetchSpec: "*" }, options, services);
	const a = session();
	const failures = await Promise.allSettled([run(a), run(a)]);
	for (const result of failures) assert.equal(result.reason.message, "断流");
	assert.equal(calls, 1);
	const results = await Promise.all([run(a), run(a), run(session())]);
	for (const result of results) assert.equal(result.realPkgVersion, "1.0.0");
	assert.equal(calls, 3);
	assert.deepEqual(a.events.eventNames(), []);
});

test("选版按隐式标签与显式标签隔离, 重复范围只求值一次", async () => {
	const { default: select } =
		await import("../../packages/_official_np_core/registry/metadata.js");
	const options = { cache: {}, events: { emit() {} }, offline: true };
	let calls = 0;
	const services = {
		getFullPackageMeta: async () => ({
			versions: { "1.0.0": {}, "2.0.0": {} },
			"dist-tags": { latest: "2.0.0" },
		}),
		utils: {
			findMaxSatisfyingVersion(spec, tags, versions, { implicitTag }) {
				calls++;
				return implicitTag ? "1.0.0" : tags[spec];
			},
		},
	};
	for (const fetchSpec of ["*", "latest", "*", "latest"]) {
		const result = await select({ name: "fixture", fetchSpec }, options, services);
		assert.equal(result.realPkgVersion, fetchSpec === "*" ? "1.0.0" : "2.0.0");
	}
	assert.equal(calls, 2);
});

test("复制预算按字节排队, 超大任务独占后释放, 饱和的前台队列不接收预取", async () => {
	const { createQueue, run } =
		await import("../../packages/_official_np_core/registry/schedule.js");
	const queue = createQueue(4, 4, undefined, 10);
	const order = [];
	let finish;
	const slow = queue(
		"a",
		() =>
			new Promise(resolve => {
				finish = resolve;
			}),
		8
	);
	const next = [3, 100, 1].map(bytes => queue("b", () => order.push(bytes), bytes));
	await Promise.resolve();
	assert.deepEqual(order, []);
	finish();
	await Promise.all([slow, ...next]);
	assert.deepEqual(order, [3, 100, 1]);
	const options = { cache: {} };
	const jobs = Array.from({ length: 10 }, () => run(options, "archive", "x", () => 1));
	assert.equal(await run(options, "archive", "x", () => assert.fail("预取不应启动"), true), null);
	await Promise.all(jobs);
});

test("归档实际读取量触及高水位时暂停预取, 释放到低水位后恢复", async () => {
	const { transfer, run } = await import("../../packages/_official_np_core/registry/schedule.js");
	const options = { cache: {} };
	const large = transfer(options);
	const small = transfer(options);
	large.add(3 * 1024 * 1024);
	assert.equal(await run(options, "archive", "a", () => "启动", true), "启动");
	small.add(2 * 1024 * 1024);
	assert.equal(
		await run(options, "archive", "a", () => assert.fail("高水位不得预取"), true),
		null
	);
	small.release();
	assert.equal(
		await run(options, "metadata", "a", () => assert.fail("低水位以上不得恢复"), true),
		null
	);
	large.release();
	large.release();
	assert.equal(await run(options, "archive", "a", () => "恢复", true), "恢复");
	const offline = { cache: {}, offline: true };
	const local = transfer(offline);
	local.add(10 * 1024 * 1024);
	local.release();
	assert.deepEqual(Reflect.ownKeys(offline.cache), []);
});

test("慢写入期间实际流量触发背压, 中断后释放预算", async () => {
	const { transfer, run } = await import("../../packages/_official_np_core/registry/schedule.js");
	const options = { cache: {} };
	const account = transfer(options);
	const source = Readable.from([Buffer.alloc(4 * 1024 * 1024)]);
	let writing;
	const started = new Promise(resolve => {
		writing = resolve;
	});
	const meter = new Transform({
		transform(chunk, encoding, callback) {
			account.add(chunk.length);
			callback(null, chunk);
		},
	});
	const sink = new Writable({
		write(chunk, encoding, callback) {
			writing(callback);
		},
	});
	const job = pipeline(source, meter, sink).finally(() => account.release());
	const finish = await started;
	assert.equal(
		await run(options, "archive", "a", () => assert.fail("慢写入时不得预取"), true),
		null
	);
	finish(new Error("模拟写入中断"));
	await assert.rejects(job, /模拟写入中断/);
	assert.equal(await run(options, "archive", "a", () => "恢复", true), "恢复");
});

test("争抢写锁时前一个持有者刚好释放, 当前进程能重新取得独占权", async t => {
	const { default: raw } = await import("../../packages/_official_np_core/store/raw.js");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "np-claim-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const lock = path.join(dir, "writer.lock");
	const release = await raw.claim(lock);
	const read = fs.readdirSync;
	t.mock.method(
		fs,
		"readdirSync",
		(file, ...args) => {
			if (file === lock) release();
			return read(file, ...args);
		},
		{ times: 1 }
	);
	const next = await raw.claim(lock);
	assert.equal(typeof next, "function");
	next();
	assert.ok(!fs.existsSync(lock));
});

test("并发安装按项目隔离, 同一库跨批复用连接, 最后一个使用者退出才关闭", async t => {
	const { default: state } = await import("../../packages/_official_np_core/store/state.js");
	const { default: sql } = await import("../../packages/_official_np_core/store/sqlite.js");
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "np-pool-")));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const adapter = state.create(dir => ({ store: path.dirname(dir), key: path.basename(dir) }));
	const a = path.join(root, "a", "sample");
	const b = path.join(root, "b", "sample");
	const opened = t.mock.method(sql, "open");
	await sql.withPool(async () => {
		await adapter.update(a, { done: true, stage: "deps" });
		const close = t.mock.method(opened.mock.calls[0].result, "close");
		await sql.withPool(async () => {
			await adapter.update(a, { stage: "postinstall" });
			await adapter.update(b, { stage: "install" });
			assert.equal((await adapter.get(b)).stage, "install");
		});
		assert.equal(close.mock.callCount(), 0);
		assert.deepEqual(await adapter.get(a), { done: true, stage: "postinstall" });
		assert.equal(opened.mock.callCount(), 2);
	});
	for (const { result } of opened.mock.calls) {
		assert.throws(() => result.exec("SELECT 1"));
	}
	await assert.rejects(
		sql.withPool(async () => {
			await adapter.get(a);
			throw new Error("cancelled");
		}),
		/cancelled/
	);
	assert.equal(opened.mock.callCount(), 3);
	assert.throws(() => opened.mock.calls[2].result.exec("SELECT 1"));
});

test("慢提交只合并同一项目的物化写入, 提交失败时整批回滚", { timeout: 5000 }, async t => {
	const { default: state } = await import("../../packages/_official_np_core/store/state.js");
	const { default: sql } = await import("../../packages/_official_np_core/store/sqlite.js");
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "np-pressure-")));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const adapter = state.create(dir => ({ store: path.dirname(dir), key: path.basename(dir) }));
	const a = path.join(root, "a", "one");
	const other = path.join(root, "b", "other");
	const two = path.join(root, "a", "two");
	const open = sql.open;
	const pause = new Int32Array(new SharedArrayBuffer(4));
	let commits = 0;
	let reject = false;
	t.mock.method(sql, "open", (...args) => {
		const db = open(...args);
		const exec = db.exec;
		db.exec = query => {
			if (query === "COMMIT" && args[0] === path.dirname(a)) {
				if (reject) throw new Error("模拟提交失败");
				commits++;
				Atomics.wait(pause, 0, 0, 3);
			}
			return exec(query);
		};
		return db;
	});
	await sql.withPool(async () => {
		for (let i = 0; i < 3; i++) await adapter.reset(a);
		const timers = [];
		const later = globalThis.setTimeout;
		t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
			if (ms === 2) return timers.push(fn);
			return later(fn, ms, ...args);
		});
		// 用确定的事件循环边界把两个请求分开, 不依赖测试机计时精度.
		t.mock.method(fs.promises, "realpath", async name => name);
		const tick = () => new Promise(resolve => setImmediate(resolve));
		const first = adapter.update(a, { done: true });
		await tick();
		assert.equal(timers.length, 1);
		await adapter.reset(other);
		assert.equal((await adapter.get(a)).done, false);
		const second = adapter.update(two, { done: true });
		await tick();
		assert.equal(timers.length, 1);
		timers.shift()();
		await Promise.all([first, second]);
		assert.equal(commits, 4);
		await adapter.update(a, { stage: "install" });
		assert.equal(timers.length, 0);
		reject = true;
		const failed = [a, two].map(dir =>
			assert.rejects(adapter.reset(dir), { code: "NP_STATE" })
		);
		await tick();
		timers.shift()();
		await Promise.all(failed);
		assert.deepEqual(await adapter.get(a), { done: true, stage: "install" });
		assert.equal((await adapter.get(two)).done, true);
	});
});

test("已有非安装器数据库时, 明确失败且不覆盖原文件", async t => {
	const { default: origin } = await import("../../packages/_official_np_core/store/origin.js");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "np-origin-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const file = path.join(dir, "state.db");
	fs.writeFileSync(file, "other");
	const pkg = {
		name: "demo",
		version: "1.0.0",
		dist: { tarball: "https://example.org/demo.tgz?temporary" },
	};
	const record = origin.record(pkg, "registry", "archive");
	assert.equal(record.resolved, "https://example.org/demo.tgz");
	const { default: state } = await import("../../packages/_official_np_core/store/state.js");
	const adapter = state.create(() => ({ store: dir, key: "sample" }));
	await assert.rejects(adapter.update(dir, { origin: record }), { code: "NP_STATE" });
	assert.equal(fs.readFileSync(file, "utf8"), "other");
});

test("私有源、凭据、签名 URL 和小型响应都不启动写者", async t => {
	const { default: index } =
		await import("../../packages/_official_np_core/registry/manifest_index.js");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "np-no-index-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const options = { cache: {}, cacheDir: root };
	const file = path.join(root, "fixture.json");
	const mirror = { sourceOf: url => url.startsWith("https://public.example/") };
	const url = "https://public.example/pkg";
	for (const [address, auth, size] of [
		["https://private.example/pkg", false, 140000],
		[url, true, 140000],
		[url + "?temporary", false, 140000],
		[url, false, 1],
	]) {
		const payload = { data: "x".repeat(size) };
		await index.write(file, payload, options, address, { authenticated: () => auth }, mirror);
		assert.deepEqual(JSON.parse(fs.readFileSync(file)), payload);
		assert.equal(await index.flush(options), undefined);
	}
	assert.deepEqual(fs.readdirSync(root), ["fixture.json"]);
});

test("共用目录不作为包安装, 每个源码模块都进入构建白名单", () => {
	const dir = path.join(import.meta.dirname, "../../packages/_official_np_core");
	const entries = fs.readdirSync(dir, { recursive: true });
	assert.ok(!entries.includes("package.json") && !entries.includes("package-lock.json"));
	const sources = entries
		.filter(file => file.endsWith(".js"))
		.map(file => file.split(path.sep).join("/"));
	assert.deepEqual(sources.sort(), [...coreBuild.files].sort());
});

test("跨源队列不被单一慢源占满, 取消只丢弃排队项, 失败释放许可", async () => {
	const { createQueue, run } =
		await import("../../packages/_official_np_core/registry/schedule.js");
	const offline = { cache: {}, offline: true };
	await run(offline, "archive", "a", async () => {});
	assert.deepEqual(Reflect.ownKeys(offline.cache), []);
	const controller = new AbortController();
	const schedule = createQueue(2, 1, controller.signal);
	const calls = [];
	let done;
	const slow = schedule(
		"a",
		() =>
			new Promise(resolve => {
				done = resolve;
				calls.push("a");
			})
	);
	const blocked = schedule("a", () => calls.push("blocked"));
	await assert.rejects(
		schedule("b", () => {
			calls.push("b");
			throw new Error("断流");
		}),
		/断流/
	);
	await schedule("b", () => calls.push("retry"));
	controller.abort();
	await assert.rejects(blocked, { code: "ABORT_ERR" });
	await assert.rejects(
		schedule("b", () => calls.push("late")),
		{ code: "ABORT_ERR" }
	);
	done();
	await slow;
	assert.deepEqual(calls, ["a", "b", "retry"]);
});

test("多个范围同时缺版本只重验一次, 不能跨来源合并", async () => {
	const { default: select } =
		await import("../../packages/_official_np_core/registry/metadata.js");
	const { EventEmitter, once } = await import("node:events");
	const events = new EventEmitter();
	events.await = async key => (await once(events, key))[0];
	const options = { cache: {}, events, preferOffline: true };
	const calls = [];
	const run = (origin, spec) =>
		select({ name: "demo", fetchSpec: spec }, options, {
			identity: () => origin,
			debug() {},
			mirrorFor: () => null,
			utils: { findMaxSatisfyingVersion: (spec, tags) => tags[spec] },
			async getFullPackageMeta(name, opts, flags) {
				calls.push([origin, !!flags?.revalidate]);
				await new Promise(resolve => setImmediate(resolve));
				return flags?.revalidate
					? {
							"dist-tags": { next: "2.0.0", latest: "1.0.0" },
							versions: { "1.0.0": {}, "2.0.0": {} },
						}
					: { "dist-tags": {}, versions: {} };
			},
		});
	const rows = await Promise.all([run("a", "latest"), run("a", "next"), run("b", "next")]);
	assert.deepEqual(
		rows.map(row => row.realPkgVersion),
		["1.0.0", "2.0.0", "2.0.0"]
	);
	assert.equal(calls.length, 4);
});
