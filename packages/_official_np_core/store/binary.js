// 只在安装实例的私有副本上改写二进制镜像, 换源时先还原本次归档的文件.
"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const chalk = require("chalk");
const semver = require("semver");

async function applyBinaryMirror(pkg, ungzipDir, binaryMirror, pkgMeta, options) {
	if (pkg.scripts && pkg.scripts.install && !binaryMirror.replaceHostFiles) {
		if (
			/prebuild --install/.test(pkg.scripts.install) ||
			/prebuild --download/.test(pkg.scripts.install) ||
			/node-pre-gyp install/.test(pkg.scripts.install) ||
			/prebuild-install || node-gyp rebuild/.test(pkg.scripts.install) ||
			pkg.name === "nodegit" ||
			pkg.name === "fsevents"
		) {
			const newBinary = Object.assign({}, pkg.binary);
			for (const key in binaryMirror) {
				newBinary[key] = binaryMirror[key];
			}
			pkgMeta.binary = newBinary;
			if (/node-pre-gyp install/.test(pkg.scripts.install)) {
				await patchProtocol(ungzipDir, "node_modules/node-pre-gyp/lib/util/versioning.js");
			}
			options.console.info(
				"%s download from binary mirror: %j",
				chalk.gray(`${pkg.name}@${pkg.version}`),
				newBinary
			);
		}
	} else if (
		(binaryMirror.replaceHost && binaryMirror.host) ||
		binaryMirror.replaceHostMap ||
		binaryMirror.replaceHostRegExpMap
	) {
		const replaceHostFiles = binaryMirror.replaceHostFiles || [
			"lib/index.js",
			"lib/install.js",
		];
		for (const replaceHostFile of replaceHostFiles) {
			await replaceHostInFile(pkg, ungzipDir, replaceHostFile, binaryMirror, options);
		}
	}
	if (pkg.name === "cypress") {
		const defaultPlatforms = { darwin: "osx64", linux: "linux64", win32: "win64" };
		let platforms = binaryMirror.platforms || defaultPlatforms;
		if (binaryMirror.newPlatforms && semver.gte(pkg.version, "3.3.0")) {
			platforms = binaryMirror.newPlatforms;
		}
		const targetPlatform = platforms[process.platform];
		if (targetPlatform) {
			options.console.info(
				"%s download from binary mirror: %j, targetPlatform: %s",
				chalk.gray(`${pkg.name}@${pkg.version}`),
				binaryMirror,
				targetPlatform
			);
			const downloadFile = "lib/tasks/download.js";
			const original = await readPackageFile(ungzipDir, downloadFile);
			if (original) {
				const afterContent =
					'return "' +
					binaryMirror.host +
					'/" + version + "/' +
					targetPlatform +
					'/cypress.zip"; // hack by np\n';
				const content = original
					.toString()
					.replace(
						"return version ? prepend(`desktop/${version}`) : prepend('desktop')",
						afterContent
					)
					.replace(
						"return version ? prepend('desktop/' + version) : prepend('desktop');",
						afterContent
					);
				await writePackageFile(ungzipDir, downloadFile, content);
			}
		}
	} else if (pkg.name === "vscode") {
		await replaceHostInFile(pkg, ungzipDir, "bin/install", binaryMirror, options);
	}
}

function binaryMirrorFiles(pkg, binaryMirror) {
	const files = [...(binaryMirror.replaceHostFiles || ["lib/index.js", "lib/install.js"])];
	if (/node-pre-gyp install/.test(pkg.scripts?.install || ""))
		files.push("node_modules/node-pre-gyp/lib/util/versioning.js");
	if (pkg.name === "cypress") files.push("lib/tasks/download.js");
	if (pkg.name === "vscode") files.push("bin/install");
	return files;
}

async function snapshotBinaryFiles(pkg, dir, binaryMirror) {
	const files = Object.create(null);
	for (const file of binaryMirrorFiles(pkg, binaryMirror)) {
		const content = await readPackageFile(dir, file);
		if (content) files[file] = content.toString("base64");
	}
	const { name, version, scripts, binary } = pkg;
	return { pkg: { name, version, scripts, binary }, binary, files };
}

async function packageFile(dir, file) {
	const root = await fs.realpath(dir);
	const absolute = path.resolve(root, file);
	if (!absolute.startsWith(root + path.sep)) return null;
	const stat = await fs.lstat(absolute).catch(err => {
		if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
	});
	if (!stat?.isFile()) return null;
	const physical = await fs.realpath(absolute);
	if (!physical.startsWith(root + path.sep)) return null;
	return { physical, mode: stat.mode };
}

async function readPackageFile(dir, file) {
	const target = await packageFile(dir, file);
	return target && fs.readFile(target.physical);
}

async function writePackageFile(dir, file, content) {
	const target = await packageFile(dir, file);
	if (!target) return;
	const temporary = path.join(path.dirname(target.physical), `.np-${randomUUID()}.tmp`);
	try {
		await fs.writeFile(temporary, content, { flag: "wx", mode: target.mode & 0o777 });
		await fs.rename(temporary, target.physical);
	} finally {
		await fs.rm(temporary, { force: true });
	}
}

async function writePackageMetadata(dir, metadata) {
	const data = await readPackageFile(dir, "package.json");
	if (!data) throw new Error("Package metadata file is missing");
	const pkg = JSON.parse(data.toString());
	if (JSON.stringify(pkg.binary) === JSON.stringify(metadata.binary)) return;
	await writePackageFile(
		dir,
		"package.json",
		JSON.stringify({ ...pkg, ...metadata }, null, 2) + "\n"
	);
}

async function replaceHostInFile(pkg, dir, file, binaryMirror, globalOptions) {
	const original = await readPackageFile(dir, file);
	if (!original) return;
	let content = original.toString();
	let replaceHostMap;
	if (binaryMirror.replaceHostRegExpMap) {
		replaceHostMap = binaryMirror.replaceHostRegExpMap;
		for (const replaceHost in replaceHostMap) {
			const replaceAllRE = new RegExp(replaceHost, "g");
			const targetHost = replaceHostMap[replaceHost];
			content = content.replace(replaceAllRE, targetHost);
		}
	} else {
		replaceHostMap = binaryMirror.replaceHostMap;
		if (!replaceHostMap) {
			let replaceHosts = binaryMirror.replaceHost;
			if (!Array.isArray(replaceHosts)) {
				replaceHosts = [replaceHosts];
			}
			replaceHostMap = {};
			for (const replaceHost of replaceHosts) {
				replaceHostMap[replaceHost] = binaryMirror.host;
			}
		}
		for (const replaceHost in replaceHostMap) {
			content = content.replace(replaceHost, replaceHostMap[replaceHost]);
		}
	}
	await writePackageFile(dir, file, content);
	globalOptions.console.info(
		"%s download from mirrors: %j, changed file: %s",
		chalk.gray(`${pkg.name}@${pkg.version}`),
		replaceHostMap,
		file
	);
}

async function patchProtocol(dir, file) {
	const original = await readPackageFile(dir, file);
	if (!original) return;
	const content = original
		.toString()
		.replace(
			"if (protocol === 'http:') {",
			"if (false && protocol === 'http:') { // hack by np"
		);
	if (content !== original.toString()) await writePackageFile(dir, file, content);
}

exports.prepare = async (pkg, dir, options, capture = false) => {
	const binaryMirror = options.binaryMirrors[pkg.name];
	const snapshot =
		capture && binaryMirror && options.mirror
			? await snapshotBinaryFiles(pkg, dir, binaryMirror)
			: null;
	if (binaryMirror && (!options.mirror || options.mirror.binaryOrder[0] === "mirror")) {
		const metadata = {};
		await applyBinaryMirror(pkg, dir, binaryMirror, metadata, options);
		if (metadata.binary) await writePackageMetadata(dir, metadata);
	}
	if (pkg.name === "node-pre-gyp") await patchProtocol(dir, "lib/util/versioning.js");
	return snapshot;
};

exports.restore = async (dir, source, options, snapshot, binaryMirror) => {
	if (!snapshot?.pkg || !snapshot.files || !binaryMirror) return;
	options.mirror.binaryPackages.set(dir, snapshot);
	for (const file of binaryMirrorFiles(snapshot.pkg, binaryMirror)) {
		const key = path.normalize(file);
		const content = snapshot.files[file] ?? snapshot.files[key];
		if (typeof content === "string")
			await writePackageFile(dir, file, Buffer.from(content, "base64"));
	}
	const pkgMeta = { binary: snapshot.binary };
	if (source === "mirror") {
		await applyBinaryMirror(snapshot.pkg, dir, binaryMirror, pkgMeta, options);
	}
	await writePackageMetadata(dir, pkgMeta);
};
