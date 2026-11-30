"use strict";

const path = require("path");
const fs = require("fs/promises");
const { randomUUID } = require("crypto");
const parseArgs = require("minimist");
const utils = require("../utils");
const { rimraf } = utils;
const help = require("./help");
const install = require("./install");

function printHelp() {
	console.log(help.update());
	process.exit(0);
}

module.exports = async function update(args) {
	try {
		await main(args);
	} catch (err) {
		utils.exitWithError("npd-x update", err);
	}
};

async function main(args) {
	utils.rejectRemovedArgs(args, { root: "run npd-x update in that folder instead" });
	const argv = parseArgs(args, {
		boolean: ["help", "version", "clean-only"],
		alias: { h: "help", v: "version" },
	});

	if (argv.version) {
		console.log(`npd-x v${require("../../package.json").version}`);
		return;
	}
	const root = process.cwd();
	if (argv.help) return printHelp();
	const nodeModules = path.join(root, "node_modules");
	const clean = async () => {
		console.log("[npd-x update] removing %s", nodeModules);
		await rimraf(nodeModules);
	};
	if (argv["clean-only"]) {
		await clean();
		console.log("");
		return;
	}
	const backup = path.join(root, `.npd-update-${randomUUID()}`);
	let started = false;
	let hasBackup = false;
	try {
		await install(args, {
			ignorePkgNames: true,
			ignoreLockfile: true,
			rethrow: true,
			beforeInstall: async () => {
				try {
					await fs.rename(nodeModules, backup);
					hasBackup = true;
				} catch (err) {
					if (err.code !== "ENOENT") throw err;
				}
				started = true;
				console.log("[npd-x update] reinstall on %s", root);
			},
		});
	} catch (err) {
		if (started) {
			await rimraf(nodeModules);
			if (hasBackup) await fs.rename(backup, nodeModules);
		}
		throw err;
	}
	if (hasBackup) await rimraf(backup);
}
