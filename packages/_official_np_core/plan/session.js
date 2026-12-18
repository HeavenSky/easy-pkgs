// 初始化单次安装的计数、队列和缓存, 布局差异由各自的适配器处理.
"use strict";
const { randomUUID } = require("node:crypto");
const assert = require("node:assert");
const path = require("node:path");
const EventEmitter = require("node:events");
const awaitEvent = require("await-event");
const ora = require("ora");
const { cacheMode } = require("../cli/options");

module.exports = function formatInstallOptions(options) {
	options.cacheMode = cacheMode(options.cacheMode).value;
	options.trace = !!options.trace;
	if (options.trace) {
		// make sure detail enable when trace enable
		options.detail = true;
	}

	options.spinner = options.detail ? null : ora();
	options.events = new EventEmitter();
	options.events.setMaxListeners(0);
	options.events.await = awaitEvent;
	options.runscriptCount = 0;
	options.failures = [];
	options.optionalFailures = [];
	options.stagedDirs = new Set();
	options.scriptTasks = new Map();
	options.optionalLinks = new Map();
	options.scriptNeeds = new Map();
	options.skippedOptionalDirs = new Set();
	options.visitedStoreDirs = new Set();
	options.runscriptTime = 0;
	options.peerDependencies = [];
	options.packageVersions = {};

	if (options.forbiddenLicenses && options.forbiddenLicenses.length) {
		options.forbiddenLicensesRegex = new RegExp(options.forbiddenLicenses.join("|"), "i");
	}

	options.latestVersions = new Map();
	options.latestPackages = new Map();
	options.cache = { dependenciesTree: {} };

	if (options.dependenciesTree) {
		Object.assign(options.cache.dependenciesTree, options.dependenciesTree);
	}

	assert(
		options.root && typeof options.root === "string",
		"options.root required and must be string"
	);
	options.registry = options.registry || "https://registry.npmjs.com";

	if (!options.targetDir) {
		options.targetDir = options.root;
	}
	if (!options.storeDir) {
		options.storeDir = path.join(options.targetDir, "node_modules");
	}
	options.timeout = options.timeout || 60000;
	options.streamingTimeout = options.streamingTimeout || 120000;
	options.env = options.env || {};
	options.start = Date.now();
	options.totalTarballSize = 0;
	options.totalJSONSize = 0;
	options.totalJSONCount = 0;
	options.totalCacheJSONCount = 0;
	options.totalEtagHitCount = 0;
	options.totalEtagMissCount = 0;
	options.localPackages = 0;
	options.remotePackages = 0;
	options.registryPackages = 0;
	options.gitPackages = 0;
	options.binaryMirrors = options.binaryMirrors || {};
	options.env.INIT_CWD = process.cwd();

	options.pendingMessages = [];

	options.recentlyUpdateMinDateTime =
		options.recentlyUpdateMinDateTime || Date.now() - 7 * 24 * 3600000;
	options.recentlyUpdates = new Map();
	options.onlyShowTodayUpdateToConsole = !options.production;
	options.remoteNames = {};

	options.pkgs = options.pkgs || [];

	options.referer = "install";
	if (options.pkgs.length > 0) {
		options.referer += " " + options.pkgs.map(pkg => pkg.name).join(" ");
	}
	if (options.production) {
		options.referer += " --production";
	}
	options.referer += ` --uuid=${randomUUID()}`;

	options.installRoot = options.pkgs.length === 0;

	options.progresses = {
		installTasks: 0,
		finishedInstallTasks: 0,
		linkTasks: 0,
		finishedLinkTasks: 0,
		// 安装阶段的 spinner 文字(lib/install_progress.js): 当前包, 已解析的包版本数
		current: "",
		packages: 0,
		// 从上次中断处继续的包数, 安装阶段结束后汇总打印
		resumedPackages: 0,
	};

	return options;
};
