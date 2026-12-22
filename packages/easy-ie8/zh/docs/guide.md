# 为 IE8 准备 ES5 脚本

[English](../../docs/guide.md) · **简体中文**

准备好 Node.js 和 ES5 脚本后，按下面的步骤生成一份供 IE8 使用的文件，并检查转换是否改变了模块导出行为。想先试一段字符串，见[快速开始](../README.md#试着转换一段脚本)。

## 在项目里安装

在构建脚本的项目中，把 easy-ie8 装为开发依赖。命令行和库都支持 Node.js 14.x（至少 14.19.3）以及 Node.js 16 和更高版本。

1. 按[快速开始](../README.md#试着转换一段脚本)从 npm 安装。要试用未发布的改动，先把 easy-pkgs 仓库放在与项目同级的目录，再到项目目录里改用下面的命令安装：

    ```sh
    npm install --save-dev --install-links ../easy-pkgs/packages/easy-ie8
    ```

2. 确认终端能显示命令用法。帮助和诊断信息均为中文。

    ```sh
    npx easy-ie8 --help
    ```

## 转换脚本

用 `-o` 创建或覆盖普通文件。脚本通过 ES3 语法检查后，转换器先把结果完整写入同目录的临时文件，再替换目标文件。命令行、`convert` 和 `createTransform` 接受不超过 8 MiB 的 UTF-8 脚本，不下载也不执行输入的代码。

1. 确认项目里没有同名的 `vendor.js` 后，创建示例文件：

    ```sh
    printf '%s\n' 'window.default = 1;' > vendor.js
    ```

2. 转换后，打开新文件 `vendor.ie8.js`，应能看到 `window["default"] = 1;`。

    ```sh
    npx easy-ie8 vendor.js -o vendor.ie8.js
    ```

3. 把原文件通过管道传给命令行，标准输出应显示相同结果：

    ```sh
    cat vendor.js | npx easy-ie8
    ```

每次只选一种输入：本地路径、标准输入（管道中可省略 `-`），或用 `-c` / `--code` 传入源码字符串。诊断信息写到标准错误。不要把标准输出重定向回输入文件，命令行解释器可能在转换开始前就清空原文件。

用 `npx easy-ie8 vendor.js -o vendor.js` 原地转换。要保留原文件，请另选输出路径。输出文件不能是符号链接。

看到 `需要已转成 ES5 的脚本`，请按提示的行列号检查语法，或先把代码转成 ES5。

请在压缩后运行 easy-ie8。IE8 可能把 `var helper = function e() {};` 中的函数名当成外层声明，遮蔽同名的导出参数 `e`。转换器会自动隔离有冲突的函数名和顶层具名函数表达式，无需额外开关。

如果 `catch` 参数与所在作用域的变量或代码引用的外层名字冲突，easy-ie8 会同时重命名该参数和对它的引用。如果受 `eval` 等影响，转换器无法安全区分这些名字，请在源码中给异常参数换一个不重复的名字，再重新构建。

## 判断能否改写导出

不确定能否接受行为变化时，两个开关都不要开。工具识别出需要授权才能改写的 `Object.defineProperty` 导出时，会停止转换并提示对应的开关。

- `--module-marker` 把简单的 `__esModule` 标记改成赋值。属性可能变得可枚举、可写、可配置。请检查遍历属性时的结果和默认导入。
- `--snapshot` 把简单的重新导出 getter 改成初始化时读取一次属性。之后原值再变，导出值也不会跟着更新。有循环依赖或值会变化时，不要使用。

例如，下面的命令会输出 `exports["name"] = dep["name"];`：

```sh
npx easy-ie8 --snapshot -c 'Object.defineProperty(exports, "name", {enumerable: true, get: function () { return dep.name; }});'
```

两个开关互相独立。工具会跟踪指向不变的局部别名和能追溯的函数调用。遇到动态 getter，或同一参数有时接收导出对象、有时接收普通对象时，工具仍可能拒绝改写。请检查警告中提到的属性定义，工具会保留这些代码，它们在 IE8 中仍可能出错。

## 在 Node.js 中转换

用 `transform` 同步转换字符串，或用 `convert` 异步读取本地路径、可读流或 `{ code }`。在 CommonJS 中可用 `const { transform } = require("easy-ie8")`。把下面的例子分别保存为 ES 模块（`.mjs`）。

```js
import { convert, isReserved, transform } from "easy-ie8";

console.log(isReserved("default")); // true
console.log(transform("obj.default;")); // obj["default"];
console.log(await convert({ code: "obj.class;" })); // obj["class"];
```

给 `convert` 传入 `output`，就能像使用 `-o` 一样创建或覆盖文件，同时拿到转换后的字符串。JavaScript 选项 `moduleMarker` 和 `snapshot` 分别对应两个命令行开关，默认都是 `false`。用 `onWarning` 接收每条警告的行号、列号和消息。

```js
import { convert } from "easy-ie8";

await convert("vendor.js", {
	output: "vendor.node.js",
	moduleMarker: false,
	snapshot: false,
	onWarning: console.warn,
});
```

在 Node.js 管道里，每个脚本单独创建一个转换流。转换流收齐整个脚本并检查完毕后才输出，目标流由调用方指定。

```js
import { pipeline } from "node:stream";
import { promisify } from "node:util";
import { createTransform } from "easy-ie8";

const run = promisify(pipeline);
await run(process.stdin, createTransform({ onWarning: console.warn }), process.stdout);
```

## 验证最终产物

检查实际交付的文件，尤其是转换后还要压缩的脚本。

1. 如果使用 `uglify-es@3.3.9`，设置 `ie8: true`、`compress.properties: false` 和 `output.keep_quoted_props: true`，确认压缩后保留字属性名仍有引号。
2. 在原生 IE8 中先加载所需的 polyfill，再加载最终脚本，检查默认导入、命名导入、页面渲染和交互。
