// 隐藏补全协议只读当前项目, 不导入安装器、用户配置或项目代码.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i;

function candidates(mode, prefix) {
	const deadline = Date.now() + 70;
	const root = process.cwd();
	let remainingBytes = 1024 * 1024;
	function json(file, parent, limitBytes) {
		try {
			const real = fs.realpathSync(file);
			if (parent ? !real.startsWith(parent + path.sep) : real !== path.resolve(file)) return;
			if (!fs.lstatSync(real).isFile()) return;
			const fd = fs.openSync(
				real,
				fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW
			);
			try {
				const stat = fs.fstatSync(fd);
				if (!stat.isFile() || stat.size > Math.min(remainingBytes, limitBytes)) return;
				remainingBytes -= stat.size;
				const data = Buffer.alloc(stat.size);
				if (fs.readSync(fd, data, 0, data.length, 0) !== data.length) return;
				return JSON.parse(data.toString("utf8"));
			} finally {
				fs.closeSync(fd);
			}
		} catch {
			return;
		}
	}

	const pkg = json("package.json", null, 128 * 1024);
	if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) return [];
	const names = new Set();
	if (mode === "workspace") {
		const patterns = Array.isArray(pkg.workspaces) ? pkg.workspaces : [];
		let budget = 64;
		for (const pattern of patterns) {
			if (
				typeof pattern !== "string" ||
				!/^(?:[a-zA-Z0-9_-]+\/)*(?:[a-zA-Z0-9_-]+|\*)$/.test(pattern)
			)
				continue;
			const dirs = [];
			if (pattern.endsWith("*")) {
				const parent = path.resolve(pattern.slice(0, -1));
				if (fs.realpathSync(parent) !== parent) continue;
				const stream = fs.opendirSync(parent);
				try {
					while (budget > 0 && Date.now() < deadline) {
						const entry = stream.readSync();
						if (!entry) break;
						budget--;
						if (entry.isDirectory() && entry.name !== "node_modules")
							dirs.push(path.join(parent, entry.name));
					}
				} finally {
					stream.closeSync();
				}
			} else {
				budget--;
				dirs.push(pattern);
			}
			for (const dir of dirs) {
				const name = json(path.join(dir, "package.json"), null, 65536)?.name;
				if (typeof name === "string" && NAME.test(name) && name.startsWith(prefix))
					names.add(name);
			}
			if (budget <= 0 || Date.now() >= deadline) break;
		}
		return [...names].sort();
	}
	for (const [key, value] of Object.entries(pkg)) {
		if (!/^(dependencies|[a-z][a-zA-Z0-9]*Dependencies)$/.test(key)) continue;
		if (!value || typeof value !== "object" || Array.isArray(value)) continue;
		for (const [name, spec] of Object.entries(value)) {
			if (name.length <= 214 && NAME.test(name) && typeof spec === "string") names.add(name);
		}
	}

	const direct = new Set(names);
	const at = prefix.lastIndexOf("@");
	const target = at > 0 ? prefix.slice(0, at) : null;
	const result = new Set();
	if (mode === "install" || mode === "rebuild" || mode === "review") {
		const lock = json("np-lock.json", null, remainingBytes);
		if (lock?.lockfileVersion === 1 && lock.packages && typeof lock.packages === "object") {
			for (const [key, entry] of Object.entries(lock.packages)) {
				if (Date.now() > deadline) break;
				const name = entry?.name;
				if (typeof name !== "string" || name.length > 214 || !NAME.test(name)) continue;
				if (
					!key.startsWith(name + "@") ||
					typeof entry.version !== "string" ||
					!VERSION.test(entry.version)
				)
					continue;
				names.add(name);
				if (mode === "install" && target === name) {
					result.add(name + "@" + entry.version);
					const tag = key.slice(name.length + 1);
					if (/^[a-z][a-z0-9._-]*$/i.test(tag)) result.add(name + "@" + tag);
				}
			}
		}
	}
	let reads = 0;
	for (const name of names) {
		if (target ? target !== name : !name.startsWith(prefix)) continue;
		if (!target && (mode === "install" || mode === "uninstall")) {
			result.add(name);
			continue;
		}
		if (++reads > 64 || Date.now() > deadline) break;
		const modules = path.join(root, "node_modules");
		const installed = json(path.join(modules, name, "package.json"), modules, 64 * 1024);
		if (
			!installed ||
			installed.name !== name ||
			typeof installed.version !== "string" ||
			!VERSION.test(installed.version)
		)
			continue;
		if (mode === "review") {
			// 缺少可确认的来源或涉及其他审批规则时不猜测待审核身份.
			if (pkg.pnpm || pkg.workspaces || fs.existsSync("pnpm-workspace.yaml")) continue;
			const dir = fs.realpathSync(path.join(modules, name));
			const [store, entry] = path.relative(modules, dir).split(path.sep);
			if (
				![".np", ".npd"].includes(store) ||
				!/[+.]registry\.[a-f0-9]{32}(?:\.|@|$)/.test(entry)
			)
				continue;
			if (
				!["preinstall", "install", "postinstall"].some(
					key => typeof installed.scripts?.[key] === "string"
				)
			)
				continue;
			if (
				Object.keys(pkg.allowScripts || {}).some(
					key => key === name || key.startsWith(name + "@")
				)
			)
				continue;
		}
		result.add(target ? name + "@" + installed.version : name);
	}
	return [...result]
		.filter(item => item.startsWith(prefix) && item.length <= 256)
		.sort(
			(a, b) => Number(direct.has(b)) - Number(direct.has(a)) || (a < b ? -1 : a > b ? 1 : 0)
		)
		.slice(0, 80);
}

exports.query = async () => {
	if (process.stdin.isTTY) return;
	// PowerShell 首次启动 native 管道时可能在子进程启动后才初始化写端.
	const timer = setTimeout(() => process.stdin.destroy(), 1000);
	try {
		let input = "";
		for await (const chunk of process.stdin) {
			if (chunk.length + input.length > 320) return;
			input += chunk.toString("utf8");
		}
		// PowerShell 通过 native 管道发送时会保留末尾的系统换行.
		const [version, mode, prefix, end, extra] = input.replace(/\0\r?\n$/, "\0").split("\0");
		if (version !== "1" || end !== "" || extra !== undefined) return;
		if (!["install", "uninstall", "rebuild", "review", "workspace"].includes(mode)) return;
		if (!/^[a-zA-Z0-9@._+/-]{0,256}$/.test(prefix)) return;
		const items = candidates(mode, prefix);
		if (items.length) process.stdout.write(items.join("\n") + "\n");
	} catch {
		// Tab 查询失败不能在交互行中输出诊断或堆栈.
	} finally {
		clearTimeout(timer);
	}
};
