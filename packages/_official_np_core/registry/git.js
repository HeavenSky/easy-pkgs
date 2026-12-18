// 共享 Git 版本解析、认证隔离和带超时的拉取, 构建留给各布局执行.
"use strict";
const path = require("node:path");
const semver = require("semver");

// 只对这些主机浅克隆: 其他主机(例如 GHE)不一定支持, 浅拉取失败比完整拉取更慢
const SHALLOW_HOSTS = new Set([
	"github.com",
	"gist.github.com",
	"gitlab.com",
	"bitbucket.com",
	"bitbucket.org",
]);
const GIT_SHORT_TIMEOUT = 2 * 60 * 1000;
const GIT_FETCH_TIMEOUT = 10 * 60 * 1000;
const GIT_RETRY_DELAYS = [1000, 10000];
const FULL_SHA_RE = /^[a-f0-9]{40}$/;
const CONNECTION_ERROR_RE = new RegExp(
	[
		"remote error: Internal Server Error",
		"The remote end hung up unexpectedly",
		"Connection timed out",
		"Operation timed out",
		"Failed to connect to .* Timed out",
		"Connection reset by peer",
		"SSL_ERROR_SYSCALL",
		"The requested URL returned error: 503",
	].join("|")
);
const PATHSPEC_ERROR_RE = /pathspec .* did not match any file\(s\) known to git/;
module.exports = (utils, prefix) => {
	// URL 中的 userinfo 只经环境变量交给 credential helper, 不进 git 子进程的 argv(ps 可见)
	const GIT_USER_ENV = `_${prefix}_GIT_USER_`;
	const GIT_PASS_ENV = `_${prefix}_GIT_PASS_`;
	const GIT_ORIGIN_ENV = `_${prefix}_GIT_ORIGIN_`;
	// 凭据 helper: 认证目标的协议与主机和原始 URL 一致时才返回凭据, 其他主机(例: 子模块所在主机)
	// 继承该 helper 也取不到凭据; git 经 sh -c 调用, 脚本内避免 $ 与反引号等 sh 展开字符
	const GIT_CREDENTIAL_HELPER =
		`!node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{` +
		`const kv={};for(const line of d.split('\\n')){const i=line.indexOf('=');if(i>0)kv[line.slice(0,i)]=line.slice(i+1);}` +
		`let origin;try{origin=new URL(kv.protocol+'://'+kv.host).origin}catch{return;}` +
		`if(origin===process.env.${GIT_ORIGIN_ENV}){` +
		`process.stdout.write('username='+(process.env.${GIT_USER_ENV}||'')+'\\npassword='+(process.env.${GIT_PASS_ENV}||'')+'\\n')}})"`;

	// 分离 https URL 中的 userinfo, 返回剥离后的 URL 与明文用户名/密码; 无 userinfo 时返回 null
	function splitAuth(url) {
		const match = /^(https?:\/\/)([^/@]+)@(.*)$/.exec(url);
		if (!match) return null;
		const userinfo = match[2];
		const sep = userinfo.indexOf(":");
		const decode = value => {
			try {
				return decodeURIComponent(value);
			} catch {
				return value;
			}
		};
		return {
			url: match[1] + match[3],
			user: decode(sep === -1 ? userinfo : userinfo.slice(0, sep)),
			password: decode(sep === -1 ? "" : userinfo.slice(sep + 1)),
		};
	}

	// 托管仓库先走 https(公开仓库免密, 带 auth 时只能走 https), 失败再回退 ssh 以支持私有仓库
	async function cloneSpec(spec, dir) {
		const hosted = spec.hosted;
		if (!hosted) {
			return await cloneRepo(spec.fetchSpec, spec, dir);
		}
		try {
			return await cloneRepo(hosted.https({ noCommittish: true }), spec, dir);
		} catch (err) {
			const ssh = hosted.sshurl && hosted.sshurl({ noCommittish: true });
			if (err.code === "EGITPATHSPEC" || err.code === "ETARGET" || !ssh || hosted.auth) {
				throw err;
			}
			return await cloneRepo(ssh, spec, dir);
		}
	}

	// 检出到 spec 指定的提交, 返回完整 commit sha
	async function cloneRepo(repo, spec, dir) {
		// 带凭据的 URL 先剥离, 后续对同一仓库的网络调用都经 credential helper 认证, 见 git()
		const stripped = splitAuth(repo);
		const auth = stripped && {
			user: stripped.user,
			password: stripped.password,
			origin: originOf(stripped.url),
		};
		if (stripped) repo = stripped.url;
		await utils.rimraf(dir);
		await utils.mkdirp(dir);
		const ref = spec.gitCommittish || "HEAD";
		// 完整 sha(含 np-lock.json 锁定的 commit)不需要 ls-remote, 直接按 sha 拉取
		const revs = FULL_SHA_RE.test(ref) ? null : await lsRemote(repo, auth);
		const revDoc = revs && pickRev(revs, spec);
		const shallow = SHALLOW_HOSTS.has(hostOf(repo));
		if (!revDoc) {
			// HEAD~3, 缩写 sha 等未公布的 ref 只能完整克隆; 完整 sha 在支持按 sha 拉取的主机上先尝试浅拉取
			if (shallow && FULL_SHA_RE.test(ref)) {
				try {
					await fetchCommit(repo, ref, dir, true, ref, auth);
					return await headSha(dir);
				} catch {
					await utils.rimraf(dir);
					await utils.mkdirp(dir);
				}
			}
			await git(
				["clone", "--mirror", "-q", repo, path.join(dir, ".git")],
				dir,
				GIT_FETCH_TIMEOUT,
				auth
			);
			await git(["init"], dir, GIT_SHORT_TIMEOUT);
			await git(["checkout", ref], dir, GIT_SHORT_TIMEOUT);
			await updateSubmodules(dir, auth);
		} else if (revs.refs.HEAD && revDoc.sha === revs.refs.HEAD.sha) {
			await git(
				["clone", repo, dir, "--recurse-submodules", ...(shallow ? ["--depth=1"] : [])],
				dir,
				GIT_FETCH_TIMEOUT,
				auth
			);
		} else if (revDoc.type === "tag" || revDoc.type === "branch") {
			await git(
				[
					"clone",
					"-b",
					revDoc.ref,
					repo,
					dir,
					"--recurse-submodules",
					...(shallow ? ["--depth=1"] : []),
				],
				dir,
				GIT_FETCH_TIMEOUT,
				auth
			);
		} else {
			await fetchCommit(repo, revDoc.rawRef, dir, shallow, revDoc.sha, auth);
		}
		return await headSha(dir);
	}

	async function fetchCommit(repo, ref, dir, shallow, sha = ref, auth) {
		await git(["init"], dir, GIT_SHORT_TIMEOUT);
		await git(["remote", "add", "origin", repo], dir, GIT_SHORT_TIMEOUT, auth);
		await git(
			["fetch", "origin", ref, ...(shallow ? ["--depth=1"] : [])],
			dir,
			GIT_FETCH_TIMEOUT,
			auth
		);
		await git(["checkout", sha], dir, GIT_SHORT_TIMEOUT);
		await updateSubmodules(dir, auth);
	}

	// 子模块 URL 可能是相对地址, 认证上下文与其保持一致; 绝对地址指向其他主机时凭据会被 helper 拦下
	async function updateSubmodules(dir, auth) {
		if (await utils.exists(path.join(dir, ".gitmodules"))) {
			await git(
				["submodule", "update", "-q", "--init", "--recursive"],
				dir,
				GIT_FETCH_TIMEOUT,
				auth
			);
		}
	}

	async function headSha(dir) {
		const { stdout } = await git(["rev-parse", "--revs-only", "HEAD"], dir, GIT_SHORT_TIMEOUT);
		return stdout.trim();
	}

	function hostOf(repo) {
		try {
			return new URL(repo).host;
		} catch {
			return "";
		}
	}

	// 原始 URL 的协议与主机(不含默认端口), 供 credential helper 判定认证目标
	function originOf(url) {
		try {
			return new URL(url).origin;
		} catch {
			return "";
		}
	}

	// 按 #semver:<range>, #<committish> 或远端 HEAD 选出要检出的 ref, 找不到时返回 null
	function pickRev(revs, spec) {
		if (spec.gitRange) {
			const range = spec.gitRange;
			if (revs.latest && semver.satisfies(revs.latest, range, { loose: true })) {
				return revs.versions[revs.latest];
			}
			const version = semver.maxSatisfying(Object.keys(revs.versions), range, {
				loose: true,
			});
			if (!version) {
				const err = new Error(`No matching version found for semver:${range}`);
				err.code = "ETARGET";
				throw err;
			}
			return revs.versions[version];
		}
		const ref = spec.gitCommittish;
		if (!ref) {
			return revs.refs.HEAD;
		}
		if (revs.refs[ref]) {
			return revs.refs[ref];
		}
		if (revs.shas[ref]) {
			return revs.refs[revs.shas[ref][0]];
		}
		return null;
	}

	// 把 git ls-remote 的输出整理成 refs, 按 sha 反查的 refs, 以及从 tag 名解析出的版本
	// 同一仓库在一次安装中可能被多个依赖引用, 结果按仓库地址缓存到进程结束; 失败不缓存, 下次引用时重试
	const lsRemoteCache = new Map();
	function lsRemote(repo, auth) {
		if (!lsRemoteCache.has(repo)) {
			const pending = _lsRemote(repo, auth);
			lsRemoteCache.set(repo, pending);
			pending.catch(() => lsRemoteCache.delete(repo));
		}
		return lsRemoteCache.get(repo);
	}

	async function _lsRemote(repo, auth) {
		const { stdout } = await git(["ls-remote", repo], undefined, GIT_SHORT_TIMEOUT, auth);
		const revs = { versions: {}, latest: null, refs: {}, shas: {} };
		for (const line of stdout.trim().split("\n")) {
			const doc = lineToRevDoc(line);
			if (!doc) continue;
			revs.refs[doc.ref] = doc;
			revs.refs[doc.rawRef] = doc;
			if (doc.type === "tag") {
				// tag 名常见 release-v1.2.3 这种形式, 只取末尾的版本号
				const match =
					!doc.ref.endsWith("^{}") && doc.ref.match(/v?(\d+\.\d+\.\d+(?:[-+].+)?)$/);
				if (match && semver.valid(match[1], true)) {
					revs.versions[semver.clean(match[1], true)] = doc;
				}
			}
		}
		// 附注 tag 的 sha 指向 tag 对象, 要换成 ^{} 行给出的提交 sha, 否则按 sha 检出会失败
		for (const ref of Object.keys(revs.refs)) {
			if (!ref.endsWith("^{}")) continue;
			const unpeeled = revs.refs[ref.slice(0, -3)];
			if (unpeeled) {
				unpeeled.sha = revs.refs[ref].sha;
				delete revs.refs[ref];
			}
		}
		for (const ref of Object.keys(revs.refs)) {
			const { sha } = revs.refs[ref];
			(revs.shas[sha] = revs.shas[sha] || []).push(ref);
		}
		// 有 latest 分支时以它指向的版本为 latest, 否则取 HEAD 指向的版本
		const latestSha = (revs.refs.latest || revs.refs.HEAD || {}).sha;
		for (const version of Object.keys(revs.versions)) {
			if (revs.versions[version].sha === latestSha) {
				revs.latest = version;
			}
		}
		return revs;
	}

	function lineToRevDoc(line) {
		const split = line.trim().split(/\s+/, 2);
		if (split.length < 2) {
			return null;
		}
		const [sha, rawRef] = split;
		if (rawRef.startsWith("refs/tags/")) {
			return { sha, ref: rawRef.slice("refs/tags/".length), rawRef, type: "tag" };
		}
		if (rawRef.startsWith("refs/heads/")) {
			return { sha, ref: rawRef.slice("refs/heads/".length), rawRef, type: "branch" };
		}
		if (rawRef.startsWith("refs/pull/")) {
			// #pull/123 安装 PR 的 head, #pull/123/merge 安装合并结果
			return {
				sha,
				ref: rawRef.slice("refs/".length).replace(/\/head$/, ""),
				rawRef,
				type: "pull",
			};
		}
		if (rawRef === "HEAD") {
			return { sha, ref: "HEAD", rawRef, type: "head" };
		}
		return { sha, ref: rawRef, rawRef, type: "other" };
	}

	// 与 pacote 一致: 托管仓库无 https auth 时记为 git+ssh 地址, 其他仓库沿用原始地址
	function resolvedUrl(spec, sha) {
		const hosted = spec.hosted;
		if (!hosted) {
			return `${spec.rawSpec.replace(/#.*$/, "")}#${sha}`;
		}
		const opts = { noCommittish: true };
		const url =
			hosted.sshurl && !(hosted.https && hosted.auth)
				? hosted.sshurl(opts)
				: hosted.https(opts);
		return `git+${url}#${sha}`.replace(/^(git\+)+/, "git+");
	}

	async function git(args, cwd, timeout, auth) {
		// 未配置凭据时 git 会等待终端输入, 没有 tty 的子进程会一直挂起到超时;
		// 禁用交互式 askpass; SSH 命令保留调用方配置的私钥与代理参数
		const env = {
			...process.env,
			GIT_ASKPASS: "echo",
			GIT_SSH_COMMAND:
				process.env.GIT_SSH_COMMAND ?? "ssh -oStrictHostKeyChecking=accept-new",
		};
		// argv 中带 userinfo 的 URL 剥离成无凭据地址; 凭据经环境变量与 credential helper 提供给 git
		let origin = auth && auth.origin;
		const stripped = args.map(arg => {
			const s = splitAuth(arg);
			if (!s) return arg;
			auth = auth || { user: s.user, password: s.password };
			origin = origin || originOf(s.url);
			return s.url;
		});
		const prefix = ["--no-replace-objects"];
		if (process.platform === "win32") {
			prefix.push("-c", "core.longpaths=true");
		}
		if (auth) {
			env[GIT_USER_ENV] = auth.user;
			env[GIT_PASS_ENV] = auth.password;
			env[GIT_ORIGIN_ENV] = origin;
			// credential 配置走 GIT_CONFIG_* 环境变量, 不进 argv 也不改变参数形状; 先用空 helper
			// 清掉全局与仓库配置的 helper, 保证凭据只来自这里
			env.GIT_CONFIG_COUNT = "2";
			env.GIT_CONFIG_KEY_0 = "credential.helper";
			env.GIT_CONFIG_VALUE_0 = "";
			env.GIT_CONFIG_KEY_1 = "credential.helper";
			env.GIT_CONFIG_VALUE_1 = GIT_CREDENTIAL_HELPER;
		}
		for (let attempt = 0; ; attempt++) {
			try {
				return await utils.spawnWithTimeout("git", [...prefix, ...stripped], {
					cwd,
					env,
					timeout,
					name: `git ${args[0]}`,
				});
			} catch (err) {
				const stderr = err.stderr || "";
				if (PATHSPEC_ERROR_RE.test(stderr)) {
					err.message = "The git reference could not be found";
					err.code = "EGITPATHSPEC";
				} else if (CONNECTION_ERROR_RE.test(stderr)) {
					err.message = "A git connection error occurred";
					if (attempt < GIT_RETRY_DELAYS.length) {
						await utils.sleep(GIT_RETRY_DELAYS[attempt]);
						continue;
					}
				}
				throw err;
			}
		}
	}

	return { cloneSpec, resolvedUrl };
};
