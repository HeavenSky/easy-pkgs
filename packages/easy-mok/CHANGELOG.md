# Changelog

**English** · [简体中文](./zh/CHANGELOG.md)

## 0.0.9 (2026-11-30)

### Fixed

- Debug requests and file-backed responses stay within the configured access boundaries.
- Debug snapshots and session state handle failed writes and reloads more reliably.

## 0.0.8 (2026-11-15)

### Changed

- The debug history page hides each entry's time by default; a **Show time** (`显示时间`) switch in the history panel turns it on. The choice is remembered in this browser, and while it is on the time moves to a second line under the method, status and URL instead of sharing the entry's first line.

### Fixed

- In dev (`npm run dev:ui`), opening an admin page URL directly or refreshing it (such as `/__mock/logs`) now lands on that page instead of the fallback route or a 404: the dev server redirects `/__mock/<page>` to `/__mock/ui/<page>`, and the client router only treats the extra `/ui` segment as part of the route base on those dev URLs, leaving production page URLs and the `/ui/` entry unchanged.

## 0.0.7 (2026-11-05)

### Fixed

- HTTPS debug requests now use the configured HTTP proxy's CONNECT tunnel and validate certificates against the target host, including IP addresses.
- Debug file uploads reject symbolic links that resolve outside the mock folder, including links in parent directories.

## 0.0.6 (2026-10-26)

### Added

- A **Debug** (`调试`) page keeps a collection of real API requests in groups, with environment variables, secret placeholders, and a preview of the resolved request, sends them from the mock server, keeps every result as history, and saves the ones you want as named snapshots whose response body is a plain file such as `raw.json` or `raw.csv`; it stores them under `__debug__/` in the mock folder. LAN devices can send through it only after you turn on **Send** (`代发`) next to the LAN switch. See [Debug real APIs from the admin page](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/debug.md).
- Debug data stays safe to commit: `environments/secret/` and `history/` exclude themselves from git, secrets are written as `<secret:id>` and sensitive headers as `***`, snapshots mask `set-cookie` unless you keep it and redact JSON fields by configurable rules, and secrets can come from the system keychain, a command, or be typed when sending.
- Debug requests keep cookies per environment and send them with later requests, so a log-in request keeps you logged in; a request can opt out, and the environment panel lists and clears them.
- **Turn into a debug request** (`转为调试请求`) in the request log creates a debug request from a captured request, with `{{baseUrl}}` in front of its path.
- Debug groups and the whole collection can set headers, auth, and send settings that their requests inherit; a request overrides any of them on its own. See [Share headers, auth, and settings across requests](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/debug.md#share-headers-auth-and-settings-across-requests).
- `--debug-dir` (`MOCK_DEBUG_DIR`, or the `debugDir` option) stores debug data outside the mock folder.
- The debug page imports and exports cURL commands and OpenAPI 3.0 / 3.1 documents (YAML or JSON), including response examples as snapshots. easy-mok now depends on `yaml`.
- Refreshing a debug snapshot shows a diff against the saved one before you overwrite it, with JSON compared independently of key order; any two history entries can be compared too.
- A scene can reference a debug snapshot and always answer with its latest response, or copy it once; references survive renames and moves, deleting a referenced snapshot asks first, and broken references fall back to the next scene. See [Switch scenes and response behavior](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/scenes.md#answer-with-a-debug-snapshot).
- A scene can answer with a file, such as a CSV, HTML page, or image, by pointing `bodyFile` at a file under `__scenes__/`; the admin page previews it and edits text files in place. See [Switch scenes and response behavior](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/scenes.md#return-a-file-as-the-response-body).
- Turn LAN access on and off at runtime with the **Allow LAN access** (`局域网`) switch in the admin page header; only an admin page opened on the local machine can flip it, and a banner shows while it is on. See [Allow other hosts, the LAN, and cross-origin pages](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/security.md#open-the-admin-page-from-another-machine).

### Changed

- The admin page has a more compact layout that fits more on screen: panels put their tabs in the header, and detail views open read-only until you click **Edit** (`编辑`).
- The standalone server started with `--lan` (or `lan: true`) on the default `127.0.0.1` now also listens on this machine's private-network IPv4 addresses, so LAN devices can actually reach it; start it without `--lan` to keep it local only.

## 0.0.5 (2026-10-25)

### Fixed

- When a mock file fails to load because of a top-level `await` that the loader reports without mentioning `await` (for example `export default { "GET /x": await 1 }` reports `Unexpected number`), the load error now notes that the file contains `await` and that top-level `await` is not supported.

## 0.0.4 (2026-10-21)

### Breaking changes

- When easy-mok is mounted under a sub-path, WebSocket proxies now forward the path without the mount prefix, like ordinary proxied requests already did; if you added the prefix back with `pathRewrite` or expected it upstream, remove that workaround.

### Fixed

- A CORS origin written as an IPv4-mapped IPv6 address, such as `http://[::ffff:127.0.0.1]`, is now judged by the IPv4 address it maps to, so the loopback form counts as this machine and the private-network form follows the `lan` setting.

## 0.0.3 (2026-10-16)

### Changed

- The admin page opens with about a quarter less JavaScript (gzip 179 KB to 135 KB): each page, the route detail panel and the new-route dialog load when you first open them.

## 0.0.2 (2026-10-16)

### Breaking changes

- Pages on private-network IPs (such as `http://192.168.1.9:5173`) no longer get cross-origin access to mock responses unless `lan` is on, so other machines on your LAN cannot read them with your credentials; pages on the same IP as the mock server, on any port, still work. To migrate, start with `--lan` or set `MOCK_LAN=1` if a page on another LAN machine calls your mocks ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/security.md#let-pages-on-other-origins-read-mock-responses)).
- A route whose value is `null` in a mock file now responds with a JSON `null` body, like `null` in `__gui__.json`, instead of being skipped silently. To keep a route off, remove it or set it to `undefined` ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/writing-mocks.md#declare-routes-and-scenes)).

### Added

- Write a scene as a JavaScript handler on the admin page: choose **JS script** (`JS 脚本`) in the scene editor; scripts are checked on save and accepted only from the same machine ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/scenes.md#write-a-scene-as-a-script-on-the-admin-page)).
- A one-time warning with the path and how to create it when the mock folder does not exist, for `createMock`, the Vite plugin, `startMock`, and the CLI ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/connect.md#create-the-mock-folder)).
- In the CLI, `--name=-value` passes values that start with `-`, and a bare `--` (as some package managers forward it) is ignored ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/standalone.md#pass-values-to-flags)).

### Fixed

- Admin-created routes with a `null` response body now load and replay `null`, instead of failing with 500 and leaving a dead entry in `__gui__.json` ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/files.md#replay-saved-routes-and-scenes)).
- Saving an empty response (204, bodiless DELETE) as a scene now replays an empty body, instead of failing to create the route ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/files.md#replay-saved-routes-and-scenes)).
- A route that fails to load after creation now rolls back `__gui__.json` and its scene file, and the admin API returns `LOAD_ERROR` with the related diagnostics ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/files.md#recover-when-a-new-route-fails-to-load)).
- `--folder -v` and similar now report a missing value and exit with code 1, instead of using `-v` as the folder ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/standalone.md#pass-values-to-flags)).
- A missing `--builtin` file now reports its own path and exits with code 1 ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/standalone.md#pass-values-to-flags)).
- A hand-edited `__gui__.json` that is not a valid JSON object is no longer overwritten by the admin page; changes fail with `GUI_FILE_INVALID` until you fix or delete the file ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/files.md#fix-a-hand-edited-__gui__json)).
- A mock folder created later now loads without a restart even when its parent directories did not exist at startup ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/connect.md#create-the-mock-folder)).

## 0.0.1 (2026-10-16)

First release.

### Added

- Mocks live in code: `.js`, `.cjs`, `.mjs`, `.ts`, `.cts`, `.mts`, and `.json` files in the mock folder load through jiti, so ESM and TS syntax work ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/writing-mocks.md#use-js-ts-esm-or-json)).
- Mock files and the files they import by relative path reload on save; a broken file or scene file keeps its last working content and shows a diagnostic in the admin page and the terminal ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/writing-mocks.md#reload-on-save-and-read-diagnostics)).
- Mount on express 4 / 5, webpack-dev-server 1-6, Vite (`mockVitePlugin`), Connect, `node:http`, and Fastify ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/connect.md)).
- Run standalone with `npx easy-mok` or `startMock(options)`, configured by flags or `MOCK_*` environment variables ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/standalone.md)).
- Multiple scenes per route with `scenes()` or the admin page, chosen by request header or query, browser-only scene group, picked scene, global scene group, then `default` ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/scenes.md#know-which-scene-a-request-gets)).
- Behavior panel for delay, status code override, passthrough to the real backend, and a global on/off switch ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/scenes.md#set-delay-status-code-or-passthrough)).
- Proxy scenes, including WebSocket, that also accept the older `onProxyReq` / `onProxyRes` / `onError` options ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/writing-mocks.md#proxy-to-a-real-backend)).
- Request log of mocked requests and unmatched fetch/XHR, with decoded bodies and masked sensitive headers; any response can be saved as a scene, and any unmatched request can start a new mock ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/request-log.md)).
- Ignore rules keep browser probes and dev server traffic out of the log; built-in rules can be turned off as a whole or one by one ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/ignore-rules.md)).
- Admin page at `/__mock/` and a floating bar for your own pages, both working under a sub-path mount ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/connect.md#show-the-floating-bar)).
- Route paths follow express 4 (path-to-regexp@0.1.13): case-insensitive, 400 on undecodable parameters, `invalid-route` for paths 0.1.13 cannot compile ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/writing-mocks.md#write-route-paths)).
- Mocks match the path after mounting: with `app.use("/api", mock)`, `"GET /user"` matches `/api/user`.
- A value's type is decided by `fn.length` alone, so do not define route functions with rest parameters or a default first parameter ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/writing-mocks.md#choose-between-data-handlers-and-proxies)).
- `package.json`, `tsconfig*.json` / `jsconfig*.json`, and paths with a segment starting with `_` are not loaded as mock entries (except `__gui__.json`), so you can keep shared helpers and data there.
- Declared `OPTIONS` routes receive preflight requests and `HEAD` falls back to `GET`; invalid bodies return 400, oversized ones 413, and uploads are limited in file count, field count, and 50 MB per request.
- Safe defaults: the admin API accepts only local requests and JSON writes; matched mock routes check the Host header against DNS rebinding; mock responses send CORS headers only to local, private-network, same-Host, and `hosts` origins ([guide](https://github.com/HeavenSky/easy-pkgs/blob/main/packages/easy-mok/docs/security.md)).
- Bundles express 5 and http-proxy-middleware 3 instead of using your project's versions, and installs `@types/express` so TypeScript projects need nothing extra.
