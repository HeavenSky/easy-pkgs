// 在隔离项目中强杀安装进程, 核对已完成的依赖脚本阶段不会重跑.
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { Readable } from "node:stream";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { test } from "node:test";

const helper = createRequire(import.meta.url)("../../packages/easy-np/test/support/helper");
const run = promisify(execFile);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

for (const bin of ["np", "npd"]) {
	test(`${bin} 强杀后恢复不重跑已完成脚本`, { timeout: 40000 }, async t => {
		const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "np-interrupt-")));
		t.after(() => fs.rmSync(root, { recursive: true, force: true }));
		const home = path.join(root, "home");
		const cwd = path.join(root, "project");
		fs.mkdirSync(home);
		fs.mkdirSync(cwd);
		const log = path.join(root, "scripts.log");
		const pidFile = path.join(root, "pid");
		const registry = helper.createRegistry("interrupt", []);
		const pkg = {
			name: "interrupt-fixture",
			version: "1.0.0",
			scripts: { preinstall: "node hook.js preinstall", install: "node hook.js install" },
		};
		const tar = await helper.packTarball(root, pkg, {
			"hook.js": `
const fs = require('fs');
const stage = process.argv[2];
fs.appendFileSync(process.env.INTERRUPT_LOG, stage + '\\n');
if (stage === 'install' && !fs.existsSync(process.env.INTERRUPT_PID)) {
  fs.writeFileSync(process.env.INTERRUPT_PID+'.tmp', String(process.pid));
  fs.renameSync(process.env.INTERRUPT_PID+'.tmp', process.env.INTERRUPT_PID);
  setInterval(() => {}, 1000);
}
`,
		});
		registry.packages[pkg.name] = { [pkg.version]: { ...tar, manifest: pkg } };
		registry.server.listen(0, "127.0.0.1");
		await once(registry.server, "listening");
		t.after(() => registry.server.close());
		registry.prefix = `http://127.0.0.1:${registry.server.address().port}/`;
		fs.writeFileSync(
			path.join(cwd, "package.json"),
			JSON.stringify({
				name: "interrupt-app",
				version: "1.0.0",
				dependencies: { [pkg.name]: pkg.version },
				allowScripts: { [pkg.name]: true },
			})
		);
		const cli = path.resolve(import.meta.dirname, `../../packages/easy-${bin}/bin/x.js`);
		const env = {
			HOME: home,
			USERPROFILE: home,
			PATH: process.env.PATH,
			TMPDIR: root,
			npm_registry: registry.prefix,
			np_cache: path.join(root, "cache"),
			npm_config_cache: path.join(root, "npm-cache"),
			INTERRUPT_LOG: log,
			INTERRUPT_PID: pidFile,
		};
		const child = spawn(process.execPath, [cli, "install"], {
			cwd,
			env,
			stdio: "ignore",
			timeout: 25000,
		});
		const exited = once(child, "exit");
		let scriptPid;
		try {
			const deadline = Date.now() + 20000;
			while (!fs.existsSync(pidFile) && child.exitCode === null && Date.now() < deadline)
				await pause(50);
			assert.ok(fs.existsSync(pidFile), "安装脚本未开始");
			const pid = Number(fs.readFileSync(pidFile, "utf8"));
			assert.ok(Number.isSafeInteger(pid) && pid > 1);
			scriptPid = pid;
			assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), [
				"preinstall",
				"install",
			]);
			child.kill("SIGKILL");
			process.kill(scriptPid, "SIGKILL");
			scriptPid = undefined;
			assert.equal((await exited)[1], "SIGKILL");
			await run(process.execPath, [cli, "install"], { cwd, env, timeout: 20000 });
			assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), [
				"preinstall",
				"install",
				"install",
			]);
		} finally {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
			if (scriptPid) {
				try {
					process.kill(scriptPid, "SIGKILL");
				} catch {}
			}
		}
	});
}

test("真实解压遇到延迟写入时按解包字节暂停预取并在完成后释放", async t => {
	const { transfer, run } = await import("../../packages/_official_np_core/registry/schedule.js");
	const require = createRequire(import.meta.url);
	const tar = require("../../packages/easy-np/node_modules/tar");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "np-slow-extract-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const input = path.join(root, "source");
	fs.mkdirSync(path.join(input, "package"), { recursive: true });
	const content = Buffer.alloc(5 * 1024 * 1024, 7);
	fs.writeFileSync(path.join(input, "package", "data"), content);
	const archive = path.join(root, "package.tgz");
	await tar.c({ gzip: true, cwd: input, file: archive }, ["package"]);
	const write = fs.write;
	let pending = 0;
	let writes = 0;
	t.mock.method(fs, "write", (...args) => {
		writes++;
		pending++;
		const callback = args.pop();
		return write(...args, (...result) =>
			setTimeout(() => {
				pending--;
				callback(...result);
			}, 2)
		);
	});
	for (const bin of ["np", "npd"]) {
		const utils = require(`../../packages/easy-${bin}/lib/utils`);
		const output = path.join(root, bin);
		fs.mkdirSync(output);
		const options = { cache: {} };
		const account = transfer(options);
		let actualBytes = 0;
		let probe;
		let observedPending = false;
		const onExtractBytes = bytes => {
			actualBytes += bytes;
			account.add(bytes);
			if (actualBytes >= 4 * 1024 * 1024 && !probe) {
				observedPending = pending > 0;
				probe = run(options, "archive", "a", () => assert.fail("解压积压时不得预取"), true);
			}
		};
		try {
			const stream = fs.createReadStream(archive);
			if (bin === "np") await utils.unpack(stream, output, { onExtractBytes });
			else await utils.unpack(stream, output, { name: "slow" }, { onExtractBytes });
			assert.equal(actualBytes, content.length);
			assert.equal(await probe, null);
			assert.ok(observedPending, "应在写入回调延迟期间达到高水位");
			assert.deepEqual(fs.readFileSync(path.join(output, "data")), content);
		} finally {
			account.release();
		}
		assert.equal(await run(options, "archive", "a", () => "恢复", true), "恢复");
		const broken = Readable.from([fs.readFileSync(archive).subarray(0, 10)]);
		const partial = path.join(root, bin + "-partial");
		fs.mkdirSync(partial);
		if (bin === "np") await assert.rejects(utils.unpack(broken, partial, { onExtractBytes }));
		else
			await assert.rejects(
				utils.unpack(broken, partial, { name: "slow" }, { onExtractBytes })
			);
	}
	assert.ok(writes > 0);
});
