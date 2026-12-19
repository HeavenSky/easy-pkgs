// 将指定提交的打包产物交给独立的发布任务.
import { resolve } from "node:path";
import { pack } from "./pack.mjs";
pack(resolve("source"), JSON.parse(process.env.PLAN), resolve("bundle"));
