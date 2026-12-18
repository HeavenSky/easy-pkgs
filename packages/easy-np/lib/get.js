const { npmrc } = require("./config");
module.exports = require("./_core/registry/http")({
	pkg: require("../package.json"),
	label: "[np:get]",
	debug: require("node:util").debuglog("np:get"),
	utils: require("./utils"),
	npConfig: require("./np_config"),
	npmrcGet: key => npmrc[key],
	proxy: require("./proxy"),
	retryCached: false,
});
