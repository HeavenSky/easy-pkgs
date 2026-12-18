const debug = require("node:util").debuglog("np:get");
const urllib = require("urllib");
const chalk = require("chalk");
const destroy = require("destroy");
const { pipeline } = require("node:stream");
const { promisify } = require("node:util");
const CacheableLookup = require("cacheable-lookup");
const utils = require("./utils");
const npConfig = require("./np_config");
const { npmrc } = require("./config");
const proxy = require("./proxy");
const schedule = require("./_core/registry/schedule");

module.exports = get;
// 只暴露是否会携带身份, 不将凭据交给缓存或调度器.
get.authenticated = (url, options) => Boolean(registryAuth(url, options));

const USER_AGENT = "easy-np/" + require("../package.json").version + " " + urllib.USER_AGENT;
const MAX_RETRY = 5;
const cacheable = new CacheableLookup();
// strict-ssl / cafile 由 CLI 在首个请求前写入 proxy 配置, 客户端要在那之后创建
let httpclient;
function getHttpClient() {
	if (!httpclient) {
		const tls = proxy.tlsOptions();
		httpclient = new urllib.HttpClient({
			lookup: cacheable.lookup,
			...(tls && { connect: tls }),
		});
	}
	return httpclient;
}

// 公共源逐个尝试的总次数: 测速最快的 3 个源按先后各 2 次
const MIRROR_ATTEMPTS = 6;
get.MIRROR_ATTEMPTS = MIRROR_ATTEMPTS;
// 能确认二进制下载失败时, 只换源重试一次
get.BINARY_ATTEMPTS = 2;

async function get(url, options, globalOptions, hasCache = false) {
	if (options.mirrorUrls && options.mirrorUrls.length > 1) {
		return await getFromMirrors(options, globalOptions);
	}
	options.headers = options.headers || {};
	options.headers["User-Agent"] = USER_AGENT;
	if (globalOptions?.referer) {
		options.headers.Referer = globalOptions.referer;
	}
	const explicitAuth = Object.keys(options.headers).some(
		key => key.toLowerCase() === "authorization"
	);
	const auth = explicitAuth ? null : registryAuth(url, globalOptions);
	if (auth) options.headers.Authorization = auth;

	const retry = options.retry || options.retry === 0 ? options.retry : MAX_RETRY;
	options.retry = undefined;
	debug(
		"GET %s with headers: %j, hasCache: %s",
		utils.redactUrl(url),
		utils.redact(options.headers),
		hasCache
	);
	const result =
		auth && options.followRedirect
			? await getAuthenticated(url, options, retry, globalOptions, hasCache)
			: await _get(url, options, retry, globalOptions, hasCache);
	debug("Response %s, headers: %j", result.status, utils.redact(result.headers));
	if (result.status < 100 || result.status >= 400) {
		if (options.streaming) {
			try {
				// 主动断开响应流会触发 abort 错误, 不监听会成为未捕获异常
				result.res.on("error", () => {});
				destroy(result.res);
			} catch (err) {
				const logger = (globalOptions && globalOptions.console) || console;
				logger.warn("[np:get] ignore destroy response stream error: %s", err);
			}
		}
		let message = `GET ${utils.redactUrl(url)} response ${result.status} status`;
		if (result.headers && result.headers["npm-notice"]) {
			message += `, ${result.headers["npm-notice"]}`;
		}
		const err = new Error(message);
		err.status = result.status;
		throw err;
	}
	return result;
}

// 按 mirrorUrls 的先后循环尝试, 4xx / 5xx 也换源: 镜像同步滞后时新版本在镜像上是 404
async function getFromMirrors(options, globalOptions) {
	const { mirrorUrls, ...requestOptions } = options;
	let lastErr;
	for (let i = 0; i < MIRROR_ATTEMPTS; i++) {
		const url = mirrorUrls[i % mirrorUrls.length];
		try {
			// 每次复制请求头再按本次 url 判断是否附加凭据, 避免把一个源的凭据带给另一个源
			return await get(
				url,
				{ ...requestOptions, headers: { ...requestOptions.headers }, retry: 1 },
				globalOptions,
				true
			);
		} catch (err) {
			if (err.code === "ABORT_ERR") throw err;
			lastErr = err;
			debug(
				"mirror attempt %s GET %s error: %s",
				i + 1,
				utils.redactUrl(url),
				utils.redactUrl(err.message)
			);
		}
	}
	throw lastErr;
}

function registryAuth(url, options) {
	const request = new URL(url);
	if (!["https:", "http:"].includes(request.protocol)) return;
	let pathname = request.pathname.replace(/\/$/, "");
	for (;;) {
		const prefix = `//${request.host}${pathname}`;
		for (const key of [prefix + "/", prefix]) {
			const token = npConfig.get(key + ":_authToken") || npmrc[key + ":_authToken"];
			if (typeof token === "string" && token) return `Bearer ${token}`;
			const user = npConfig.get(key + ":username") ?? npmrc[key + ":username"];
			const password = npConfig.get(key + ":_password") ?? npmrc[key + ":_password"];
			if (typeof user === "string" && typeof password === "string") {
				const credentials = `${user}:${Buffer.from(password, "base64").toString()}`;
				return `Basic ${Buffer.from(credentials).toString("base64")}`;
			}
		}
		if (!pathname) break;
		pathname = pathname.slice(0, pathname.lastIndexOf("/"));
	}
	try {
		const registry = new URL(options?.registry);
		const prefix = registry.pathname.replace(/\/$/, "");
		if (
			request.origin === registry.origin &&
			(request.pathname === prefix || request.pathname.startsWith(prefix + "/")) &&
			options.registryAuthorization
		)
			return `Bearer ${options.registryAuthorization}`;
	} catch {
		// 未指定 registry 时没有显式 token
	}
}

async function getAuthenticated(url, options, retry, globalOptions, hasCache) {
	const headers = { ...options.headers };
	const initialProtocol = new URL(url).protocol;
	const { writeStream, dataType, ...request } = options;
	for (let redirects = 0; redirects <= 10; redirects++) {
		const result = await _get(
			url,
			{
				...request,
				streaming: options.streaming || !!writeStream,
				headers: { ...headers },
				followRedirect: false,
			},
			retry,
			globalOptions,
			hasCache
		);
		if (![301, 302, 303, 307, 308].includes(result.status) || !result.headers?.location) {
			if (writeStream) await promisify(pipeline)(result.res, writeStream);
			if (dataType === "json" && result.data?.length && result.status < 400)
				result.data = JSON.parse(result.data.toString());
			return result;
		}
		if (options.streaming || writeStream) {
			result.res.on("error", () => {});
			destroy(result.res);
		}
		const next = new URL(result.headers.location, url);
		url = next.href;
		delete headers.Authorization;
		const auth = next.protocol === initialProtocol && registryAuth(url, globalOptions);
		if (auth) headers.Authorization = auth;
	}
	throw new Error("Too many registry redirects");
}

async function _get(url, options, retry, globalOptions, hasCache) {
	try {
		const signal = globalOptions?.signal || schedule.signal();
		// let mock agent easy for unittest
		if (process.env.MOCK_AGENT) {
			return await schedule.request(options, signal, args => urllib.request(url, args));
		}
		const dispatcher = proxy.dispatcherFor(url);
		return await schedule.request(options, signal, args =>
			getHttpClient().request(url, dispatcher ? { ...args, dispatcher } : args)
		);
	} catch (err) {
		schedule.check(globalOptions?.signal);
		retry--;
		const logger = (globalOptions && globalOptions.console) || console;
		if (retry > 0 && !hasCache) {
			const delay = 100 * (MAX_RETRY - retry);
			(retry === 1 ? logger.warn : debug)(
				"[np:get] retry GET %s after %sms, retry left %s, %s: %s, status: %s, headers: %j",
				utils.redactUrl(url),
				delay,
				retry,
				err.name,
				utils.redactUrl(err.message),
				err.status,
				utils.redact(err.headers)
			);
			await utils.sleep(delay);
			return await _get(url, options, retry, globalOptions);
		}
		logger.warn(
			chalk.yellow("[np:get:error] GET %s %s: %s after %s retries, status: %s, headers: %j"),
			utils.redactUrl(url),
			err.name,
			utils.redactUrl(err.message),
			MAX_RETRY,
			err.status,
			err.headers
		);
		throw err;
	}
}
