# Changelog

**English** · [简体中文](./zh/CHANGELOG.md)

## 0.0.2 (2026-12-19)

### Added

- The CLI and converter now run on Node.js 14.19.3 and later in the 14.x line, or Node.js 16 and newer.
- You can load the converter synchronously with `require("easy-ie8")`. Existing [ESM named imports](./docs/guide.md#convert-from-nodejs) still work.

## 0.0.1 (2026-12-17)

### Changed

- The [quick start](./README.md#try-the-conversion) now shows how to install from npm and run the CLI with `npx`. The converter and Node.js API are unchanged.

## 0.0.0 (2026-12-17)

### Added

- [Convert ES5 files, pipes or strings](./docs/guide.md#convert-a-script) and check the result against ES3 syntax before writing it.
- [Choose which exports to rewrite](./docs/guide.md#review-export-changes) with separate options for module markers and re-export snapshots.
- [Run the converter from Node.js](./docs/guide.md#convert-from-nodejs) on strings, files and streams.
