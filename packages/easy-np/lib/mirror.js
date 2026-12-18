const debug = require("node:util").debuglog("np:mirror");
module.exports = require("./_core/registry/mirror")(require("./get"), debug);
