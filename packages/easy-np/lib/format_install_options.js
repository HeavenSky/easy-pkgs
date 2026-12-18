const util = require("node:util");
const debug = util.debuglog("np:format_install_options");
const utils = require("./utils");
const session = require("./_core/plan/session");

module.exports = options => {
	session(options);
	// 兜底遮住各处日志中漏掉的 URL 凭据
	const format = args => utils.redactUrl(util.format(...args));
	const print = method => {
		return (...args) => console[method](format(args));
	};
	const quiet = (...args) => debug.enabled && debug(format(args));
	const customConsole = {
		info: options.detail ? print("info") : quiet,
		log: options.detail ? print("log") : quiet,
		error: print("error"),
		warn: print("warn"),
	};
	options.console = options.console || customConsole;
	options.publicHoistPattern = options.publicHoistPattern
		? new RegExp(options.publicHoistPattern, "i")
		: null;
	options.publicHoistLatestVersions = new Map();

	return options;
};
