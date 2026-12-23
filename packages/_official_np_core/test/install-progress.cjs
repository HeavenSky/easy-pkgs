// 同一组本地包覆盖两个安装器的阶段切换和超过并发上限的任务计数.
"use strict";

const assert = require("node:assert");
const fs = require("node:fs/promises");
const path = require("node:path");

function spinner() {
	return {
		isEnabled: true,
		stream: { columns: 60 },
		isSpinning: false,
		frames: [],
		start(text) {
			this.isSpinning = true;
			this.text = text;
		},
		set text(value) {
			this.frames.push(value);
		},
		stop() {
			this.isSpinning = false;
		},
		succeed() {},
		fail() {},
	};
}

exports.install = async (install, root) => {
	const dependencies = {};
	for (let i = 0; i < 11; i++) {
		const name = `dep-${i}`;
		dependencies[name] = `file:./${name}`;
		await fs.mkdir(path.join(root, name));
		await fs.writeFile(
			path.join(root, name, "package.json"),
			JSON.stringify({ name, version: "1.0.0" })
		);
	}
	await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ dependencies }));
	const terminal = spinner();
	const options = {
		root,
		ignoreScripts: true,
		get spinner() {
			return terminal;
		},
		set spinner(value) {
			assert(value);
		},
	};
	const done = install(options);
	const ui = options.progresses.ui;
	const frames = [];
	const phase = ui.phase.bind(ui);
	ui.phase = (...args) => {
		frames.push(ui.render());
		phase(...args);
		frames.push(ui.render());
	};
	await done;
	assert.strictEqual(options.progresses.ui, undefined);
	frames.push(ui.render());
	assert.strictEqual(options.progresses.installTasks, 11);
	assert.strictEqual(ui.installed.size, 11);
	assert(!terminal.isSpinning);
	assert(!frames.some(text => text.includes("[0/0]")));
	return frames;
};

exports.activity = async progress => {
	const terminal = spinner();
	const options = { spinner: terminal, progresses: {} };
	progress.start(options);
	const ui = options.progresses.ui;
	try {
		ui.phase("Planning");
		ui.phase("Pipeline");
		const pkg = { name: "example", version: "1.0.0" };
		ui.resolve(pkg);
		ui.resolve({ name: "cached", version: "1.0.0" }, true);
		let size = 1024;
		const finish = ui.transfer(pkg, () => size);
		const other = ui.transfer({ name: "other" }, () => 0);
		assert.strictEqual(terminal.frames.length, 0);
		await new Promise(resolve => setTimeout(resolve, 550));
		assert(terminal.isSpinning);
		assert.match(terminal.frames[0], /Resolved 2, downloaded 0, reused 1, installed 0, 1KB/);
		assert.match(terminal.frames[0], /Downloading example@1.0.0 \(\+1 more\)/);
		size *= 2;
		other(false);
		assert.match(ui.render(), /2KB \([\d.]+[KMGT]?B\/s\)\n  Downloading example@1\.0\.0$/);
		finish(true);
		ui.resolve(pkg, true);
		assert.match(ui.render(), /downloaded 1, reused 1, installed 0, 2KB$/);
		ui.phase("Installing", 2);
		assert(!terminal.isSpinning);
		const end = ui.begin("Installing", pkg);
		ui.installed.add("first");
		assert.strictEqual(ui.render(), "[1/2] Installing example@1.0.0");
		end();
		assert.strictEqual(ui.render(), "[1/2] Installing");
		const links = [];
		await progress.links(options, ["a", "b"], () => links.push(ui.render()), {
			concurrency: 1,
		});
		assert.deepStrictEqual(links, ["[0/2] Linking dependencies", "[1/2] Linking dependencies"]);
		assert(!terminal.isSpinning);
	} finally {
		progress.stop(options);
	}
	assert(!terminal.isSpinning);
};
