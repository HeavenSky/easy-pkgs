# easy-comb

**English** · [简体中文](./zh/README.md)

Sort properties and unify the code style of CSS, Less, SCSS and Sass files, with the csscomb command and config files you already use. Unlike formatting each file by hand, easy-comb applies the same ordering and style rules across a project.

[![npm version](https://img.shields.io/npm/v/easy-comb.svg)](https://www.npmjs.com/package/easy-comb)
[![npm downloads](https://img.shields.io/npm/dm/easy-comb.svg)](https://www.npmjs.com/package/easy-comb)
[![license](https://img.shields.io/npm/l/easy-comb.svg)](./LICENSE)

## See what it does to a stylesheet

With the built-in config, `a { color: #ffffff; }` becomes:

```text
a {
  color: #fff;
}
```

## Format your first stylesheets

1. Install easy-comb in a project (Node.js `^14.19.3 || >=16.0.0`):

    ```bash
    npm install easy-comb --save-dev
    ```

2. Format a sample from standard input and see the result above:

    ```bash
    printf 'a { color: #ffffff; }\n' | npx csscomb -
    ```

To fix an existing directory in place, run `npx csscomb src/styles`; use `npx csscomb --lint src/styles` to check without changing files. Replace `src/styles` with a path in your project.

## What you get

- Keep your CSScomb command and config files; check the [migration guide](docs/migrate-from-csscomb.md) for breaking changes.
- Sort standard, vendor-prefixed and custom properties with the [built-in order](docs/sort-order.md), or define your own.
- Format with JSON, JavaScript or TypeScript config, or [detect a config](docs/detect-config.md) from a stylesheet.
- Check files in [CI, a commit hook or an editor](docs/integrations.md), or use the typed [Node.js API](docs/node-api.md).
- Test formatting against official CSS, Sass and Less suites using the [reproduction steps](docs/contributing.md#run-the-official-test-suites).

## Know when to use something else

easy-comb changes property order and configured style details, but does not reprint or wrap whole files; use [Prettier](https://prettier.io) for a canonical full-file layout, or [stylelint-order](https://github.com/hudochenkov/stylelint-order) to manage order within stylelint. For files with multiple hard links, pass contents on stdin and write the result to a new file.

## Learn more

- [Guide](docs/README.md), including [installation](docs/install.md), options and integrations.
- [Switch from CSScomb 4.3.0](docs/migrate-from-csscomb.md) and [CHANGELOG](./CHANGELOG.md).
- [easy-gonz](../easy-gonz/README.md), the parser easy-comb uses.

## License

[MIT](./LICENSE); a fork of CSScomb by [@mishanga](https://github.com/mishanga) and [@tonyganch](https://github.com/tonyganch), see [credits](docs/contributing.md#credits).
