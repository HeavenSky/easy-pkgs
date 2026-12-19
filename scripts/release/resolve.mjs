// 将本次发布固定到目标提交, 不在此创建或移动标签.
import { output, run } from "./io.mjs";
import { resolveTarget } from "./plan.mjs";

const { target, sha, mode } = resolveTarget(process.env, tag =>
	run("git", ["rev-parse", "--verify", `refs/tags/${tag}^{commit}`])
);
output("sha", sha);
output("target", target);
output("mode", mode);
