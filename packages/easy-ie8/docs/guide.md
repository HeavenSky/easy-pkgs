# Prepare an ES5 script for IE8

**English** · [简体中文](../zh/docs/guide.md)

With Node.js and an ES5 script, you can produce a separate file for IE8 and check whether the conversion changes any exports. To try a string first, see the [quick start](../README.md#try-the-conversion).

## Install in your project

Install easy-ie8 as a development dependency in the project that builds the script. The CLI and library run on Node.js 14.19.3 or later in the 14.x line, or Node.js 16 and newer.

1. Install from npm as shown in the [quick start](../README.md#try-the-conversion). To test an unreleased change instead, run this command from your project with the easy-pkgs checkout in a sibling directory:

    ```sh
    npm install --save-dev --install-links ../easy-pkgs/packages/easy-ie8
    ```

2. Check that the CLI prints its usage. Help and diagnostics are in Chinese.

    ```sh
    npx easy-ie8 --help
    ```

## Convert a script

Use `-o` to create or overwrite a regular file. The converter checks the script against ES3 and writes the complete result to a temporary file in the same directory before replacing the destination. The CLI, `convert` and `createTransform` accept UTF-8 scripts up to 8 MiB. They do not download or execute the input.

1. In your project, create a sample file. Make sure you don't already have a file named `vendor.js`:

    ```sh
    printf '%s\n' 'window.default = 1;' > vendor.js
    ```

2. Convert it to `vendor.ie8.js`. The new file contains `window["default"] = 1;`.

    ```sh
    npx easy-ie8 vendor.js -o vendor.ie8.js
    ```

3. To see the same result on stdout, pipe the original file into the CLI:

    ```sh
    cat vendor.js | npx easy-ie8
    ```

Choose one input: a local path, stdin (`-` is optional in a pipe), or literal source with `-c` / `--code`. Diagnostics go to stderr. Never redirect stdout back to the input file: your shell can truncate it before the converter starts.

To convert in place, run `npx easy-ie8 vendor.js -o vendor.js`. To keep the original, use a separate output path. The converter rejects symbolic links as output files.

If you see `需要已转成 ES5 的脚本`, check the reported line and column and fix the syntax or transpile to ES5 first.

Run easy-ie8 after minification. IE8 can treat the name in `var helper = function e() {};` as a declaration in the surrounding scope and hide an export parameter named `e`. The converter automatically isolates conflicting names and top-level named function expressions. No switch is required.

When a `catch` parameter conflicts with a surrounding binding or a name read from an outer scope, easy-ie8 renames the parameter and its references together. If the converter cannot safely separate the bindings, for example because of `eval`, give the parameter a unique name in the source and rebuild.

## Review export changes

Leave both switches off unless you can accept the change in behavior. When the converter stops at a recognized `Object.defineProperty` export, the error names the relevant switch.

- `--module-marker` turns a simple `__esModule` marker into an assignment. The property can become enumerable, writable and configurable. Check key enumeration and default imports.
- `--snapshot` replaces a simple re-export getter with one property read at initialization. Later changes no longer propagate. Avoid this for circular dependencies or values that change.

For example, this command prints `exports["name"] = dep["name"];`:

```sh
npx easy-ie8 --snapshot -c 'Object.defineProperty(exports, "name", {enumerable: true, get: function () { return dep.name; }});'
```

The switches are independent. The converter follows stable local aliases and calls it can trace, but may still reject dynamic getters or targets used as both exports and ordinary objects. Review warnings about property definitions left intact: they may still fail in IE8.

## Convert from Node.js

Use `transform` for a synchronous string result, or `convert` to read a local path, readable stream or `{ code }` asynchronously. In CommonJS, use `const { transform } = require("easy-ie8")`. Save the examples below as ES modules (`.mjs`).

```js
import { convert, isReserved, transform } from "easy-ie8";

console.log(isReserved("default")); // true
console.log(transform("obj.default;")); // obj["default"];
console.log(await convert({ code: "obj.class;" })); // obj["class"];
```

Pass `output` to `convert` to create or replace a file, just like `-o`. It also returns the converted string. The JavaScript options `moduleMarker` and `snapshot` correspond to the CLI switches and default to `false`. Use `onWarning` to receive the line, column and message for each warning.

```js
import { convert } from "easy-ie8";

await convert("vendor.js", {
	output: "vendor.node.js",
	moduleMarker: false,
	snapshot: false,
	onWarning: console.warn,
});
```

For a Node.js pipeline, create one transform per script. It buffers the entire input before emitting checked code. You choose the destination stream.

```js
import { pipeline } from "node:stream";
import { promisify } from "node:util";
import { createTransform } from "easy-ie8";

const run = promisify(pipeline);
await run(process.stdin, createTransform({ onWarning: console.warn }), process.stdout);
```

## Test the final build

Check the file you actually ship, especially if you minify it after conversion.

1. If you use `uglify-es@3.3.9`, set `ie8: true`, `compress.properties: false` and `output.keep_quoted_props: true`. Check that reserved property names stay quoted.
2. Load the required polyfills and the final script in native IE8. Check default and named imports, rendering and interactions.
