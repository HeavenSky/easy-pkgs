# Run easy-comb in CI, on commit and in editors

**English** · [简体中文](../zh/docs/integrations.md)

Run easy-comb in CI, a pre-commit hook or an editor to catch unformatted stylesheets. First [install easy-comb](install.md) in your project.

## Fail CI on unformatted files

```bash
npx csscomb --lint --verbose src/styles
```

The command exits with `1` when any file would change, which fails the CI step, and the `!` lines name the files to fix; see [Check files without changing them](command-line.md#check-files-without-changing-them).

## Fix staged files with lint-staged

Install [lint-staged](https://github.com/lint-staged/lint-staged) and configure a pre-commit hook to run it, then add this to `package.json` to format staged stylesheets:

```json
{ "lint-staged": { "*.{css,scss,less,sass}": "csscomb" } }
```

lint-staged passes the staged file paths to `csscomb`, which fixes them in place.

## Format on save from an editor

```bash
npx csscomb -t path/to/file.scss
```

In any editor or tool that can run a command when a file is saved, run this command with the saved file's path.
Tools usually start `csscomb` with a pipe attached, so pass `-t` (`--tty-mode`): easy-comb then processes the given path and never waits for standard input.
To format unsaved code from the editor instead, send it on standard input and pass `-`; for SCSS, Less or Sass, also pass `--syntax scss`, `less` or `sass`, see [Format standard input](command-line.md#format-standard-input).
To format from your own JavaScript, use the [Node.js API](node-api.md).
