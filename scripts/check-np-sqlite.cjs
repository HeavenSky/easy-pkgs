// 从已构建的安装器目录运行, 在 CI 的实际 Node 版本上验证 SQLite 文件、只读连接和崩溃恢复.
"use strict";

const assert = require("assert").strict;
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");
const { createRequire } = require("module");

const load = createRequire(path.resolve("package.json"));
const install = load("./lib/install_state");
const index = load("./lib/_core/registry/manifest_index");
const sqlite = load("./lib/_core/store/sqlite");
const { portable } = sqlite;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "np-sql-")));

async function check() {
	const store = path.join(tmp, "node_modules", install.STORE_DIR || install.PACKAGES_DIR);
	const dir = path.join(store, install.STORE_DIR ? "a@1/node_modules/a" : "_a@1@a");
	fs.mkdirSync(dir, { recursive: true });
	await install.update(dir, { done: true, stage: "install" });
	const file = path.join(store, "state.db");
	// 模拟首次建库发布后, 另一进程在两次检查之间撤下它的临时名.
	const temp = file + ".publishing";
	const identity = fs.lstatSync(file);
	fs.linkSync(file, temp);
	const stat = fs.lstatSync;
	let observed = false;
	fs.lstatSync = (name, ...args) => {
		const result = stat(name, ...args);
		// Windows 下 realpath 与临时目录可能使用不同的盘符大小写.
		if (
			!observed &&
			result?.nlink === 2 &&
			result.dev === identity.dev &&
			result.ino === identity.ino
		) {
			observed = true;
			fs.unlinkSync(temp);
		}
		return result;
	};
	try {
		assert.equal(stat(temp).nlink, 2);
		await install.update(dir, { stage: "install" });
		assert.ok(observed);
	} finally {
		fs.lstatSync = stat;
	}
	fs.linkSync(file, temp);
	await assert.rejects(install.update(dir, { stage: "postinstall" }), { code: "NP_STATE" });
	fs.unlinkSync(temp);
	assert.equal((await install.get(dir)).stage, "install");
	const child = spawnSync(
		process.execPath,
		[
			"-e",
			`const db = new (require(process.argv[1]))(process.argv[2]);
		db.exec("BEGIN IMMEDIATE; UPDATE instances SET stage='finish';");
		require("fs").writeSync(1, "pending");
		process.kill(process.pid, "SIGKILL");`,
			load.resolve("libsql"),
			file,
		],
		{ timeout: 10000, encoding: "utf8" }
	);
	assert.ifError(child.error);
	assert.match(child.stdout, /pending/);
	await sqlite.withPool(async () => {
		assert.equal((await install.get(dir)).stage, "install");
		await install.update(dir, { stage: "postinstall" });
		const db = portable(file, false);
		try {
			assert.equal(db.prepare("SELECT stage FROM instances").get().stage, "postinstall");
			assert.equal(db.prepare("PRAGMA disk.integrity_check").get().integrity_check, "ok");
			db.exec("UPDATE instances SET stage=NULL");
		} finally {
			db.close();
		}
		assert.equal((await install.get(dir)).stage, undefined);
	});
	const reader = portable(file, true);
	try {
		assert.throws(() => reader.exec("DELETE FROM instances"), /readonly/i);
	} finally {
		reader.close();
	}
	fs.renameSync(file, file + ".closed");
	fs.unlinkSync(file + ".closed");

	const folder = path.join(tmp, "np-manifests", "sample");
	fs.mkdirSync(folder, { recursive: true });
	const json = path.join(folder, "a".repeat(32) + ".json");
	const pkg = { name: "sample", version: "1.0.0", description: "字".repeat(50000) };
	const manifests = { "dist-tags": { latest: pkg.version }, versions: { [pkg.version]: pkg } };
	const options = { cacheDir: tmp, cache: {}, offline: true };
	const args = [
		options,
		"https://registry.npmjs.org/sample",
		{ authenticated: () => false },
		{ sourceOf: () => "npm" },
	];
	await index.write(json, { manifests, expired: Date.now(), etag: '"beef"' }, ...args);
	const slot = "b".repeat(64);
	const archive = path.join(tmp, "sample.tgz");
	fs.writeFileSync(archive, "sample");
	index.touch(options, slot, archive, 123);
	assert.ok(await index.flush(options));
	// 使用独立连接核对持久化结果, 防止附加库驱动把新表建在内存库中.
	const persisted = portable(path.join(tmp, "np.db"), true);
	try {
		assert.equal(
			persisted.prepare("SELECT tree_bytes FROM disk.artifacts WHERE slot=?").get(slot)
				.tree_bytes,
			123
		);
		assert.equal(persisted.prepare("SELECT etag FROM disk.validators").get().etag, '"beef"');
		assert.equal(persisted.prepare("SELECT count(*) n FROM disk.probes").get().n, 0);
	} finally {
		persisted.close();
	}
	const open = sqlite.open;
	let readers = 0;
	sqlite.open = (...params) => {
		if (params[1] === "np.db") {
			assert.equal(params[4], false);
			readers++;
		}
		return open(...params);
	};
	try {
		await sqlite.withPool(async () => {
			const bytes = fs.readFileSync(json);
			const stale = Buffer.concat([bytes, Buffer.from(" ")]);
			assert.equal(index.read(json, stale, ...args), undefined);
			const cached = index.read(json, bytes, ...args);
			assert.equal(cached.manifests.versions[pkg.version].description, pkg.description);
			assert.equal(readers, 1);
		});
	} finally {
		sqlite.open = open;
	}
	assert.ok(fs.statSync(path.join(tmp, "np.db")).size);
	const driver = process.getBuiltinModule?.("node:sqlite") ? "node:sqlite" : "libsql";
	console.log(process.platform, process.version, driver, "state.db / np.db OK");
}

check()
	.finally(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }))
	.catch(err => {
		console.error(err);
		process.exitCode = 1;
	});
