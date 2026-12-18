// CommonJS 入口返回整个导出对象, 复用 ESM 声明以保持 .default 和具名导出的类型一致.
import type * as API from "./dist/csscomb.js" with { "resolution-mode": "import" };

declare const csscomb: typeof API;
export = csscomb;
