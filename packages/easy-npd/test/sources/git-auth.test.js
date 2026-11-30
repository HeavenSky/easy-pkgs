// Git 认证配置来自调用方, 测试用本地 credential fill 探测匹配范围, 不请求网络。
const { execFile, spawnSync } = require("node:child_process");
const { promisify } = require("node:util");
const path = require("node:path");
const mm = require("mm");
const assert = require("node:assert/strict");
const helper = require("../support/helper");
const utils = require("../../lib/utils");
const downloadGit = require("../../lib/download/git");
const npLock = require("../../lib/np_lock");

describe("Git dependency URL authentication", () => {
	const [tmp, cleanup] = helper.tmp();
	const sha = "a".repeat(39) + "1";
	beforeEach(cleanup);
	afterEach(cleanup);
	afterEach(mm.restore);

	function mockGit(lsRemoteStdout = "") {
		const calls = [];
		mm(utils, "spawnWithTimeout", async (cmd, args, options) => {
			calls.push({ args, env: options.env });
			return {
				stdout:
					options.name === "git rev-parse"
						? sha + "\n"
						: options.name === "git ls-remote"
							? lsRemoteStdout
							: "",
				stderr: "",
			};
		});
		return calls;
	}

	const run = raw =>
		downloadGit(
			{ name: null, raw, displayName: "git" },
			{
				cache: { dependenciesTree: {} },
				storeDir: tmp,
				console: { warn() {}, info() {}, error() {} },
				remoteNames: {},
			}
		);

	it("rejects URL credentials before invoking Git and omits the credential value from the error", async () => {
		const calls = mockGit();
		await assert.rejects(
			run("git+https://fixture-user:fixture-secret@example.invalid/a/b.git#" + sha),
			error =>
				error.code === "NP_DEPENDENCY_URL_AUTH" && !error.message.includes("fixture-secret")
		);
		assert.deepEqual(calls, []);
	});

	it("rejects a credential-bearing declaration at the public CLI and redacts stderr", async () => {
		const url = "git+https://fixture-user:fixture-secret@example.invalid/a/b.git#" + sha;
		await assert.rejects(
			promisify(execFile)(process.execPath, [helper.npminstall, url], {
				cwd: tmp,
				timeout: 5000,
			}),
			error =>
				error.code === 1 &&
				/Dependency URLs must not contain credentials/.test(error.stderr) &&
				!error.stderr.includes("fixture-secret") &&
				!error.stdout.includes("fixture-secret")
		);
	});

	// 只在测试中跳过声明验证, 单独核对旧传输层在收到认证时仍会限定凭据范围。
	const runTransport = raw => {
		mm(npLock, "lookup", () => undefined);
		return run(raw);
	};

	it("full sha mirror clone: argv 不含凭据, 网络调用经 credential helper", async () => {
		const calls = mockGit("");
		await assert.rejects(
			runTransport(`git+https://user:secret@example.invalid/a/b.git#${sha}`),
			/package\.json/
		);
		const mirror = calls.find(({ args }) => args.includes("--mirror"));
		assert.ok(mirror, "mirror clone is called");
		assert(mirror.args.includes("https://example.invalid/a/b.git"));
		assert(!mirror.args.join(" ").includes("secret"));
		// 本地 checkout 不带凭据, 网络调用带
		const checkout = calls.find(({ args }) => args.includes("checkout"));
		assert.strictEqual(checkout.env._NPD_GIT_USER_, undefined);
		assert.strictEqual(mirror.env._NPD_GIT_USER_, "user");
		assert.strictEqual(mirror.env._NPD_GIT_PASS_, "secret");
		// 凭据经 credential helper 提供, 且限定到原始 URL 的协议与主机
		assert.strictEqual(mirror.env.GIT_ASKPASS, "echo");
		assert.strictEqual(mirror.env._NPD_GIT_ORIGIN_, "https://example.invalid");
		assert.strictEqual(mirror.env.GIT_CONFIG_COUNT, "2");
		assert.strictEqual(mirror.env.GIT_CONFIG_KEY_1, "credential.helper");
		assert(mirror.env.GIT_CONFIG_VALUE_1, "credential helper is configured");
		assert(!mirror.env.GIT_CONFIG_VALUE_1.includes("secret"));
	});

	it("pull ref fetch: ls-remote, remote add 与 fetch 均剥离凭据", async () => {
		const calls = mockGit(`${sha}\trefs/pull/1/head\n`);
		await assert.rejects(
			runTransport("git+https://user:secret@example.invalid/a/b.git#pull/1"),
			/package\.json/
		);
		for (const { args, env } of calls) {
			assert(!args.join(" ").includes("secret"), `argv leaks credentials: ${args.join(" ")}`);
			if (env._NPD_GIT_PASS_) {
				assert(
					env.GIT_CONFIG_VALUE_1,
					`credential helper is configured: ${args.join(" ")}`
				);
				assert.strictEqual(env._NPD_GIT_ORIGIN_, "https://example.invalid");
			}
		}
		const lsRemote = calls.find(({ args }) => args.includes("ls-remote"));
		assert(lsRemote.args.includes("https://example.invalid/a/b.git"));
		const remoteAdd = calls.find(({ args }) => args.includes("remote"));
		assert(remoteAdd.args.includes("https://example.invalid/a/b.git"));
		assert.strictEqual(remoteAdd.env._NPD_GIT_USER_, "user");
		const fetch = calls.find(({ args }) => args.includes("fetch"));
		assert.strictEqual(fetch.env._NPD_GIT_PASS_, "secret");
	});

	it("submodule update 继承凭据与主机限定", async () => {
		const calls = mockGit(`${sha}\trefs/pull/1/head\n`);
		const exists = utils.exists;
		mm(utils, "exists", async p => (String(p).endsWith(".gitmodules") ? true : exists(p)));
		await assert.rejects(
			runTransport("git+https://user:secret@example.invalid/a/b.git#pull/1"),
			/package\.json/
		);
		const sub = calls.find(({ args }) => args.includes("submodule"));
		assert(sub, "submodule update is called");
		assert.strictEqual(sub.env._NPD_GIT_USER_, "user");
		assert.strictEqual(sub.env._NPD_GIT_PASS_, "secret");
		assert.strictEqual(sub.env._NPD_GIT_ORIGIN_, "https://example.invalid");
		assert.strictEqual(sub.env.GIT_ASKPASS, "echo");
	});

	for (const [protocol, host, matchingHosts] of [
		["https", "example.invalid", ["example.invalid", "example.invalid:443"]],
		["https", "example.invalid:443", ["example.invalid", "example.invalid:443"]],
		["http", "example.invalid:80", ["example.invalid", "example.invalid:80"]],
		["https", "example.invalid:8443", ["example.invalid:8443"]],
	]) {
		it(`git credential fill 限定凭据作用域: ${protocol}://${host}`, async () => {
			const calls = mockGit("");
			await assert.rejects(
				runTransport(`git+${protocol}://user:secret@${host}/a/b.git#${sha}`),
				/package\.json/
			);
			const mirror = calls.find(({ args }) => args.includes("--mirror"));
			const fill = (scheme, hostname) =>
				spawnSync("git", ["credential", "fill"], {
					env: {
						...mirror.env,
						GIT_ASKPASS: "",
						SSH_ASKPASS: "",
						GIT_TERMINAL_PROMPT: "0",
					},
					input: `url=${scheme}://${hostname}/a/b.git\n\n`,
					encoding: "utf8",
					timeout: 5000,
				});
			for (const matchingHost of matchingHosts) {
				const result = fill(protocol, matchingHost);
				assert.ifError(result.error);
				assert.strictEqual(result.status, 0, result.stderr);
				assert.match(result.stdout, /\nusername=user\npassword=secret\n/);
			}
			for (const [scheme, hostname] of [
				[protocol, "evil.example"],
				[protocol, "example.invalid:9443"],
				[protocol === "https" ? "http" : "https", host],
			]) {
				const result = fill(scheme, hostname);
				assert.ifError(result.error);
				assert.notStrictEqual(result.status, 0);
				assert.strictEqual(result.stdout, "");
			}
		});
	}

	it("retains the caller's scoped credential helper for Git HTTPS", async () => {
		const config = {
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CONFIG_GLOBAL: path.join(tmp, "empty-gitconfig"),
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "credential.https://example.invalid.helper",
			GIT_CONFIG_VALUE_0:
				"!f() { printf 'username=fixture-user\\npassword=fixture-secret\\n'; }; f",
		};
		for (const [key, value] of Object.entries(config)) mm(process.env, key, value);
		const calls = mockGit();
		await assert.rejects(run("git+https://example.invalid/a/b.git#" + sha), /package\.json/);
		const mirror = calls.find(({ args }) => args.includes("--mirror"));
		assert(mirror.args.includes("https://example.invalid/a/b.git"));
		assert(!mirror.args.some(arg => arg.includes("fixture-secret")));
		for (const [key, value] of Object.entries(config)) assert.equal(mirror.env[key], value);

		const fill = origin =>
			spawnSync("git", ["credential", "fill"], {
				env: { ...mirror.env, GIT_ASKPASS: "", SSH_ASKPASS: "", GIT_TERMINAL_PROMPT: "0" },
				input: "url=" + origin + "/a/b.git\n\n",
				encoding: "utf8",
				timeout: 5000,
			});
		const allowed = fill("https://example.invalid");
		assert.ifError(allowed.error);
		assert.equal(allowed.status, 0, allowed.stderr);
		assert(allowed.stdout.includes("password=fixture-secret"));
		for (const other of [
			"http://example.invalid",
			"https://outside.invalid",
			"https://example.invalid:9443",
		]) {
			const result = fill(other);
			assert.ifError(result.error);
			assert.notEqual(result.status, 0);
			assert.equal(result.stdout, "");
		}
	});

	it("retains the caller's GIT_SSH_COMMAND", async () => {
		const command = "ssh -i /example/deploy-key -o IdentitiesOnly=yes";
		mm(process.env, "GIT_SSH_COMMAND", command);
		const calls = mockGit();
		await assert.rejects(run("git+ssh://git@example.invalid/a/b.git#" + sha), /package\.json/);
		const mirror = calls.find(({ args }) => args.includes("--mirror"));
		assert.equal(mirror.env.GIT_SSH_COMMAND, command);
	});
});
