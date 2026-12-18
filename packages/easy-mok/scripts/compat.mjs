// 在没有全局 fetch 的 Node 16 上也能检查 TypeScript 路由、管理页和状态切换.
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { startMock } = require("easy-mok");

function get(url) {
	return new Promise((resolve, reject) => {
		const req = http.get(url, { timeout: 5000 }, res => {
			let body = "";
			res.setEncoding("utf8");
			res.on("data", chunk => (body += chunk));
			res.on("error", reject);
			res.on("end", () => resolve({ status: res.statusCode, body }));
		});
		req.on("timeout", () => req.destroy(new Error("请求超时: " + url)));
		req.on("error", reject);
	});
}

const dir = mkdtempSync(join(tmpdir(), "easy-mok-"));
try {
	const folder = join(dir, "mocks");
	mkdirSync(folder);
	writeFileSync(
		join(folder, "ping.ts"),
		'const ok: boolean = true; export default { "GET /api/ping": { ok } };'
	);
	const server = await startMock({ folder, port: 0, stateFile: join(dir, "state.json") });
	try {
		const url = server.url + "/api/ping";
		const ping = await get(url);
		assert.equal(ping.status, 200);
		assert.equal(JSON.parse(ping.body).ok, true);
		assert.equal((await get(server.url + "/__mock/")).status, 200);
		server.mock.mock.store.update(state => {
			state.enabled = false;
		});
		assert.equal((await get(url)).status, 404);
	} finally {
		await server.close();
	}
} finally {
	rmSync(dir, { recursive: true, force: true });
}
