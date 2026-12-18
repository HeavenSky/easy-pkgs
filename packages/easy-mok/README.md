# easy-mok

**English** · [简体中文](./zh/README.md)

Switch API mock scenes, delays, and status codes in your browser without editing code or restarting your dev server. easy-mok helps frontend developers test states that unfinished or unstable APIs cannot reliably provide.

[![npm version](https://img.shields.io/npm/v/easy-mok.svg)](https://www.npmjs.com/package/easy-mok)
[![npm downloads](https://img.shields.io/npm/dm/easy-mok.svg)](https://www.npmjs.com/package/easy-mok)
[![license](https://img.shields.io/npm/l/easy-mok.svg)](LICENSE)

![easy-mok admin page: routes grouped by file, scene switching, and a read-only preview](docs/images/hero.png)

The admin page and floating bar display Chinese text; the guide explains their labels in English.

## Get your first mock running

Use Node.js 16.17 or later in the 16.x line, or Node.js 18 and newer.

1. Install easy-mok in your project:

    ```bash
    npm i -D easy-mok
    ```

2. Create `src/mocks/user.cjs`:

    ```js
    const { scenes } = require("easy-mok");

    module.exports = {
    	"GET /api/user/:id": scenes({
    		default: { id: 1, name: "Alice" },
    		empty: null,
    		error: (req, res) => res.status(500).json({ message: "Internal error" }),
    	}),
    };
    ```

3. Start the server and open `http://127.0.0.1:4100/__mock/` to switch scenes:

    ```bash
    npx easy-mok
    ```

`curl http://127.0.0.1:4100/api/user/1` returns `{"id":1,"name":"Alice"}` before you switch scenes.

## Change responses without touching code

Use the same mock files with a standalone server or your existing dev server.

- Switch scenes for individual routes or groups, including for one browser or one request. Set delays and status overrides, or pass a route to the backend. See the [behavior panel](docs/images/behavior.png).
- Inspect mocked and real requests, then save a response as a scene. See the [request log](docs/images/logs.png).
- Send real API requests from the debug page and reference saved snapshots in scenes. Generated `.gitignore` files exclude untracked secret sources and history, but redaction has limits: review snapshots before committing. See [how debug data is stored and redacted](docs/debug.md#keep-secrets-out-of-what-you-commit).
- Reload mock files and their relative imports on save; a broken edit keeps the last working routes and shows a diagnostic. Switch scenes inside your app with the [floating bar](docs/images/float.png).

## When to use something else

easy-mok is for development servers, not production or direct interception inside unit tests; use [MSW](https://mswjs.io/) for the latter. For random fake data, consider [Mock.js](https://github.com/nuysoft/Mock); for a REST CRUD API generated from JSON, consider [json-server](https://github.com/typicode/json-server).

## Read more

- [Guide](docs/README.md): connect a dev server, write mocks, configure scenes, and inspect requests.
- [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE)
