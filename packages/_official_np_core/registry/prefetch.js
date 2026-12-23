// 只预取已选公共包的直接必需子依赖. 不发布安装状态, 不写锁或启动脚本.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Transform, pipeline } = require("node:stream");
const { promisify } = require("node:util");
const raw = require("../store/raw");
const digest = require("./digest");
const schedule = require("./schedule");
const sessionKey = Symbol("prefetch");
const MAX_TASKS = 2;
const MAX_ARCHIVE_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 5000;

exports.metadata = (options, key) => options.cache[sessionKey]?.metadata.get(key);
exports.archive = (options, pkg) => options.cache[sessionKey]?.archives.get(archiveKey(pkg));
function archiveKey(pkg) {
	return JSON.stringify([pkg.name, pkg.version, pkg.dist.tarball, raw.cacheKey(pkg.dist)]);
}

async function warmArchive(pkg, options, services) {
	const { get, mirrorFor } = services;
	const folder = path.join(options.cacheDir, "np-tgz", pkg.name);
	const target = path.join(folder, pkg.version + "-" + raw.cacheKey(pkg.dist) + ".tgz");
	if (fs.existsSync(target)) return;
	const url = mirrorFor(pkg.name, options)?.expand(pkg.dist.tarball)?.[0] || pkg.dist.tarball;
	if (get.authenticated(url, options)) return;
	const expected = digest(pkg.dist);
	const hash = crypto.createHash(expected.algorithm);
	let bytes = 0;
	let transfer;
	const check = new Transform({
		transform(chunk, encoding, cb) {
			bytes += chunk.length;
			transfer.add(chunk.length);
			if (bytes > MAX_ARCHIVE_BYTES || options.signal?.aborted)
				return cb(new Error("Prefetch cancelled"));
			hash.update(chunk);
			cb(null, chunk);
		},
	});
	await fs.promises.mkdir(folder, { recursive: true });
	const temp = path.join(folder, ".prefetch-" + crypto.randomUUID());
	options.progresses?.ui?.resolve(pkg);
	const finish = options.progresses?.ui?.transfer(pkg, () => bytes);
	const response = await get(
		url,
		{ streaming: true, retry: 0, timeout: TIMEOUT_MS, followRedirect: false },
		options
	).catch(error => {
		finish?.(false);
		throw error;
	});
	if (response.status !== 200) {
		finish?.(false);
		// undici 会在销毁未读的重定向响应后异步发出 AbortError.
		response.res.on("error", () => {});
		response.res.destroy();
		return;
	}
	transfer = schedule.transfer(options);
	const timer = setTimeout(() => response.res.destroy(new Error("Prefetch timeout")), TIMEOUT_MS);
	try {
		await promisify(pipeline)(response.res, check, fs.createWriteStream(temp, { flags: "wx" }));
		if (hash.digest(expected.encoding) !== expected.digest || options.signal?.aborted) return;
		// link 只用于缓存内原子发布 tgz, 不能覆盖前台刚写入的文件.
		await fs.promises.link(temp, target);
		finish?.(true);
		options.totalTarballSize += bytes;
	} finally {
		finish?.(false);
		transfer.release();
		clearTimeout(timer);
		await fs.promises.rm(temp, { force: true });
	}
}

async function prepare(name, request, locked, key, options, services, state) {
	let pkg = locked;
	if (!pkg) {
		const meta = await state.metadata.get(key);
		if (!meta) return;
		const spec = request.fetchSpec === "*" ? "latest" : request.fetchSpec;
		const version = services.utils.findMaxSatisfyingVersion(
			spec,
			meta["dist-tags"],
			Object.keys(meta.versions),
			{ versions: meta.versions, implicitTag: request.fetchSpec === "*" || !request.rawSpec }
		);
		pkg = meta.versions[version];
	}
	if (
		!pkg ||
		pkg.name !== name ||
		pkg.os ||
		pkg.cpu ||
		pkg.libc ||
		state.closed ||
		options.signal?.aborted
	)
		return;
	if (!raw.eligible(pkg, options, services.registryFor(name, options), services.sources)) return;
	if (services.get.authenticated(pkg.dist.tarball, options)) return;
	const id = archiveKey(pkg);
	if (state.archives.has(id)) return;
	const job = schedule
		.run(
			options,
			"archive",
			services.registryFor(name, options),
			() => warmArchive(pkg, options, services),
			true
		)
		.catch(() => {});
	state.archives.set(id, job);
	try {
		await job;
	} finally {
		state.archives.delete(id);
	}
}

exports.children = (parent, options, services) => {
	if (
		!options.prefetchChildren ||
		!options.cacheDir ||
		options.offline ||
		options.refreshCache ||
		options.signal?.aborted ||
		options.preferOffline ||
		options.autoFixVersion ||
		options.flatten ||
		services.utils.isSudo() ||
		!parent.dependencies ||
		!raw.eligible(
			parent,
			options,
			services.registryFor(parent.name, options),
			services.sources
		) ||
		services.get.authenticated(parent.dist.tarball, options)
	)
		return;
	const state =
		options.cache[sessionKey] ||
		(options.cache[sessionKey] = {
			active: new Set(),
			seen: new Set(),
			metadata: new Map(),
			archives: new Map(),
		});
	for (const [name, spec] of Object.entries(parent.dependencies)) {
		if (state.closed || state.active.size >= MAX_TASKS || state.seen.size >= 64) break;
		if (
			parent.optionalDependencies?.[name] ||
			typeof spec !== "string" ||
			!/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name)
		)
			continue;
		try {
			const request = require("../spec/npa")(name + "@" + spec);
			if (!request.registry || request.type === "alias") continue;
			const registry = services.registryFor(name, options);
			if (
				!Object.values(services.sources).some(s =>
					s.prefixes.includes(registry.replace(/\/+$/, "") + "/")
				)
			)
				continue;
			if (
				services.get.authenticated(services.utils.formatPackageUrl(registry, name), options)
			)
				continue;
			const key = "npm:resolve:package:" + services.identity(name, options) + ":" + name;
			if (options.cache[key] || state.seen.has(key)) continue;
			const locked = options.packageLock
				? options.packageLock(parent._npdPackageLockPath, name, request).manifest
				: options.cache.dependenciesTree[request.raw];
			if (
				!locked &&
				(options.importedLockfile ||
					options.frozenLockfile ||
					fs.existsSync(path.join(options.cacheDir, "np-manifests", name)))
			)
				continue;
			state.seen.add(key);
			if (!locked) {
				const task = schedule
					.run(
						options,
						"metadata",
						services.identity(name, options),
						() =>
							services.getFullPackageMeta(name, {
								...options,
								timeout: TIMEOUT_MS,
								prefetch: true,
							}),
						true
					)
					.then(meta => (meta?.versions && meta["dist-tags"] ? meta : null))
					.catch(() => null);
				state.metadata.set(key, task);
			}
			const job = prepare(name, request, locked, key, options, services, state)
				.catch(() => {})
				.finally(() => state.active.delete(job));
			state.active.add(job);
		} catch {
			// 未选中的声明或预热失败不能抢先决定安装结果.
		}
	}
};

exports.finish = async options => {
	const state = options.cache[sessionKey];
	if (!state) return;
	state.closed = true;
	await Promise.all(state.active);
	delete options.cache[sessionKey];
};
