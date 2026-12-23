const debug = require("node:util").debuglog("np:download:npm");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { Transform } = require("node:stream");
const { lock } = require("proper-lockfile");
const get = require("../get");

const { MIRROR_ATTEMPTS } = get;
const utils = require("../utils");
const getExpectedDigest = require("../_core/registry/digest");
const schedule = require("../_core/registry/schedule");
const raw = require("../_core/store/raw");
const binary = require("../_core/store/binary");
const origin = require("../_core/store/origin");
const prefetch = require("../_core/registry/prefetch");
const installState = require("../install_state");
const config = require("../np_config");
const foreignConfig = require("../foreign_config");

module.exports = async (pkg, options) => {
	const ui = options.progresses?.ui;
	const end = ui?.begin("Resolving", pkg.subSpec || pkg);
	let realPkg;
	try {
		realPkg = await resolve(pkg.subSpec || pkg, options);
	} finally {
		end?.();
	}
	ui?.resolve(realPkg);
	const ready = ui?.begin("Preparing", realPkg);
	// download tarball and unzip
	const suffix = pkg.instanceSuffix?.(realPkg);
	try {
		const info = await download(realPkg, options, suffix);
		ui?.resolve(realPkg, true);
		info.package = realPkg;
		return info;
	} finally {
		ready?.();
	}
};

module.exports.resolve = resolve;

async function resolve(pkg, options) {
	const dependenciesTree = options.cache.dependenciesTree;
	// check cache first
	if (dependenciesTree[pkg.raw]) {
		debug("resolve hit dependencies cache: %s", pkg.raw);
		if (options.lockPackages) options.lockPackages[pkg.raw] = dependenciesTree[pkg.raw];
		return dependenciesTree[pkg.raw];
	}
	if (options.frozenLockfile || options.importedLockfile) {
		throw utils.notLockedError(pkg.raw, options.importedLockfile);
	}

	return select(pkg, options);
}

const source = require("../_core/registry/identity").createSource({
	config,
	foreignConfig,
	utils,
	trimSlash: false,
});
const { registryFor, identity: registryIdentity, mirrorFor: _getMirror } = source;
const { select, validate, getFullPackageMeta, getTarballStream, closeStream, mergePackageMeta } =
	require("../_core/registry/client")({
		source,
		get,
		utils,
		mirrors: require("../mirror"),
		debug,
		label: "[np:download:npm]",
	});

module.exports.matchesRegistry = async (dir, pkg, options) => {
	const record = await installState.origin(dir);
	if (record?.registry !== registryIdentity(pkg.name, options)) return false;
	const entry = installState.entryDirectory(await fs.realpath(dir));
	return !/\.override\.[0-9a-f]{16}$|\+override\.[0-9a-f]{16}$/.test(entry || "");
};

function archiveIdentity(registry, pkg) {
	const input = [registry, utils.stripUrlAuth(pkg.dist.tarball), getExpectedDigest(pkg.dist)];
	return crypto.createHash("sha256").update(JSON.stringify(input)).digest("hex");
}
module.exports.archive = (pkg, options) =>
	archiveIdentity(registryIdentity(pkg.name, options), pkg);

async function download(pkg, options, suffix) {
	await validate(pkg);
	const registry = registryIdentity(pkg.name, options);
	const archive = archiveIdentity(registry, pkg);
	const archiveSuffix = [`registry.${archive.slice(0, 32)}`, suffix].filter(Boolean).join(".");
	const storeVersion = utils.storeVersion(pkg.version, archiveSuffix);
	const ungzipDir =
		options.ungzipDir ||
		utils.getPackageStorePath(options.storeDir, pkg, options, archiveSuffix);
	const key = `download:${ungzipDir}`;
	if (options.cache[key]) {
		await options.cache[key];
		await mergePackageMeta(pkg, ungzipDir, options);
		return { exists: true, dir: ungzipDir, storeVersion };
	}
	const pending = schedule.run(options, "archive", registry, () =>
		downloadToStore(pkg, options, ungzipDir, archive, registry)
	);
	options.cache[key] = pending;
	try {
		return { ...(await pending), storeVersion };
	} catch (err) {
		delete options.cache[key];
		throw err;
	}
}

async function reuseArchive(pkg, options, ungzipDir, archive) {
	if (!(await utils.exists(path.join(ungzipDir, "package.json")))) return;
	const installed = await installState.get(ungzipDir);
	if (installed?.done && installed.archive === archive) {
		const stage = options.rebuild
			? await utils.getResumeStage(ungzipDir, options)
			: installed.stage;
		await mergePackageMeta(pkg, ungzipDir, options);
		return { exists: true, dir: ungzipDir, stage };
	}
}

async function downloadToStore(pkg, options, ungzipDir, archive, registry) {
	const stagingRoot = path.join(utils.packageStoreDir(options), utils.STORE_DIR, ".tmp");
	await utils.mkdirp(stagingRoot);
	const unlock = await lock(ungzipDir, {
		realpath: false,
		lockfilePath: path.join(stagingRoot, archive + ".lock"),
		stale: 30000,
		retries: { retries: 120, factor: 1.1, minTimeout: 50, maxTimeout: 1000 },
	});
	try {
		const existing = await reuseArchive(pkg, options, ungzipDir, archive);
		return (
			existing ||
			(await extractArchive(pkg, options, ungzipDir, archive, registry, stagingRoot))
		);
	} finally {
		await unlock();
	}
}

async function extractArchive(pkg, options, ungzipDir, archive, registry, stagingRoot) {
	prefetch.children(pkg, options, {
		registryFor,
		identity: registryIdentity,
		mirrorFor: _getMirror,
		get,
		getFullPackageMeta,
		utils,
		sources: require("../mirror").DEFAULT_SOURCES,
	});
	const pkgMirror = !pkg.dist.runtimeTarball && _getMirror(pkg.name, options);
	const mirrorUrls = pkgMirror && pkgMirror.expand(pkg.dist.tarball);
	const urls = mirrorUrls || utils.parseTarballUrls(pkg.dist.tarball);
	const maxCount = mirrorUrls ? MIRROR_ATTEMPTS : 3;
	for (let count = 1; ; count++) {
		const url = urls[(count - 1) % urls.length];
		const stage = await fs.mkdtemp(path.join(stagingRoot, "archive-"));
		const unpacked = path.join(stage, "package");
		let stream;
		try {
			const extract = async () => {
				await fs.mkdir(unpacked);
				stream = await getTarballStream(url, pkg, options, !!mirrorUrls);
				const size = await checkShasumAndUngzip(unpacked, stream, pkg, options);
				if (!stream.tarballFile) options.totalTarballSize += size;
			};
			if (utils.isSudo() || get.authenticated(pkg.dist.tarball, options)) await extract();
			else
				await raw.prepare(
					pkg,
					options,
					registryFor(pkg.name, options),
					require("../mirror").DEFAULT_SOURCES,
					unpacked,
					extract
				);
		} catch (err) {
			await utils.rimraf(stage);
			if (err.code === "ABORT_ERR") throw err;
			if (stream?.tarballFile) {
				await closeStream(stream);
				await fs.rm(stream.tarballFile, { force: true });
			}
			if (err.code === "EOFFLINE" || count === maxCount) throw err;
			options.console.warn(
				`[${pkg.name}@${pkg.version}] download %s %s: %s, fail count: %s`,
				utils.redactUrl(url),
				err.name,
				utils.redactUrl(err.message),
				count
			);
			if (count % urls.length === 0) await utils.sleep(count * 500);
			continue;
		}

		let preserveBackup = false;
		try {
			await mergePackageMeta(pkg, unpacked, options);
			const snapshot = await binary.prepare(pkg, unpacked, options, true);
			await utils.mkdirp(path.dirname(ungzipDir));
			await installState.reset(ungzipDir);
			const backup = path.join(stage, "previous");
			const hadPrevious = await fs.rename(ungzipDir, backup).then(
				() => true,
				err => {
					if (err.code !== "ENOENT") throw err;
					return false;
				}
			);
			try {
				await fs.rename(unpacked, ungzipDir);
			} catch (err) {
				if (hadPrevious) {
					preserveBackup = true;
					await fs.rename(backup, ungzipDir);
					preserveBackup = false;
				}
				throw err;
			}
			if (snapshot) await saveBinarySnapshot(ungzipDir, archive, snapshot, options);
			else options.mirror?.binaryPackages.delete(ungzipDir);
			await utils.setInstallDone(ungzipDir, utils.FIRST_INSTALL_STAGE, {
				archive,
				origin: origin.record(pkg, registry, archive),
			});
		} finally {
			if (!preserveBackup) await utils.rimraf(stage);
		}
		options.registryPackages++;
		return { exists: false, dir: ungzipDir };
	}
}

async function checkShasumAndUngzip(dir, stream, pkg, options) {
	const transfer = schedule.transfer(options);
	const expected = getExpectedDigest(pkg.dist);
	const hash = crypto.createHash(expected.algorithm);
	let size = 0;
	const ui = options.progresses?.ui;
	const finish = !stream.tarballFile && ui?.transfer(pkg, () => size);
	const extracted = ui?.begin("Extracting", pkg);
	const input = new Transform({
		transform(chunk, encoding, callback) {
			hash.update(chunk);
			size += chunk.length;
			transfer.add(chunk.length);
			callback(null, chunk);
		},
	});
	stream.on("error", error => input.destroy(error));
	stream.on("close", () => {
		if (!stream.readableEnded && !input.destroyed)
			input.destroy(new Error("Incomplete tarball stream"));
	});
	try {
		const extracting = utils.unpack(
			input,
			dir,
			options.offline ? {} : { onExtractBytes: transfer.add }
		);
		stream.pipe(input);
		await extracting;
		const digest = hash.digest(expected.encoding);
		if (!expected.digest || digest !== expected.digest) {
			const url = utils.redactUrl(stream.tarballUrl || pkg.dist.tarball);
			const err = new Error(
				`real ${expected.algorithm}:${digest} not equal to remote:${expected.digest}, download url ${url}, download size ${size} (${pkg.name}@${pkg.version})`
			);
			err.name = "ShasumNotMatchError";
			throw err;
		}
		return size;
	} finally {
		if (finish) finish(stream.readableEnded);
		extracted?.();
		transfer.release();
		if (!stream.readableEnded) stream.destroy();
	}
}

const BINARY_SNAPSHOT_FILE = ".np-binary-snapshot.json";

async function saveBinarySnapshot(dir, archive, snapshot, options) {
	options.mirror.binaryPackages.set(dir, snapshot);
	const entry = installState.entryDirectory(dir);
	if (entry) {
		await fs.writeFile(
			path.join(entry, BINARY_SNAPSHOT_FILE),
			JSON.stringify({ archive, ...snapshot })
		);
	}
}

async function loadBinarySnapshot(dir) {
	const entry = installState.entryDirectory(dir);
	if (!entry) return null;
	const installed = await installState.get(dir);
	if (!installed?.archive) return null;
	const file = path.join(entry, BINARY_SNAPSHOT_FILE);
	if (!(await fs.lstat(file).catch(() => null))?.isFile()) return null;
	const data = await utils.readJSON(file);
	return data.archive === installed.archive && data.pkg && data.files ? data : null;
}

module.exports.useBinarySource = async (dir, source, options) => {
	if (!options.mirror) return;
	const snapshots = options.mirror.binaryPackages;
	const snapshot = snapshots.get(dir) || (await loadBinarySnapshot(dir));
	const mirror = options.binaryMirrors?.[snapshot?.pkg?.name];
	await binary.restore(dir, source, options, snapshot, mirror);
};
