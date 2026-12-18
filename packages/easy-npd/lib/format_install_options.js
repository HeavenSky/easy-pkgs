"use strict";
const debug = require("debug")("npd:format_install_options");
const os = require("os");
const path = require("path");
const util = require("util");
const { redact, redactUrl } = require("./utils");
const foreignConfig = require("./foreign_config");
const session = require("./_core/plan/session");

module.exports = options => {
	session(options);
	options.linkPeerDependencies = [];
	let activeDownloads = 0;
	const waitingDownloads = [];
	options.runDownload = async task => {
		if (activeDownloads < 10) activeDownloads++;
		else await new Promise(resolve => waitingDownloads.push(resolve));
		try {
			return await task();
		} finally {
			if (waitingDownloads.length) waitingDownloads.shift()();
			else activeDownloads--;
		}
	};

	const registryKey = options.registry.replace("https://", "").replace("http://", "");
	options.registryAuthorization =
		foreignConfig.npmrcGet(`//${registryKey}/:_authToken`) ||
		foreignConfig.npmrcGet(`//${registryKey}:_authToken`);
	const baseConsole = options.detail
		? console
		: { info: debug, log: debug, error: console.error, warn: console.warn };
	// 兜底脱敏: 各处日志可能直接拼入带凭据的 registry, tarball 或 git 地址
	const customConsole = {};
	for (const method of ["info", "log", "error", "warn"]) {
		customConsole[method] = (...args) =>
			baseConsole[method]("%s", redactUrl(util.format(...args)));
	}
	options.console = options.console || customConsole;
	const defaultCacheDir = path.join(os.homedir(), ".np_tarball");
	if (typeof options.cacheDir !== "string") {
		options.cacheDir = defaultCacheDir;
	}
	// https://github.com/sass/node-sass/blob/master/lib/extensions.js#L270
	// make sure npm_config_cache env exists
	options.env.npm_config_cache =
		options.env.npm_config_cache || options.cacheDir || defaultCacheDir;

	if (debug.enabled) debug("options: %j", redact(options));

	return options;
};
