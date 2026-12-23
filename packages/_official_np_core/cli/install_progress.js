// 只在终端采样安装活动. 解析按包版本去重, 安装按目标目录去重.
"use strict";

const bytes = require("bytes");
const pMap = require("p-map");
const DELAY_MS = 500;

function delayed(spinner, render) {
	const timer = setInterval(() => {
		const text = render();
		if (!text) {
			if (spinner.isSpinning) spinner.stop();
		} else if (spinner.isSpinning) {
			spinner.text = text;
		} else {
			spinner.start(text);
		}
	}, DELAY_MS);
	timer.unref();
	return () => {
		clearInterval(timer);
		if (spinner.isSpinning) spinner.stop();
	};
}

function label(pkg) {
	return pkg.name && pkg.version && /^\d/.test(pkg.version)
		? `${pkg.name}@${pkg.version}`
		: pkg.name || "package";
}

class Progress {
	constructor(spinner) {
		this.spinner = spinner;
		this.resolved = new Set();
		this.downloaded = new Set();
		this.reused = new Set();
		this.installed = new Set();
		this.active = new Set();
		this.transfers = new Set();
		this.received = 0;
		this.phase("Preparing");
	}

	phase(name, total) {
		this.stop?.();
		this.name = name;
		this.total = total;
		this.completed = 0;
		this.stop = delayed(this.spinner, () => this.render());
	}

	begin(action, pkg) {
		const entry = { action, name: label(pkg) };
		this.active.add(entry);
		return () => this.active.delete(entry);
	}

	async source(pkg, fetch) {
		const action = pkg.type === "git" ? "Fetching git" : "Preparing";
		const end = this.begin(action, pkg);
		try {
			const info = await fetch();
			if (info.package) this.resolve(info.package, info.exists);
			return info;
		} finally {
			end();
		}
	}

	transfer(pkg, size) {
		if (!this.transfers.size) {
			this.previous = this.received;
			this.since = Date.now();
		}
		const entry = { name: label(pkg), size };
		this.transfers.add(entry);
		return success => {
			if (!this.transfers.delete(entry)) return;
			this.received += size();
			if (success) {
				this.downloaded.add(entry.name);
				this.reused.delete(entry.name);
			}
		};
	}

	resolve(pkg, cached = false) {
		const key = label(pkg);
		this.resolved.add(key);
		if (cached && !this.downloaded.has(key)) this.reused.add(key);
	}

	render() {
		const { name, total, active, transfers } = this;
		if (name === "Preparing") return "Preparing dependencies";
		if (name === "Linking") {
			return `[${this.completed}/${total}] Linking dependencies`;
		}
		let text;
		if (name === "Installing") {
			text = `[${this.installed.size}/${total}] Installing`;
		} else {
			text = `Resolved ${this.resolved.size}, downloaded ${this.downloaded.size}`;
			if (this.reused.size) text += `, reused ${this.reused.size}`;
			if (name === "Pipeline") text += `, installed ${this.installed.size}`;
		}

		let activity = "";
		if (transfers.size) {
			let received = this.received;
			for (const item of transfers) received += item.size();
			const now = Date.now();
			const speed = Math.round(
				((received - this.previous) * 1000) / Math.max(1, now - this.since)
			);
			this.previous = received;
			this.since = now;
			text += `, ${bytes(received)} (${bytes(speed)}/s)`;
			activity = "Downloading " + transfers.values().next().value.name;
			if (transfers.size > 1) activity += ` (+${transfers.size - 1} more)`;
		} else {
			if (this.received && name !== "Installing") text += `, ${bytes(this.received)}`;
			let current;
			for (const item of active) current = item;
			if (current) {
				activity =
					current.action === name ? current.name : `${current.action} ${current.name}`;
			} else if (name === "Planning") {
				activity = "Planning dependencies";
			}
		}
		if (!activity) return text;
		const width = this.spinner.stream?.columns || 80;
		const separator = name === "Installing" ? " " : "  ";
		return text + (text.length + activity.length + 5 > width ? "\n  " : separator) + activity;
	}
}

exports.delayed = delayed;
exports.links = async (options, entries, mapper, settings) => {
	const ui = options.progresses.ui;
	if (!ui || !entries.length) return pMap(entries, mapper, settings);
	ui.phase("Linking", entries.length);
	try {
		return await pMap(
			entries,
			async entry => {
				await mapper(entry);
				ui.completed++;
			},
			settings
		);
	} finally {
		ui.stop();
	}
};

exports.start = options => {
	if (options.spinner?.isEnabled) options.progresses.ui = new Progress(options.spinner);
};

exports.stop = options => {
	options.progresses.ui?.stop();
	delete options.progresses.ui;
};
