// 从已安装的脚本身份计算审批变更, 只写入明确选择的根项目.
"use strict";
const path = require("node:path");
const fs = require("node:fs/promises");
const chalk = require("chalk");
const npa = require("npm-package-arg");
const parseArgs = require("minimist");

module.exports = ({
	bin,
	version,
	utils,
	allowScripts,
	foreignConfig,
	help,
	review,
	projectRoot,
	listInstalledWithScripts,
	report,
}) => {
	const approve = args => runCommand("approve-scripts", args);
	approve.deny = args => runCommand("deny-scripts", args);

	async function runCommand(command, args) {
		try {
			await main(command, args);
		} catch (err) {
			utils.exitWithError(`${bin}-x ${command}`, err);
		}
	}

	async function main(command, args) {
		const deny = command === "deny-scripts";
		utils.rejectRemovedArgs(args, { root: `run ${bin}-x ${command} in that folder instead` });
		const argv = parseArgs(args, review);
		if (argv.version) {
			console.log(`${bin}-x v${version}`);
			return;
		}
		const usage = deny ? help.denyScripts() : help.approveScripts();
		if (argv.help) {
			console.log(usage);
			return;
		}
		if (argv.global) {
			throw utils.userError(
				`global installs have no project package.json, use ${bin}-x install -g --allow-scripts=<pkg> instead`
			);
		}
		const names = argv._.map(String);
		if (!(argv.pending && !deny) && !argv.all && names.length === 0) {
			console.log(usage);
			process.exitCode = 1;
			return;
		}

		const root = await projectRoot();
		const pkgFile = path.join(root, "package.json");
		const text = await fs.readFile(pkgFile, "utf8");
		const rootPkg = JSON.parse(text);
		let policy =
			rootPkg.allowScripts && typeof rootPkg.allowScripts === "object"
				? rootPkg.allowScripts
				: {};
		const installed = await listInstalledWithScripts(root);
		// 写入 allowScripts 后 pnpm 构建策略不再生效, 先把它的条目并入, 已放行或拒绝的依赖不会变回未审核;
		// 只有 neverBuiltDependencies 时未列出的依赖原本都放行, 把已安装的这些依赖按包名写成放行
		if (Object.keys(policy).length === 0) {
			const fromPnpm = foreignConfig.pnpmScriptPolicy(foreignConfig.pnpm(root));
			policy = { ...fromPnpm.policy };
			if (fromPnpm.allowUnreviewed) {
				for (const item of installed) {
					if (allowScripts.check(policy, item.identity) === null)
						policy[allowScripts.keyOf(item.identity, false)] = true;
				}
			}
		}
		const pending = installed.filter(
			item => allowScripts.check(policy, item.identity) === null
		);

		if (argv.pending && !deny) {
			if (pending.length === 0) {
				console.log(
					"all installed packages with install scripts are reviewed in allowScripts"
				);
			}
			for (const item of pending)
				console.log("%s (%s)", item.displayName, item.scripts.join(", "));
			return;
		}

		const changed = deny
			? denyTargets(policy, installed, pending, names, argv.all)
			: approveTargets(policy, installed, pending, names, argv);
		if (changed.keys.length === 0) {
			console.log(deny ? "nothing to deny" : "nothing to approve");
			return;
		}
		rootPkg.allowScripts = policy;
		const indent = /^[ \t]+/m.exec(text)?.[0] || "  ";
		await fs.writeFile(
			pkgFile,
			JSON.stringify(rootPkg, null, indent) + (text.endsWith("\n") ? "\n" : "")
		);
		for (const key of changed.keys)
			console.log(deny ? chalk.yellow("denied %s") : chalk.green("approved %s"), key);
		if (!deny) report(changed.targets, pending, root);
	}

	function approveTargets(policy, installed, pending, names, argv) {
		const targets = argv.all ? [...pending] : [];
		for (const name of names) {
			const matched = installed.filter(item => item.name === npa(name).name);
			if (matched.length === 0) {
				throw utils.userError(`${name} has no installed version with install scripts`);
			}
			for (const item of matched) {
				// 与 npm 一致: 已明确拒绝的包不会被重新放行, 要放行先手动删除 false 条目
				if (allowScripts.check(policy, item.identity) === false) {
					console.warn(
						chalk.yellow(
							"skip %s: denied by allowScripts, remove the false entry to approve it"
						),
						item.displayName
					);
					continue;
				}
				targets.push(item);
			}
		}
		const keys = [];
		for (const item of targets) {
			const key = allowScripts.keyOf(item.identity, argv.pin);
			if (policy[key] === true) continue;
			policy[key] = true;
			keys.push(key);
		}
		return { keys, targets };
	}

	// 与 npm 一致: 拒绝总是写不带版本的键(git 与 url 依赖写不带 commit 的地址), 并删除同一个包已有的放行条目
	function denyTargets(policy, installed, pending, names, all) {
		const identities = all ? pending.map(item => item.identity) : [];
		for (const name of names) {
			const matched = installed.filter(item => item.name === npa(name).name);
			// 未安装的包同样可以按名称预先拒绝
			identities.push(
				...(matched.length
					? matched.map(item => item.identity)
					: [{ name: npa(name).name }])
			);
		}
		const keys = [];
		for (const identity of identities) {
			for (const key of Object.keys(policy)) {
				if (
					policy[key] === true &&
					(sameName(key, identity) || allowScripts.check({ [key]: true }, identity))
				) {
					delete policy[key];
				}
			}
			const key = allowScripts.keyOf(identity, false);
			if (policy[key] === false) continue;
			policy[key] = false;
			keys.push(key);
		}
		return { keys, targets: [] };
	}

	function sameName(key, identity) {
		try {
			return !!identity.name && npa(key).name === identity.name;
		} catch {
			return false;
		}
	}

	return approve;
};
