module.exports = require("./_core/registry/http")({
	pkg: require("../package.json"),
	label: "[npd:get]",
	debug: require("debug")("npd:get"),
	utils: require("./utils"),
	npConfig: require("./np_config"),
	npmrcGet: require("./foreign_config").npmrcGet,
	proxy: require("./proxy"),
	retryCached: true,
});
