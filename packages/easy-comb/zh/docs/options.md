# 选项取值

[English](../../docs/options.md) · **简体中文**

在[配置文件](configuration.md)中使用以下选项取值来设置格式规则。
每个选项接受哪些值、有什么效果，都写在 [`Config`](../../src/config.ts) 类型的注释里；用 [`defineConfig`](configuration.md#编写带类型的配置) 时，编辑器悬停就能看到这些说明，并在取值非法时报错。

## 一次看全所有选项

```bash
npx csscomb -d your.css
```

这条命令打印 easy-comb 从 `your.css` 中检测到的每个选项及其取值；见[从样式表生成配置](detect-config.md)。
[内置配置](../../src/config/default.ts)保留元素名的大小写。样式表中的元素名匹配不区分大小写时，可设置 `element-case`。

## 选项取值规则

- **配置文件会替代内置配置。** 未设置的选项不生效，除非由[模板样式表](detect-config.md#用-template-补齐未设置的选项)补齐。
- 将 `strip-spaces`、`unitless-zero` 等布尔开关设为 `false` 即可关闭。为现有实例重新配置时也可以使用这些值。
- 非法取值或未知选项名会触发 `console.warn` 警告并被忽略，其余选项照常生效。
- 空白类选项（各个 `space-*` 选项和 `block-indent`）接受数字，表示若干个空格；也接受由空格、tab 和换行组成的字符串。换行之后的缩进由 `block-indent` 决定。
- 只涉及花括号或分号的选项对缩进语法的 `.sass` 文件无效；`Config` 的注释里逐个标出了这些选项。
- `sort-order` 和 `sort-order-fallback` 见[属性排序](sort-order.md)。
