# easy-ie8

[English](../README.md) · **简体中文**

把 ES5 脚本中不符合 ES3 语法的写法改成 IE8 能解析的形式，不用每次构建后手改产物。

如果构建结果里还有 `item.default`，就把生成的脚本交给 easy-ie8。它能区分属性访问和字符串、注释里的同名文本，避免全文替换时误改。遇到会改变模块导出行为的写法，默认停止转换并提示原因。

```text
输入：var item = {default: 1,}; item.default;
输出：var item = {"default": 1}; item["default"];
```

## 试着转换一段脚本

在项目目录里用 Node.js 24 和 npm 运行上面的例子，不用克隆仓库。其他可用的 Node.js 版本见[安装指南](./docs/guide.md#在项目里安装)。

1. 把 easy-ie8 安装为开发依赖：

    ```sh
    npm install --save-dev easy-ie8
    ```

2. 在终端查看转换结果，不写入文件：

    ```sh
    npx easy-ie8 -c 'var item = {default: 1,}; item.default;'
    ```

## 接入构建流程

- 从文件、管道或字符串读取脚本。命令行默认把结果写到标准输出。指定 `-o` 后，转换器会在 ES3 检查通过后创建或覆盖文件。
- 缩小代码差异。工具会给保留字属性名加引号、删除尾逗号，并在安全时重命名冲突的局部变量。无关文本保持原样。
- 在交付前发现问题。工具按 ES3 语法检查结果，失败时指出位置。是否改写模块标记、是否把重新导出的值固定为初始值，由你分别决定。

## 在 IE8 中验证结果

**通过 ES3 语法检查不代表能在 IE8 中正常运行**。请先准备好 ES5 普通脚本，easy-ie8 不会把现代 JavaScript 降级为 ES5，也不注入 polyfill。在 IE8 中先加载页面所需的 polyfill，再测试最终脚本。

## 继续阅读

[转换文件和流、判断能否改写导出、使用 Node.js API](./docs/guide.md) · [更新日志](./CHANGELOG.md)

包页与市场页只显示英文版。

## 许可证

[MIT](../LICENSE)
