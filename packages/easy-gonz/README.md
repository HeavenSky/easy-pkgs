# easy-gonz

**English** · [简体中文](./zh/README.md)

Parse CSS, Less, SCSS and indented Sass into one editable syntax tree that prints back byte for byte. For formatters, linters and codemods, it provides selector and value nodes across all four syntaxes instead of requiring separate parsers.

[![npm version](https://img.shields.io/npm/v/easy-gonz.svg)](https://www.npmjs.com/package/easy-gonz)
[![npm downloads](https://img.shields.io/npm/dm/easy-gonz.svg)](https://www.npmjs.com/package/easy-gonz)
[![license](https://img.shields.io/npm/l/easy-gonz.svg)](./MIT-LICENSE.txt)

## Rename a variable and keep everything else

After installation, this script changes both SCSS variables without reformatting the rest:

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

Output:

```text
$width: 2; .card { width: $width; }
```

## Get started

1. Install the package (Node.js 6 or later):

    ```bash
    npm install easy-gonz
    ```

2. Print the tree of a CSS rule; the first line is `-> stylesheet`:

    ```bash
    printf 'a { color: red }' | npx gonzales -s css --simple -
    ```

## Build on one tree that keeps every byte

- Rewrite without reformatting: comments, whitespace and line endings are retained in round trips; see the [official suite checks](docs/development.md#run-the-official-test-suites).
- Traverse selectors, values, function arguments and interpolation as nodes across four syntaxes; see [node types](docs/node-types.md).
- Parse modern syntax including Sass modules, CSS nesting and Less guards.
- Keep processing invalid CSS and Less statements as `raw` nodes; invalid SCSS and indented Sass generally still throw.
- Move from gonzales-pe 4.3.0 with the same API and CLI; check [migration details](docs/migrate-from-gonzales-pe.md) for changed trees.

## Know when another parser fits better

Use postcss with postcss-scss or postcss-less when you need its plugin ecosystem and do not need indented Sass. For error-tolerant parsing of invalid SCSS or indented Sass, easy-gonz is not a suitable choice.

## Read more

- [Documentation index](docs/README.md), including the [API reference](docs/api.md) and [migration guide](docs/migrate-from-gonzales-pe.md).
- [Develop and test](docs/development.md), including the [published suite comparison](docs/development.md#published-suite-comparison).
- [CHANGELOG](./CHANGELOG.md) and [issues](https://github.com/HeavenSky/easy-pkgs/issues).
- [easy-comb](../easy-comb/README.md), a CSScomb fork built on easy-gonz.

## License

[MIT](./MIT-LICENSE.txt); forked from [Gonzales PE](https://github.com/tonyganch/gonzales-pe) by Tony Ganch, whose [playground](https://tonyganch.io/gonzales-pe/) runs the original parser.
