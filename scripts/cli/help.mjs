// 从当前入口的文件头读取帮助, 在任何仓库或网络操作前退出.
import { readFileSync } from "node:fs";

export function showHelp(required = false) {
	const args = process.argv.slice(2);
	if (args.length === 1 && ["-h", "--help"].includes(args[0])) {
		process.exitCode = 0;
	} else if (required && !args.length) {
		process.exitCode = 2;
	} else return;
	const header = readFileSync(process.argv[1], "utf8").match(/^(?:\/\/[^\n]*\n)+/)[0];
	process.stdout.write(header.replace(/^\/\/ ?/gm, ""));
	process.exit(process.exitCode);
}
