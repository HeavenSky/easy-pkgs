"use strict";

const assert = require("assert");
const fs = require("fs/promises");
const path = require("path");
const { Readable } = require("stream");
const { format: formatLog } = require("util");
const coffee = require("coffee");
const fse = require("fs-extra");
const mm = require("mm");
const helper = require("../support/helper");
const utils = require("../../lib/utils");
const install = require("../../lib/local_install");
const prune = require("../../lib/prune");
const format = require("../../lib/format_install_options");

describe("安装审查回归", () => {
	const [root, cleanup] = helper.tmp();
	const x = path.join(__dirname, "../../bin/x.js");
	const modules = path.join(root, "node_modules");
	const store = path.join(modules, ".npd");
	const json = (dir, value) =>
		fs.writeFile(path.join(dir, "package.json"), JSON.stringify(value));
	const run = (bin, args) => coffee.fork(bin, args, { cwd: root });
	const withRegistry = async (packages, test) => {
		const requests = [];
		const registry = helper.createRegistry("local", requests);
		registry.packages = packages;
		await new Promise((resolve, reject) => {
			registry.server.once("error", reject).listen(0, "127.0.0.1", resolve);
		});
		registry.prefix = `http://127.0.0.1:${registry.server.address().port}/`;
		try {
			await test(registry, requests);
		} finally {
			await new Promise(resolve => registry.server.close(resolve));
		}
	};

	beforeEach(cleanup);
	afterEach(async () => {
		mm.restore();
		await cleanup();
	});

	it("在根安装和指定包 rebuild 中落实 ignore-scripts", async () => {
		const marker = "node -e \"require('fs').writeFileSync('ran.txt', '')\"";
		const sub = path.join(root, "child");
		await fs.mkdir(sub);
		await json(sub, { name: "child", version: "1.0.0", scripts: { postinstall: marker } });
		await json(root, {
			dependencies: { child: "file:./child" },
			scripts: { preinstall: marker, prepublish: marker, prepare: marker },
		});
		// 使用私有 registry 地址关闭公共源测速。本测试只使用本地目录。
		const registry = "--registry=http://127.0.0.1:1";
		await run(helper.npminstall, [registry, "--ignore-scripts"]).expect("code", 0).end();
		await run(x, ["rebuild", "child", registry, "--ignore-scripts"]).expect("code", 0).end();
		assert(!(await utils.exists(path.join(root, "ran.txt"))));
		assert(!(await utils.exists(path.join(modules, "child/ran.txt"))));
	});

	it("每次严格重跑都检查已装依赖，批准后只执行一次", async () => {
		const demo = { name: "sample", version: "1.0.0" };
		const tarball = await helper.packTarball(root, {
			...demo,
			scripts: {
				postinstall: "node -e \"require('fs').appendFileSync('ran.txt', 'run\\n')\"",
			},
		});
		await json(root, { dependencies: { sample: "1.0.0" } });
		await withRegistry({ sample: { "1.0.0": tarball } }, async registry => {
			const args = ["install", "--no-lockfile", `--registry=${registry.prefix}`];
			await run(x, args).expect("code", 0).end();
			for (let i = 0; i < 2; i++) {
				await run(x, [...args, "--strict-allow-scripts"])
					.expect("code", 1)
					.end();
			}
			assert(!(await utils.exists(path.join(modules, "sample/ran.txt"))));
			const approved = [...args, "--strict-allow-scripts", "--allow-scripts=sample"];
			await run(x, approved).expect("code", 0).end();
			await run(x, approved).expect("code", 0).end();
			assert.equal(await fs.readFile(path.join(modules, "sample/ran.txt"), "utf8"), "run\n");
		});
	});

	it("同名同版本的包按 registry 来源和摘要分别安装", async () => {
		const demo = { name: "sample", version: "1.0.0" };
		const first = await helper.packTarball(root, demo, { "value.txt": "first" });
		const second = await helper.packTarball(root, demo, { "value.txt": "second" });
		await json(root, { dependencies: { sample: "1.0.0" } });
		const linked = path.join(modules, "sample");
		await withRegistry({ sample: { "1.0.0": first } }, async a => {
			await install({ root, registry: a.prefix });
			const firstDir = await fs.realpath(linked);
			await withRegistry({ sample: { "1.0.0": second } }, async b => {
				await install({ root, registry: b.prefix });
				assert.notEqual(await fs.realpath(linked), firstDir);
				assert.equal(await fs.readFile(path.join(linked, "value.txt"), "utf8"), "second");
				assert.equal(await fs.readFile(path.join(firstDir, "value.txt"), "utf8"), "first");
			});
		});
	});

	it("registry-only 接受注册表别名并拒绝其他来源", async () => {
		const tarball = await helper.packTarball(root, { name: "sample", version: "1.0.0" });
		await withRegistry({ sample: { "1.0.0": tarball } }, async registry => {
			const flags = ["--registry-only", `--registry=${registry.prefix}`];
			await run(helper.npminstall, [...flags, "--no-save", "alias@npm:sample@^1"])
				.expect("code", 0)
				.end();
			assert(await utils.exists(path.join(modules, "alias/package.json")));
			await run(x, ["fetch", ...flags, `${registry.prefix}sample/-/sample-1.0.0.tgz`])
				.expect("stderr", /Only registry packages are allowed/)
				.expect("code", 1)
				.end();
			await run(helper.npminstall, [
				...flags,
				"-g",
				`--prefix=${path.join(root, "global")}`,
				"git+https://example.invalid/sample.git#v1",
			])
				.expect("stderr", /Only registry packages are allowed.*is git/)
				.expect("code", 1)
				.end();
		});
	});

	it("link 转发分开的 prefix 和 registry 参数，并复用已满足范围的全局包", async () => {
		const tarball = await helper.packTarball(root, { name: "sample", version: "1.0.0" });
		const prefix = path.join(root, "global");
		await withRegistry({ sample: { "1.0.0": tarball } }, async (registry, requests) => {
			const args = ["link", "sample@^1", "--prefix", prefix, "--registry", registry.prefix];
			await run(x, args).expect("code", 0).end();
			const target = utils.getGlobalInstallMeta(prefix).targetDir;
			assert.equal(
				await fs.realpath(path.join(modules, "sample")),
				await fs.realpath(path.join(target, "node_modules/sample"))
			);
			assert(requests.length > 0);
			requests.length = 0;
			await run(x, args)
				.notExpect("stdout", /npd --global/)
				.expect("code", 0)
				.end();
			assert.deepEqual(requests, []);
		});
	});

	it("导入 npm 锁时让同版本父包按锁路径链接各自的子依赖", async () => {
		const make = (name, version, dependencies) =>
			helper.packTarball(root, { name, version, dependencies });
		const first = await make("first", "1.0.0", { middle: "^1" });
		const second = await make("second", "1.0.0", { middle: "^1" });
		const middle = await make("middle", "1.0.0", { leaf: "^1" });
		const leafOne = await make("leaf", "1.0.0");
		const leafTwo = await make("leaf", "1.1.0");
		const dependencies = { first: "^1", second: "^1" };
		await json(root, { dependencies });
		await withRegistry(
			{
				first: { "1.0.0": first },
				second: { "1.0.0": second },
				middle: { "1.0.0": middle },
				leaf: { "1.0.0": leafOne, "1.1.0": leafTwo },
			},
			async (registry, requests) => {
				const entry = (name, version, { integrity }, dependencies) => ({
					version,
					dependencies,
					integrity,
					resolved: `${registry.prefix}${name}/-/${name}-${version}.tgz`,
				});
				const file = path.join(root, "package-lock.json");
				await fs.writeFile(
					file,
					JSON.stringify({
						lockfileVersion: 3,
						packages: {
							"": { dependencies },
							"node_modules/first": entry("first", "1.0.0", first, { middle: "^1" }),
							"node_modules/second": entry("second", "1.0.0", second, {
								middle: "^1",
							}),
							"node_modules/first/node_modules/middle": entry(
								"middle",
								"1.0.0",
								middle,
								{ leaf: "^1" }
							),
							"node_modules/second/node_modules/middle": entry(
								"middle",
								"1.0.0",
								middle,
								{ leaf: "^1" }
							),
							"node_modules/first/node_modules/leaf": entry("leaf", "1.0.0", leafOne),
							"node_modules/second/node_modules/leaf": entry(
								"leaf",
								"1.1.0",
								leafTwo
							),
						},
					})
				);
				await run(helper.npminstall, [
					`--registry=${registry.prefix}`,
					`--from-package-lock=${file}`,
				])
					.expect("code", 0)
					.end();
				const leafVersion = async name =>
					(
						await helper.readJSON(
							path.join(
								modules,
								name,
								"node_modules/middle/node_modules/leaf/package.json"
							)
						)
					).version;
				assert.equal(await leafVersion("first"), "1.0.0");
				assert.equal(await leafVersion("second"), "1.1.0");
				assert(requests.length > 0 && requests.every(request => request.includes(":tgz:")));
			}
		);
	});

	it("失败尝试和校验通过的归档使用各自的解包目录", async () => {
		const demo = { name: "sample", version: "1.0.0" };
		const old = await helper.packTarball(root, demo, { "old.txt": "first attempt" });
		const clean = await helper.packTarball(root, demo, { "value.txt": "verified" });
		const reply = { ...clean };
		await withRegistry({ sample: { "1.0.0": reply } }, async registry => {
			let attempts = 0;
			registry.server.prependListener("request", req => {
				if (req.url.endsWith(".tgz"))
					reply.content = attempts++ === 0 ? old.content : clean.content;
			});
			await install({ root, registry: registry.prefix, cacheDir: "", pkgs: [demo] });
			const linked = path.join(modules, "sample");
			assert.equal(attempts, 2);
			assert.equal(await fs.readFile(path.join(linked, "value.txt"), "utf8"), "verified");
			assert(!(await utils.exists(path.join(linked, "old.txt"))));
		});
	});

	it("全局重装或本地更新失败后恢复已有包和 bin", async () => {
		const name = "sample";
		const buildDep = await helper.packTarball(root, { name: "build-dep", version: "1.0.0" });
		const old = await helper.packTarball(
			root,
			{
				name,
				version: "1.0.0",
				bin: { sample: "cli.js" },
				dependencies: { "build-dep": "1.0.0" },
				scripts: { postinstall: "node build.js" },
			},
			{
				"cli.js": "#!/usr/bin/env node\nconsole.log('previous');\n",
				"build.js": `require("fs").writeFileSync("build.json", JSON.stringify({
				cwd: process.cwd(),
				dependency: require.resolve("build-dep/package.json"),
			}));`,
			}
		);
		const broken = await helper.packTarball(
			root,
			{
				name,
				version: "2.0.0",
				bin: { sample: "candidate.js" },
				scripts: { postinstall: "node fail.js" },
			},
			{ "candidate.js": "#!/usr/bin/env node\n", "fail.js": "process.exitCode = 1;" }
		);
		const prefix = path.join(root, "global");
		const globalMeta = utils.getGlobalInstallMeta(prefix);
		const packages = {
			sample: { "1.0.0": old, "2.0.0": broken },
			"build-dep": { "1.0.0": buildDep },
		};
		await withRegistry(packages, async registry => {
			const source = `--registry=${registry.prefix}`;
			const globalArgs = [source, "--global", `--prefix=${prefix}`, "--allow-scripts=sample"];
			await run(helper.npminstall, [...globalArgs, "sample@1.0.0"])
				.expect("code", 0)
				.end();
			const globalPkg = path.join(globalMeta.targetDir, "node_modules/sample");
			const dependency = path.join(globalPkg, "node_modules/build-dep/package.json");
			const buildFile = path.join(globalPkg, "build.json");
			const savedBuild = await helper.readJSON(buildFile);
			assert.equal(savedBuild.cwd, await fs.realpath(globalPkg));
			assert.equal(savedBuild.dependency, await fs.realpath(dependency));
			const bin = path.join(globalMeta.binDir, "sample");
			const shims = process.platform === "win32" ? [bin, `${bin}.cmd`, `${bin}.ps1`] : [bin];
			const readShims = () => Promise.all(shims.map(file => fs.readFile(file)));
			const oldShims = await readShims();
			await run(helper.npminstall, [...globalArgs, "sample@2.0.0"])
				.expect("code", 1)
				.expect("stderr", /run postinstall error/)
				.end();
			assert.match(await fs.readFile(path.join(globalPkg, "cli.js"), "utf8"), /previous/);
			assert.deepEqual(await helper.readJSON(buildFile), savedBuild);
			assert.equal(await fs.realpath(dependency), savedBuild.dependency);
			assert.deepEqual(await readShims(), oldShims);
			if (process.platform !== "win32") {
				assert.equal(
					await fs.realpath(bin),
					await fs.realpath(path.join(globalPkg, "cli.js"))
				);
			}

			await json(root, { dependencies: { sample: "1.0.0" } });
			await run(helper.npminstall, [source]).expect("code", 0).end();
			await json(root, { dependencies: { sample: "2.0.0" } });
			await run(x, ["update", source, "--dangerously-allow-all-scripts"])
				.expect("code", 1)
				.end();
			assert.match(
				await fs.readFile(path.join(modules, "sample/cli.js"), "utf8"),
				/previous/
			);
		});
	});

	it("归档为空时结算，并向并发复制调用者传播同一个失败", async () => {
		await assert.rejects(
			utils.unpack(Readable.from([]), root, { name: "sample" }),
			/Empty tarball/
		);
		const source = path.join(root, "source");
		await fs.mkdir(source);
		await json(source, { name: "sample", version: "1.0.0" });
		const options = { cache: {}, storeDir: modules };
		const failure = new Error("copy unavailable");
		let attempts = 0;
		mm(fse, "copy", async () => {
			attempts++;
			throw failure;
		});
		const results = await Promise.allSettled([
			utils.copyInstall(source, options),
			utils.copyInstall(source, options),
		]);
		assert.equal(attempts, 1);
		assert(results.every(result => result.status === "rejected" && result.reason === failure));
		mm.restore();
		assert.equal((await utils.copyInstall(source, options)).exists, false);
	});

	it("prune 发现已安装子树读失败时保留所有未标记版本", async () => {
		const reachable = path.join(store, "_use@1.0.0@use");
		const spare = path.join(store, "_spare@1.0.0@spare");
		await fs.mkdir(reachable, { recursive: true });
		await fs.mkdir(spare);
		await fs.symlink(reachable, path.join(modules, "use"), "junction");
		const read = fs.readdir;
		const error = Object.assign(new Error("scan failed"), { code: "EIO" });
		mm(fs, "readdir", (...args) => {
			if (args[0] === path.join(reachable, "node_modules")) throw error;
			return read(...args);
		});
		await assert.rejects(prune({ root }), err => err === error);
		assert(await utils.exists(spare));
	});

	it("按别名卸载时保留共享状态及其他包的同名 bin", async () => {
		const sample = path.join(store, "_sample@1.0.0@sample");
		const other = path.join(store, "_other@1.0.0@other");
		const bins = path.join(modules, ".bin");
		for (const dir of [sample, other, bins]) await fs.mkdir(dir, { recursive: true });
		await json(root, { dependencies: { sample: "1", alias: "npm:sample@1", other: "1" } });
		await json(sample, { name: "sample", version: "1.0.0", bin: { command: "cli.js" } });
		await json(other, { name: "other", version: "1.0.0", bin: { command: "cli.js" } });
		await fs.writeFile(path.join(other, "cli.js"), "");
		await utils.setInstallDone(sample, "postinstall");
		await fs.symlink(sample, path.join(modules, "sample"), "junction");
		await fs.symlink(sample, path.join(modules, "alias"), "junction");
		await fs.symlink(other, path.join(modules, "other"), "junction");
		const otherBin = path.join(bins, "command.cmd");
		await fs.writeFile(otherBin, `node "${path.join(other, "cli.js")}"\n`);
		await run(x, ["uninstall", "alias@1.0.0"]).expect("code", 0).end();
		assert(!(await utils.exists(path.join(modules, "alias"))));
		assert(await utils.exists(otherBin));
		assert.equal((await utils.getInstallState(sample)).stage, "postinstall");
		assert.equal(
			(await helper.readJSON(path.join(root, "package.json"))).dependencies.alias,
			undefined
		);
	});

	it("冻结安装拒绝已选中但缺少锁条目的可选依赖", async () => {
		await json(root, { optionalDependencies: { sample: "1.0.0" } });
		await fs.writeFile(
			path.join(root, "np-lock.json"),
			JSON.stringify({ lockfileVersion: 1, packages: {} })
		);
		await run(x, ["install", "--registry=http://127.0.0.1:1", "--frozen-lockfile"])
			.expect("stderr", /sample@1.0.0.*is not in np-lock.json/)
			.expect("code", 1)
			.end();
	});

	it("离线原生构建在缺少 node-gyp 缓存时不请求 registry", async () => {
		await json(root, { name: "sample", version: "1.0.0" });
		await fs.writeFile(path.join(root, "binding.gyp"), "{}");
		await withRegistry({}, async (registry, requests) => {
			await assert.rejects(
				install({
					root,
					registry: registry.prefix,
					cacheDir: path.join(root, "cache"),
					env: { npm_config_registry: registry.prefix, npm_config_node_gyp: "" },
					offline: true,
				}),
				/run install error/
			);
			assert.deepEqual(requests, []);
		});
	});

	it("安装命令通过实际安装结果保存本地归档", async () => {
		await json(root, {});
		await helper.packTarball(root, { name: "sample", version: "1.0.0" });
		await run(helper.npminstall, ["--registry=http://127.0.0.1:1", "./sample-1.0.0.tgz"])
			.expect("code", 0)
			.end();
		assert.deepEqual((await helper.readJSON(path.join(root, "package.json"))).dependencies, {
			sample: "file:sample-1.0.0.tgz",
		});
	});

	it("并发下载共享额度", async () => {
		const options = format({ root, detail: true });
		let active = 0;
		let peak = 0;
		await Promise.all(
			Array.from({ length: 24 }, () =>
				options.runDownload(async () => {
					active++;
					peak = Math.max(peak, active);
					await new Promise(resolve => setImmediate(resolve));
					active--;
				})
			)
		);
		assert.equal(peak, 10);
	});

	it("格式化配置的调试日志隐藏 registry 凭据", () => {
		const debug = require("debug");
		const foreignConfig = require("../../lib/foreign_config");
		const token = "fixture-token-for-log-test";
		const original = debug.disable();
		const messages = [];
		mm(debug, "log", (...args) => messages.push(formatLog(...args)));
		mm(foreignConfig, "npmrcGet", () => token);
		try {
			debug.enable("npd:format_install_options");
			format({ root, detail: true });
		} finally {
			debug.enable(original);
		}
		assert(messages.some(message => message.includes("registryAuthorization")));
		assert(messages.every(message => !message.includes(token)));
	});
});
