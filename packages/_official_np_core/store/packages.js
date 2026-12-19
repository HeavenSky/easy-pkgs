// 读写项目清单与包安装阶段; 阶段状态的定位由布局适配器提供.
"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const normalizeData = require("normalize-package-data");
const origin = require("./origin");
const { readJSON } = require("../plan/files");

exports.mkdirp = async dir => {
	await fs.mkdir(dir, { recursive: true });
};

exports.rimraf = async dest => {
	await fs.rm(dest, { force: true, recursive: true });
};

exports.relative = (src, dest) => {
	// Windows don't support relative path
	if (process.platform === "win32") return src;
	return path.relative(path.dirname(dest), src);
};

// 目录内全部文件的相对路径与内容的摘要, 与时间戳和权限无关; 符号链接不计入
exports.hashDir = async dir => {
	const hash = crypto.createHash("sha1");
	const walk = async relative => {
		const entries = await fs.readdir(path.join(dir, relative), { withFileTypes: true });
		entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		for (const entry of entries) {
			const file = relative ? `${relative}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				await walk(file);
			} else if (entry.isFile()) {
				const content = await fs.readFile(path.join(dir, file));
				hash.update(`${file}\0${content.length}\0`).update(content);
			}
		}
	};
	await walk("");
	return hash.digest("hex");
};

exports.readJSON = readJSON;

exports.pruneJSON = async (filepath, name) => {
	const manifest = await readJSON(filepath);
	for (const key of [
		"dependencies",
		"devDependencies",
		"optionalDependencies",
		"peerDependencies",
	]) {
		const deps = manifest[key];
		if (deps && typeof deps === "object") delete deps[name];
	}
	await fs.chmod(filepath, 0o644);
	await fs.writeFile(filepath, JSON.stringify(manifest, null, 2) + "\n");
};

exports.bindState = (api, installState) => {
	Object.assign(api, exports);
	api.readInstalled = async dir => {
		const pkg = await api.readJSON(path.join(dir, "package.json"));
		if (!pkg.name) return pkg;
		const state = await installState.get(dir);
		return origin.attach(pkg, state?.source || {});
	};

	api.readPackageJSON = async root => {
		const pkg = await api.readJSON(path.join(root, "package.json"));
		normalizeData(pkg);
		return pkg;
	};

	// 包安装中断或失败时停在的阶段: deps, 下一个要执行的生命周期脚本名, 或 finish; 本次运行没有失败时统一清除
	api.FIRST_INSTALL_STAGE = "deps";
	// finish: 包自身的步骤已完成, 但同一次运行中有包失败, 下次运行仍要遍历它的子依赖才能找到失败的包
	api.FINISH_INSTALL_STAGE = "finish";

	// 设置 pkg 解压完成的标记, 同一次写入记下起始阶段, 避免中断在两次写入之间时包被当作已完成
	api.setInstallDone = async (pkgRoot, stage, metadata) => {
		await installState.update(pkgRoot, { done: true, stage, ...metadata });
	};

	// stage 为 undefined 时删除阶段标记
	api.setInstallStage = async (pkgRoot, stage) => {
		await installState.update(pkgRoot, { stage });
	};

	api.finishPackageScripts = async (pkgRoot, scripts) => {
		const patch = { stage: api.FINISH_INSTALL_STAGE };
		if (scripts !== undefined) patch.scripts = scripts;
		await installState.update(pkgRoot, patch);
	};

	// 全部跳过时没有脚本间的执行顺序约束, 但仍需保留审批状态和失败后的恢复点.
	api.finishSkipped = async (tasks, options, skippedScripts) => {
		const skipped = skippedScripts ? await Promise.all(tasks.map(skippedScripts)) : [];
		await installState.finishSkipped(tasks, api.FINISH_INSTALL_STAGE, skipped);
		for (const task of tasks) (options || task.options).stagedDirs.add(task.dir);
	};

	// 已解压的包要从哪个阶段继续; 无标记表示已完成, --rebuild 时先写回起始阶段再从头执行, 中断后仍能继续
	api.getResumeStage = async (pkgRoot, options) => {
		if (options.rebuild) {
			await api.setInstallStage(pkgRoot, api.FIRST_INSTALL_STAGE);
			return api.FIRST_INSTALL_STAGE;
		}
		return (await installState.get(pkgRoot))?.stage;
	};

	api.unsetInstallDone = async pkgRoot => {
		await installState.update(pkgRoot, { done: false });
	};

	// 判断 pkg 是否已经安装完成; 目录被手动删除后状态文件里的记录不再算数
	api.isInstallDone = async pkgRoot => {
		return (
			!!(await installState.get(pkgRoot))?.done &&
			(await api.exists(path.join(pkgRoot, "package.json")))
		);
	};

	// 只认显式的 false 与阶段标记: fetch-only 留下的包与安装中断或失败的包; 不带标记的包可能由 npm 等其他工具装出, 不算未完成
	api.isInstallUnfinished = async pkgRoot => {
		const state = await installState.get(pkgRoot);
		return state?.done === false || !!state?.stage;
	};

	// 测试与排查用: 返回 { done, stage } 或 undefined
	api.getInstallState = pkgRoot => installState.get(pkgRoot);
};
