const path = require("node:path");
const { Transform } = require("node:stream");
const { randomUUID, createHash } = require("node:crypto");
const chalk = require("chalk");
const utils = require("../utils");

module.exports = async (pkg, options) => {
	const { name, raw, fetchSpec, displayName } = pkg;
	// np-lock.json 记录 tarball 的 integrity; 冻结时缺少条目直接报错
	const locked = utils.lockedEntry(options.cache.dependenciesTree, raw);
	const lockedIntegrity = locked && locked.dist && locked.dist.integrity;
	const installed =
		lockedIntegrity &&
		(await utils.getLockedInstall(
			locked,
			options,
			utils.sourceSuffix("url", lockedIntegrity),
			pkg.instanceSuffix
		));
	if (installed) {
		options.remoteNames[raw] = installed.package.name;
		if (options.lockPackages) options.lockPackages[raw] = locked;
		return installed;
	}
	if (!locked && (options.frozenLockfile || options.importedLockfile)) {
		throw utils.notLockedError(utils.redactUrl(raw), options.importedLockfile);
	}
	if (options.offline) {
		throw new Error(
			`Can't install ${utils.redactUrl(pkg.raw)} in offline mode: remote packages are always fetched from the network`
		);
	}
	options.remotePackages++;
	const remoteUrl = fetchSpec;
	options.console.warn(
		chalk.yellow(
			`[${displayName}] install ${name || "-"} from remote ${remoteUrl}, may be very slow, please be patient`
		)
	);
	const ungzipDir = path.join(options.storeDir, ".tmp", randomUUID());
	await utils.mkdirp(ungzipDir);
	let received = 0;
	const finish = options.progresses?.ui?.transfer({ name }, () => received);
	try {
		const response = await utils.getTarballStream(remoteUrl, options);
		if (finish) response.once("end", () => finish(true));
		const hash = createHash("sha512");
		const readstream = response.pipe(
			new Transform({
				transform(chunk, encoding, callback) {
					received += chunk.length;
					hash.update(chunk);
					callback(null, chunk);
				},
			})
		);
		response.on("error", err => readstream.destroy(err));
		response.on("close", () => {
			if (!response.readableEnded && !readstream.destroyed)
				readstream.destroy(new Error("Incomplete tarball response"));
		});
		await utils.unpack(readstream, ungzipDir);
		// 同一个 url 的内容被替换时报错, 不静默装上与锁定时不同的代码
		const integrity = `sha512-${hash.digest("base64")}`;
		if (lockedIntegrity && lockedIntegrity !== integrity) {
			throw new Error(
				`integrity mismatch for ${remoteUrl}: np-lock.json has ${lockedIntegrity} but got ${integrity}, ` +
					"remove the entry from np-lock.json to accept the new content"
			);
		}
		const res = await utils.copyInstall(
			ungzipDir,
			options,
			utils.sourceSuffix("url", integrity),
			pkg.instanceSuffix,
			{ _from: name ? `${name}@${remoteUrl}` : remoteUrl, _resolved: remoteUrl }
		);
		if (name && name !== res.package.name) {
			throw new Error(`Invalid Package, expected ${name} but found ${res.package.name}`);
		}
		// record package name
		options.remoteNames[raw] = res.package.name;
		if (options.lockPackages) {
			options.lockPackages[raw] = { ...res.package, dist: { tarball: remoteUrl, integrity } };
		}
		return res;
	} catch (err) {
		throw new Error(utils.redactUrl(`[${displayName}] ${err.message}`));
	} finally {
		finish?.(false);
		// clean up
		try {
			await utils.rimraf(ungzipDir);
		} catch (err) {
			options.console.warn(
				chalk.yellow(`rmdir remote ungzip dir: ${ungzipDir} error: ${err}, ignore it`)
			);
		}
	}
};
