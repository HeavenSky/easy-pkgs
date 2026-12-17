# Choose option values

**English** · [简体中文](../zh/docs/options.md)

Set formatting rules in a [config file](configuration.md) using the option values described below.
Every option, its accepted values and its effect are documented in the doc comments of the [`Config`](../src/config.ts) type; those comments are written in Chinese. With [`defineConfig`](configuration.md#write-a-typed-config), your editor completes option names and flags invalid values.

## See every option at once

```bash
npx csscomb -d your.css
```

This prints each option easy-comb detects in `your.css` with its value; see [Generate a config from a stylesheet](detect-config.md).
The [built-in config](../src/config/default.ts) preserves the case of element names. Set `element-case` only for stylesheets whose element names match case-insensitively.

## How option values work

- **A config file replaces the built-in config.** Options it leaves unset are off unless a [template stylesheet](detect-config.md#fill-unset-options-from-a-template-stylesheet) supplies them.
- Set `false` for boolean switches such as `strip-spaces` and `unitless-zero` to turn them off. The same values work when you reconfigure an existing instance.
- An invalid value or an unknown option name triggers a `console.warn` warning and is ignored; the other options still apply.
- Whitespace options (the `space-*` options and `block-indent`) take a number, meaning that many spaces, or a string of spaces, tabs and newlines; after a newline, the indentation comes from `block-indent`.
- Options that only deal with braces or semicolons have no effect in indented `.sass` files; the `Config` documentation marks each of them.
- `sort-order` and `sort-order-fallback` are explained in [Sort properties](sort-order.md).
