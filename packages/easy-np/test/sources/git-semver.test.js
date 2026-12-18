// git 依赖的包名不一致告警与 semver: ref, Windows 上跳过
const assert = require("node:assert");
const path = require("node:path");
const coffee = require("coffee");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const helper = require("../support/helper");

describe("test/sources/git-semver.test.js", () => {
	if (process.platform === "win32") return;

	const [tmp, cleanup] = helper.tmp();
	const repo = path.join(tmp, "repo");
	const modules = path.join(tmp, "node_modules");
	beforeEach(cleanup);
	afterEach(cleanup);

	function createRepo(name) {
		fs.mkdirSync(repo);
		const git = (...args) =>
			execFileSync("git", ["--literal-pathspecs", ...args], {
				cwd: repo,
				encoding: "utf8",
				timeout: 10000,
			});
		git("init", "-q");
		git("config", "user.name", "test");
		git("config", "user.email", "test@example.com");
		for (const version of ["1.0.3", "2.0.0"]) {
			fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name, version }));
			git("add", "--", "package.json");
			git("commit", "-qm", version, "--", "package.json");
			git("tag", `v${version}`);
		}
		return git("rev-parse", "--short", "v1.0.3").trim();
	}

	function install(alias, url, ref) {
		// 只重写当前协议的地址, SSH 用例仍需走 HTTPS 失败后的回退路径.
		return coffee.fork(helper.npminstall, [`${alias}@git+${url}#${ref}`], {
			cwd: tmp,
			timeout: 30000,
			env: {
				...process.env,
				GIT_ALLOW_PROTOCOL: "file",
				GIT_CONFIG_COUNT: "1",
				GIT_CONFIG_KEY_0: `url.${pathToFileURL(repo).href}.insteadOf`,
				GIT_CONFIG_VALUE_0: url,
				npm_registry: "http://127.0.0.1",
			},
		});
	}

	it("按缩写 commit 安装时提示包名与别名不一致", async () => {
		const sha = createRepo("nunjucks");
		await install("error", "https://github.com/fixture/nunjucks.git", sha)
			.expect("code", 0)
			.expect("stderr", /Package name unmatched: expected error but found nunjucks/)
			.end();
		const pkg = await helper.readJSON(path.join(modules, "error/package.json"));
		assert.strictEqual(pkg.name, "nunjucks");
		assert.strictEqual(pkg.version, "1.0.3");
	});

	for (const host of ["ssh://git@bitbucket.org", "https://bitbucket.org"]) {
		it(`git+${host} 按 semver 安装指定标签并链接别名, 而不是安装 HEAD`, async () => {
			const name = "demo-npm-git-semver";
			createRepo(name);
			await install("a", `${host}/fixture/${name}.git`, "semver:1.0.3")
				.expect("code", 0)
				.end();

			const target = fs.readlinkSync(path.join(modules, "a"));
			for (const entry of ["a", target]) {
				const pkg = await helper.readJSON(path.resolve(modules, entry, "package.json"));
				assert.strictEqual(pkg.name, name);
				assert.strictEqual(pkg.version, "1.0.3");
			}
		});
	}
});
