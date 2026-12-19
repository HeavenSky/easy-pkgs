// 统一限定发布命令的工作目录、超时与外部查询失败语义.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, appendFileSync } from "node:fs";
export function run(cmd, args, opts = {}) {
	return execFileSync(cmd, args, {
		encoding: "utf8",
		timeout: 120000,
		stdio: ["ignore", "pipe", "inherit"],
		...opts,
	})?.trim();
}
export function output(key, value) {
	if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}
export function digest(file) {
	return "sha256:" + createHash("sha256").update(readFileSync(file)).digest("hex");
}
export async function json(url, { missing = false, ...options } = {}) {
	const res = await fetch(url, { ...options, signal: AbortSignal.timeout(30000) });
	if (res.status === 404 && missing) return null;
	if (!res.ok) throw Error(`${url}: HTTP ${res.status}`);
	const data = await res.json();
	if (data === null) throw Error(`${url}: 响应为空`);
	return data;
}
export function github(path, options = {}) {
	return json(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${path}`, {
		headers: {
			Authorization: `Bearer ${process.env.GH_TOKEN}`,
			"Content-Type": "application/json",
		},
		...options,
	});
}
