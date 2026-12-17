# easy-comb

[English](../README.md) · **简体中文**

npm 包页只显示英文版 README。

给 CSS、Less、SCSS 和 Sass 文件排序属性、统一代码风格，命令和配置文件沿用你熟悉的 csscomb。不必逐个文件手工调整，easy-comb 可以在整个项目应用同一套顺序和风格规则。

[![npm version](https://img.shields.io/npm/v/easy-comb.svg)](https://www.npmjs.com/package/easy-comb)
[![npm downloads](https://img.shields.io/npm/dm/easy-comb.svg)](https://www.npmjs.com/package/easy-comb)
[![license](https://img.shields.io/npm/l/easy-comb.svg)](../LICENSE)

## 看它把样式表改成什么样

使用内置配置时，`a { color: #ffffff; }` 会变成：

```text
a {
  color: #fff;
}
```

## 跑通第一次格式化

1. 在项目中安装 easy-comb（需要 Node.js `^16.17.0 || >=18.3.0`）：

    ```bash
    npm install easy-comb --save-dev
    ```

2. 从标准输入格式化样例，查看上面的结果：

    ```bash
    printf 'a { color: #ffffff; }\n' | npx csscomb -
    ```

要就地修复已有目录，运行 `npx csscomb src/styles`；只检查不修改则运行 `npx csscomb --lint src/styles`。把 `src/styles` 换成项目中已有的路径。

## 你能得到什么

- 沿用 CSScomb 命令和配置文件；破坏性变更见[迁移指南](docs/migrate-from-csscomb.md)。
- 按[内置顺序](docs/sort-order.md)排列标准属性、厂商前缀属性和自定义属性，也可以自定义顺序。
- 使用 JSON、JavaScript 或 TypeScript 配置，也可以从样式表[检测配置](docs/detect-config.md)。
- 在 [CI、提交前钩子或编辑器](docs/integrations.md)中检查文件，或使用带类型声明的 [Node.js API](docs/node-api.md)。
- 按[复现步骤](docs/contributing.md#运行官方测试集)，用 CSS、Sass 和 Less 官方测试集验证格式化结果。

## 什么时候该换别的工具

easy-comb 调整属性顺序和配置项控制的风格细节，不会重新排版整个文件或折行；需要统一的全文件排版时用 [Prettier](https://prettier.io)，想在 stylelint 中管理属性顺序时用 [stylelint-order](https://github.com/hudochenkov/stylelint-order)。文件有多个硬链接时，请通过标准输入传入内容，并把结果写到新文件。

## 继续阅读

- [使用指南](docs/README.md)，包括[安装](docs/install.md)、选项和接入方式。
- [从 CSScomb 4.3.0 迁移](docs/migrate-from-csscomb.md)和[更新日志](CHANGELOG.md)。
- [easy-gonz](../../easy-gonz/zh/README.md)，easy-comb 使用的解析器。

## 许可证

[MIT](../LICENSE)；fork 自 [@mishanga](https://github.com/mishanga) 与 [@tonyganch](https://github.com/tonyganch) 编写的 CSScomb，见[致谢](docs/contributing.md#致谢)。
