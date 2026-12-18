// 只统计已有缓存. 校验归档与文件名的摘要是否一致, 不把它当作来源认证.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

async function verify(file) {
	const match = /-([0-9a-f]{40}|[0-9a-f]{64})\.tgz$/.exec(file);
	if (!match) return "unchecked";
	const hashes = ["sha512", "sha384", "sha256", "sha1"].map(algorithm => [
		algorithm,
		createHash(algorithm),
	]);
	for await (const chunk of fs.createReadStream(file, {
		flags: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
	})) {
		for (const [, hash] of hashes) hash.update(chunk);
	}
	for (const [algorithm, hash] of hashes) {
		const bytes = hash.digest();
		if (algorithm === "sha1" && bytes.toString("hex") === match[1]) return "verified";
		for (const encoding of algorithm === "sha1" ? ["hex", "base64"] : ["base64"]) {
			const digest = bytes.toString(encoding);
			const id = createHash("sha256")
				.update(JSON.stringify({ algorithm, encoding, digest }))
				.digest("hex");
			if (id === match[1]) return "verified";
		}
	}
	return "mismatch";
}

exports.scan = async (root, check) => {
	const rows = [];
	for (const layer of ["np-manifests", "np-tgz", "np-content", "np-store"]) {
		const row = {
			layer,
			files: 0,
			bytes: 0,
			verified: 0,
			mismatch: 0,
			unchecked: 0,
			skipped: 0,
		};
		const queue = [path.join(root, layer)];
		for (const dir of queue) {
			let entries;
			try {
				if (!(await fs.promises.lstat(dir)).isDirectory()) {
					row.skipped++;
					continue;
				}
				entries = await fs.promises.readdir(dir, { withFileTypes: true });
			} catch (err) {
				if (err.code !== "ENOENT") row.skipped++;
				continue;
			}
			for (const entry of entries) {
				const file = path.join(dir, entry.name);
				if (entry.isDirectory()) {
					queue.push(file);
					continue;
				}
				if (!entry.isFile()) {
					row.skipped++;
					continue;
				}
				try {
					const stat = await fs.promises.lstat(file);
					if (!stat.isFile()) {
						row.skipped++;
						continue;
					}
					row.files++;
					row.bytes += stat.size;
					const state = check && layer === "np-tgz" ? await verify(file) : "unchecked";
					row[state]++;
				} catch {
					row.skipped++;
				}
			}
		}
		rows.push(row);
	}
	return rows;
};
