// 两个安装器共用的 registry 地址处理、平台筛选和 npm 配置读取.
"use strict";

const cp = require("node:child_process");
const querystring = require("node:querystring");
const homedir = require("node-homedir");

exports.formatPackageUrl = (registry, name) => {
	if (name[0] === "@") {
		// dont encodeURIComponent @ char, it will be 405
		// https://registry.npmjs.com/%40rstacruz%2Ftap-spec/%3E%3D4.1.1
		name = "@" + encodeURIComponent(name.substring(1));
	}
	// 按字符串拼接路径, 不用 url.parse(Node 26 报 DEP0169), 也不用 new URL(): 它不接受没有协议的 registry
	const [, base, rest] = /^([^?#]*)(.*)$/s.exec(registry);
	return `${base.endsWith("/") ? base : `${base}/`}${name}${rest}`;
};

// 每秒字节数; 没有网络下载(全部命中缓存或没有依赖)时耗时可能为 0, 按 0 计, 否则 0 / 0 得到 NaN, 显示为 speed null/s
exports.averageSpeed = (size, ms) => (ms > 0 ? (size / ms) * 1000 : 0);

exports.parseTarballUrls = tarball => {
	const urls = [tarball];
	const search = /^[^?#]*\?([^#]*)/.exec(tarball);
	const query = search && querystring.parse(search[1]);
	if (query && query.other_urls) {
		const otherUrls = query.other_urls.split(",");
		for (const url of otherUrls) {
			urls.push(url);
		}
	}
	return urls;
};

// see https://docs.npmjs.com/cli/v7/configuring-npm/package-json#os
exports.matchPlatform = (current, osNames) => {
	if (!Array.isArray(osNames) || osNames.length === 0) {
		return true;
	}
	let hasAnti = false;
	for (const name of osNames) {
		if (name === current) {
			return true;
		}
		if (name[0] === "!") {
			hasAnti = true;
			if (name.substring(1) === current) {
				return false;
			}
		}
	}
	return hasAnti;
};

exports.isSudo = () => {
	const effectiveUser = process.env.USER;
	const actualUser = process.env.SUDO_USER || process.env.USER;
	return effectiveUser === "root" && actualUser !== "root";
};

exports.sleep = ms => {
	return new Promise(resolve => {
		setTimeout(resolve, ms);
	});
};

exports.formatPath = pathname => {
	if (pathname[0] === "~") {
		// convert '~/foo/path' => '$HOME/foo/path'
		pathname = homedir() + pathname.substring(1);
	}
	return pathname;
};

const NPM_CONFIG_TIMEOUT_MS = 30 * 1000;
exports.getNpmConfig = name => {
	if (!/^[a-z-]+$/.test(name)) throw new TypeError("Invalid npm configuration name");
	return cp
		.execSync(`npm config get ${name}`, {
			timeout: NPM_CONFIG_TIMEOUT_MS,
			stdio: ["ignore", "pipe", "ignore"],
			encoding: "utf8",
		})
		.trim();
};

// 子命令中已移除的参数报错而不是忽略: 未声明的参数会把紧跟其后的包名当作自己的值吞掉
// removed: { root: '提示', w: '提示' }, 单个字母表示短参数
exports.rejectRemovedArgs = function (args, removed) {
	const end = args.indexOf("--");
	for (const arg of end === -1 ? args : args.slice(0, end)) {
		const long = /^--(?:no-)?([^=]+)/.exec(arg)?.[1];
		const name =
			long ??
			(/^-[^-]/.test(arg)
				? [...arg.slice(1).split("=")[0]].find(letter => removed[letter])
				: null);
		if (name && removed[name])
			throw this.userError(
				`${name.length === 1 ? "-" : "--"}${name} has been removed, ${removed[name]}`
			);
	}
};
