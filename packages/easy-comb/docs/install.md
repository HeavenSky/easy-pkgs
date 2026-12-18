# Install easy-comb

**English** · [简体中文](../zh/docs/install.md)

Install `easy-comb` in a project or globally to use the `csscomb` command. You need npm and Node.js `^14.19.3 || >=16.0.0`.
The shortest path is the README's [quick start](../README.md#format-your-first-stylesheets).

## Install in a project

```bash
npm install easy-comb --save-dev
npx csscomb --help
```

The second command prints the help, which confirms that the `csscomb` command resolves to easy-comb.

## Install globally

```bash
npm install easy-comb -g
```

The command keeps the name `csscomb`, so it collides with a global install of the original `csscomb` package.

- Symptom: `npm install easy-comb -g` fails with `EEXIST`.
- Cause: the original `csscomb` package already owns the global `csscomb` command.
- Fix: run `npm uninstall csscomb -g` first, or add `--force` to overwrite the command.

## Check your Node.js version

- The CLI and both module formats support Node.js 14.19.3 or later in the 14.x line, or Node.js 16 and newer.
- TypeScript config files (`.ts`, `.cts`, `.mts`) need Node.js 22.18 or newer, because they are loaded with Node's built-in type stripping.
- For CommonJS and ESM examples, see [Import the package](node-api.md#import-the-package).
