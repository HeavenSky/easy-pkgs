// 仅比较受控归档在临时目录的解压与复制, 不接入真实安装路径或用户缓存.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import getDigest from "../../packages/_official_np_core/registry/digest.js";

const require = createRequire(import.meta.url);
const { packTarball } = require("../../packages/easy-np/test/support/helper");
const unpackers = {
	np: require("../../packages/easy-np/lib/utils").unpack,
	npd: require("../../packages/easy-npd/lib/utils").unpack,
};
const pkg = { name: "sample", version: "1.0.0" };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "np-store-"));
// Linux CI 可将工作目录设在另一块临时卷上; 只使用本次创建的子目录.
const crossVolume = fs.statSync(tmp).dev !== fs.statSync(process.cwd()).dev;
const projects = crossVolume ? fs.mkdtempSync(path.join(process.cwd(), "np-copy-")) : tmp;
const sha256 = data => createHash("sha256").update(data).digest("hex");

function key(origin, tar) {
	const { algorithm, digest, encoding } = getDigest(tar);
	assert.notEqual(algorithm, "sha1");
	assert.equal(createHash(algorithm).update(tar.content).digest(encoding), digest);
	return sha256(JSON.stringify([1, origin, algorithm, digest]));
}

function inventory(dir) {
	const hash = createHash("sha256");
	let bytes = 0;
	let allocatedBytes = 0;
	for (const name of fs.readdirSync(dir).sort()) {
		const file = path.join(dir, name);
		const stat = fs.lstatSync(file);
		assert.ok(stat.isFile());
		hash.update(JSON.stringify([name, stat.mode, stat.size])).update(fs.readFileSync(file));
		bytes += stat.size;
		allocatedBytes += stat.blocks * 512;
	}
	return { id: hash.digest("hex"), bytes, allocatedBytes };
}

async function experiment(shape, files) {
	const tar = await packTarball(tmp, pkg, files);
	const id = key("public", tar);
	assert.notEqual(id, key("private", tar));
	assert.throws(() => key("public", { ...tar, content: tar.content.subarray(1) }));
	assert.throws(() => key("public", { ...tar, integrity: "" }));
	const raw = path.join(tmp, id);
	fs.mkdirSync(raw);
	await unpackers.np(Readable.from(tar.content), raw, pkg);
	const expected = inventory(raw);
	const methods = ["np", "npd", "copy", "clone"];
	const rows = [];
	let cloneError;
	for (let round = 0; round <= 7; round++) {
		for (const method of round % 2 ? methods : [...methods].reverse()) {
			if (method === "clone" && cloneError) continue;
			const dest = fs.mkdtempSync(path.join(projects, "project-"));
			const start = performance.now();
			try {
				if (unpackers[method]) {
					await unpackers[method](Readable.from(tar.content), dest, pkg);
				} else {
					const mode = method === "clone" ? fs.constants.COPYFILE_FICLONE_FORCE : 0;
					for (const name of fs.readdirSync(raw)) {
						fs.copyFileSync(path.join(raw, name), path.join(dest, name), mode);
					}
				}
			} catch (error) {
				if (
					method !== "clone" ||
					!["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV"].includes(error.code)
				)
					throw error;
				cloneError = error.code;
				continue;
			}
			const ms = performance.now() - start;
			const result = inventory(dest);
			assert.equal(result.id, expected.id);
			const manifest = path.join(dest, "package.json");
			fs.chmodSync(manifest, 0o600);
			fs.writeFileSync(manifest, "{}");
			assert.deepEqual(inventory(raw), expected);
			if (round) rows.push({ round, method, ms, allocatedBytes: result.allocatedBytes });
			fs.rmSync(dest, { recursive: true });
		}
	}
	const medianMs = {};
	for (const method of methods) {
		const times = rows.filter(row => row.method === method).map(row => row.ms);
		if (times.length === 7) medianMs[method] = times.sort((a, b) => a - b)[3];
	}
	return { shape, id, tgzBytes: tar.content.length, expected, cloneError, medianMs, rows };
}

try {
	const small = Object.fromEntries(
		Array.from({ length: 128 }, (_, i) => [i + ".js", "x".repeat(256)])
	);
	const many = await experiment("128x256B", small);
	const large = await experiment("4MiB", { "payload.bin": Buffer.alloc(4 * 1024 * 1024, 65) });
	assert.notEqual(many.id, large.id);
	console.log(
		JSON.stringify(
			{ node: process.version, platform: os.platform(), crossVolume, many, large },
			null,
			2
		)
	);
} finally {
	fs.rmSync(tmp, { recursive: true, force: true });
	if (crossVolume) fs.rmSync(projects, { recursive: true, force: true });
}
