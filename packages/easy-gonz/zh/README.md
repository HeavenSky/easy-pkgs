# easy-gonz

[English](../README.md) · **简体中文**

npm 包页只显示英文版 README。

把 CSS、Less、SCSS 和缩进 Sass 解析成同一种可编辑的语法树，改完后未修改的字节原样输出。格式化工具、lint 工具和 codemod 可以用同一套节点处理四种语法的选择器和值，不必分别接入解析器。

[![npm version](https://img.shields.io/npm/v/easy-gonz.svg)](https://www.npmjs.com/package/easy-gonz)
[![npm downloads](https://img.shields.io/npm/dm/easy-gonz.svg)](https://www.npmjs.com/package/easy-gonz)
[![license](https://img.shields.io/npm/l/easy-gonz.svg)](../MIT-LICENSE.txt)

## 改一个变量名，其余原样保留

安装后运行下面的脚本，改掉两个 SCSS 变量，其余部分不重新排版：

```js
const g = require("easy-gonz");
const src = "$w: 2; .card { width: $w; }";
const tree = g.parse(src, { syntax: "scss" });
tree.traverseByType("variable", node => {
	const name = node.first("ident");
	if (name.content === "w") name.content = "width";
});
console.log(tree.toString());
```

输出：

```text
$width: 2; .card { width: $width; }
```

## 开始使用

1. 安装包（需要 Node.js 6 或更高版本）：

    ```bash
    npm install easy-gonz
    ```

2. 打印一条 CSS 规则的语法树，第一行是 `-> stylesheet`：

    ```bash
    printf 'a { color: red }' | npx gonzales -s css --simple -
    ```

## 在逐字保留的语法树上构建工具

- 改写时保留排版：往返解析保留注释、空白和行尾，见[官方测试集检查](docs/development.md#运行官方测试集)。
- 用一套节点遍历四种语法的选择器、值、函数参数和插值，见[节点类型](docs/node-types.md)。
- 解析 Sass 模块、CSS 嵌套和 Less guard 等现代语法。
- CSS 和 Less 的非法语句变成 `raw` 节点，处理可以继续；非法 SCSS 和缩进 Sass 通常仍会报错。
- 沿用 gonzales-pe 4.3.0 的 API 和 CLI；语法树有变化的地方见[迁移指南](docs/migrate-from-gonzales-pe.md)。

## 判断何时该换用其他解析器

需要 postcss 插件生态、又用不到缩进 Sass 时，选 postcss 加 postcss-scss 或 postcss-less。如果需要容错解析非法 SCSS 或缩进 Sass，easy-gonz 不适合。

## 延伸阅读

- [文档索引](docs/README.md)，包括 [API 参考](docs/api.md)和[迁移指南](docs/migrate-from-gonzales-pe.md)。
- [开发与测试](docs/development.md)，包括[已发布的测试集对比](docs/development.md#已发布的测试集对比)。
- [更新日志](CHANGELOG.md)和 [issues](https://github.com/HeavenSky/easy-pkgs/issues)。
- [easy-comb](../../easy-comb/zh/README.md) 是基于 easy-gonz 的 CSScomb fork。

## 许可证

[MIT](../MIT-LICENSE.txt)；fork 自 Tony Ganch 的 [Gonzales PE](https://github.com/tonyganch/gonzales-pe)，它的 [playground](https://tonyganch.io/gonzales-pe/) 运行的是原版解析器。
