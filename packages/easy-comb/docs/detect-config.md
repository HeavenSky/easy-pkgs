# Generate a config from a stylesheet

**English** · [简体中文](../zh/docs/detect-config.md)

Generate a config from an existing stylesheet instead of writing it by hand. First [install easy-comb](install.md) in your project.
Every option except `sort-order` can be detected.

## Generate a config file

Choose a destination that does not already exist: shell redirection overwrites an existing file, even if detection fails.

```bash
npx csscomb -d example.css > .csscomb.json
```

The file contains every option that easy-comb could detect in `example.css`; edit it like any other [config file](configuration.md).

## Use a stylesheet as the config

```bash
npx csscomb -c example.css assets/css
```

When the `--config` path ends in `.css`, easy-comb detects its style on every run instead of loading it as a config file.

## Fill unset options from a template stylesheet

```json
{ "template": "example.css", "leading-zero": false, "vendor-prefix-align": true }
```

With `template`, the options detected in that stylesheet fill in every option that the config doesn't set itself, so your config only lists the options you want to change.
Explicit values, including `false`, `0` and empty strings, are preserved instead of being replaced by the template's detected values.
The `template` path is relative to the config file's directory, so it resolves the same wherever you run `csscomb`.
A `template` file that doesn't exist stops the run with `Template configuration file <path> was not found.`
Only the `csscomb` command reads `template`; the [Node.js API](node-api.md#static-methods) ignores it.
