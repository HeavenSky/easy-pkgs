# easy-ie8

**English** · [简体中文](./zh/README.md)

Fix ES3 syntax errors in ES5 scripts for IE8 without editing generated code by hand.

If your build still emits `item.default`, run easy-ie8 on the finished script. Unlike a search and replace, it distinguishes property access from text inside strings and comments. It stops before changing how a module exports a value unless you explicitly opt in.

```text
Input:  var item = {default: 1,}; item.default;
Output: var item = {"default": 1}; item["default"];
```

## Try the conversion

Run the example in your project with Node.js 24 and npm. You don't need to clone the repository. For other supported Node.js versions, see the [installation guide](./docs/guide.md#install-in-your-project).

1. Install easy-ie8 as a development dependency:

    ```sh
    npm install --save-dev easy-ie8
    ```

2. Print the converted script without creating a file:

    ```sh
    npx easy-ie8 -c 'var item = {default: 1,}; item.default;'
    ```

## Use it in your build

- Keep generated files intact. Read a file, pipe in a script or pass a string. The CLI writes to stdout by default, and `-o` refuses to overwrite an existing file.
- Keep diffs small. The converter quotes reserved property names, removes trailing commas and renames conflicting local variables where safe. It leaves unrelated text alone.
- Catch problems before shipping. The converter checks the result against ES3 syntax and reports where it stopped. You decide separately whether to rewrite a module marker or freeze a re-exported value.

## Check the result in IE8

**Passing the ES3 check does not guarantee runtime compatibility.** Start with a classic ES5 script: easy-ie8 neither transpiles modern JavaScript nor adds polyfills. Test the final script in IE8 with the polyfills your page needs.

## Next steps

[Convert files and streams, review export changes and use the Node.js API](./docs/guide.md) · [Changelog](./CHANGELOG.md)

## License

[MIT](./LICENSE)
