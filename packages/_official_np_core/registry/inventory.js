// 只统计已有缓存. 校验归档与文件名的摘要是否一致, 不把它当作来源认证.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const raw = require("../store/raw");

// 归档路径只用于匹配, 文件只从通过 scan 的本地目录读取.
async function compareTree(archive, src, files) {
	const expected = new Map();
	let bytes = 0;
	let invalid = false;
	await require("tar").list({
		file: archive,
		strict: true,
		onentry(entry) {
			if (entry.type === "Directory") return;
			const name = entry.path.split("/").slice(1).join("/");
			bytes += entry.size;
			if (
				entry.type !== "File" ||
				bytes > files.size ||
				expected.size >= files.entries.length
			) {
				invalid = true;
				return;
			}
			const hash = createHash("sha256");
			entry.on("data", chunk => hash.update(chunk));
			entry.on("end", () => expected.set(name, hash.digest("hex")));
		},
	});
	if (invalid || bytes !== files.size) return false;
	for (const { file, directory } of files.entries) {
		if (directory) continue;
		const hash = createHash("sha256");
		const name = file.split(path.sep).join("/");
		for await (const chunk of fs.createReadStream(path.join(src, file), {
			flags: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
		}))
			hash.update(chunk);
		if (expected.get(name) !== hash.digest("hex")) return false;
		expected.delete(name);
	}
	return !expected.size;
}

async function inspectSlot(dir, archives, row) {
	const id = path.basename(dir);
	const src = path.join(dir, "tree");
	const slot = archives.get(id);
	let reason = "missingArchive";
	try {
		const hit =
			slot &&
			raw.inspect({ dir, src, id, archive: slot.file }, slot, code => {
				reason = code;
			});
		if (hit) {
			if (await compareTree(slot.file, src, hit.files)) {
				row.treesVerified++;
				return;
			}
			reason = "content";
		}
	} catch {
		reason = "unreadable";
	}
	row.mismatch++;
	row.reasons[reason] = (row.reasons[reason] || 0) + 1;
}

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
	const archives = new Map();
	for (const layer of ["np-manifests", "np-tgz", "np-content", "np-store"]) {
		const row = {
			layer,
			files: 0,
			bytes: 0,
			allocatedBytes: 0,
			verified: 0,
			mismatch: 0,
			unchecked: 0,
			skipped: 0,
		};
		const base = path.join(root, layer);
		const store = layer === "np-store";
		if (store)
			Object.assign(row, {
				treesVerified: 0,
				reasons: {},
				quarantinedBytes: 0,
				stagingBytes: 0,
				lastUseMs: null,
			});
		const queue = [base];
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
					if (
						check &&
						store &&
						dir === path.join(base, "v1") &&
						/^[a-f0-9]{64}$/.test(entry.name)
					)
						await inspectSlot(file, archives, row);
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
					if (typeof stat.blocks === "number") row.allocatedBytes += stat.blocks * 512;
					else row.allocatedBytes = null;
					if (store) {
						const [version, id, marker] = path.relative(base, file).split(path.sep);
						if (
							version === "v1" &&
							/^[a-f0-9]{64}$/.test(id) &&
							marker === "complete.json" &&
							path.dirname(dir) === path.join(base, version)
						)
							row.lastUseMs = Math.max(row.lastUseMs || 0, stat.mtimeMs);
						if (/^[a-f0-9]{64}\.invalid-/.test(id)) row.quarantinedBytes += stat.size;
						if (/^[a-f0-9]{64}\.tmp-/.test(id)) row.stagingBytes += stat.size;
					}
					const state = check && layer === "np-tgz" ? await verify(file) : "unchecked";
					if (state === "verified") {
						const match = /^(.+)-([a-f0-9]{64})\.tgz$/.exec(entry.name);
						const name = path.relative(base, dir).split(path.sep).join("/");
						if (match)
							archives.set(raw.slot(name, match[1], match[2]), {
								name,
								version: match[1],
								file,
							});
					}
					row[state]++;
				} catch {
					row.skipped++;
				}
			}
		}
		rows.push(row);
	}
	const index = {
		layer: "np.db",
		files: 0,
		bytes: 0,
		allocatedBytes: 0,
		verified: 0,
		mismatch: 0,
		unchecked: 0,
		skipped: 0,
	};
	for (const file of ["np.db", "np.db-shm", "np.db-wal"]) {
		try {
			const stat = await fs.promises.lstat(path.join(root, file));
			if (!stat.isFile()) {
				index.skipped++;
				continue;
			}
			index.files++;
			index.unchecked++;
			index.bytes += stat.size;
			if (typeof stat.blocks === "number") index.allocatedBytes += stat.blocks * 512;
			else index.allocatedBytes = null;
		} catch (err) {
			if (err.code !== "ENOENT") index.skipped++;
		}
	}
	if (index.files || index.skipped) {
		const stats = require("./manifest_index").statistics(root);
		if (stats) {
			index.indexedArchives = stats.archives;
			index.indexedTrees = stats.trees;
			index.lastProbeMs = stats.lastProbeMs;
			const trees = rows.find(row => row.layer === "np-store");
			if (stats.treeUsed) trees.lastUseMs = Math.max(stats.treeUsed, trees.lastUseMs || 0);
			rows.find(row => row.layer === "np-tgz").lastUseMs = stats.archiveUsed;
		}
		rows.push(index);
	}
	return rows;
};
