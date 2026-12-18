// 从包状态恢复来源, 只保存不含临时签名的 registry 地址.
"use strict";
const { createHash } = require("node:crypto");

// 脚本审批只使用项目记录的声明者, 不能让包内同名字段覆盖它.
exports.attach = (pkg, source) => {
	if (!source) return pkg;
	for (const field of ["_from", "_resolved", "_contentHash", "_scriptsOwner"]) {
		if (typeof source[field] === "string") pkg[field] = source[field];
		else delete pkg[field];
	}
	delete pkg._npdRegistryIdentity;
	delete pkg._npdRegistry;
	delete pkg._npRegistry;
	delete pkg._npArchive;
	return pkg;
};

function fields({ archive, registry, name, version, resolved }) {
	return [archive, registry, name, version, resolved];
}

exports.digest = record => {
	return createHash("sha256")
		.update(JSON.stringify(fields(record)))
		.digest("hex");
};

exports.record = (pkg, registry, archive) => ({
	archive,
	registry,
	name: pkg.name,
	version: pkg.version,
	resolved: pkg.dist.tarball.split(/[?#]/, 1)[0],
});
