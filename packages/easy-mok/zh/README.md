# easy-mok

[English](../README.md) · **简体中文**

npm 包页只显示英文版 README。

在浏览器里切换 API mock 的场景、延迟和状态码，不用改代码或重启开发服务器。即使后端接口还没写好，前端也能反复测试空列表、请求失败等状态。

[![npm version](https://img.shields.io/npm/v/easy-mok.svg)](https://www.npmjs.com/package/easy-mok)
[![npm downloads](https://img.shields.io/npm/dm/easy-mok.svg)](https://www.npmjs.com/package/easy-mok)
[![license](https://img.shields.io/npm/l/easy-mok.svg)](../LICENSE)

![easy-mok 管理页：按文件分组的路由列表、场景切换与只读预览](../docs/images/hero.png)

管理页和悬浮条显示中文；英文手册提供界面文案的英文说明。

## 跑通第一个 mock

需要 Node.js 16.x（至少 16.17）或 Node.js 18 及以上版本。

1. 在项目里安装 easy-mok：

    ```bash
    npm i -D easy-mok
    ```

2. 新建 `src/mocks/user.cjs`：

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

3. 启动服务，然后打开 `http://127.0.0.1:4100/__mock/` 切换场景：

    ```bash
    npx easy-mok
    ```

切换场景前，`curl http://127.0.0.1:4100/api/user/1` 返回 `{"id":1,"name":"Alice"}`。

## 不改代码就能换响应

同一套 mock 文件既能独立运行，也能接入现有 dev server。

- 按路由或场景组切换场景，也可以只对一个浏览器或一次请求生效。设置延迟、覆盖状态码，或将路由放行到后端。查看[行为面板](../docs/images/behavior.png)。
- 查看走 mock 和真实后端的请求，再将响应存为场景。查看[请求日志](../docs/images/logs.png)。
- 从调试页发送真实接口请求，并在场景中引用保存的快照。生成的 `.gitignore` 会排除未跟踪的敏感值来源和历史，但脱敏有局限：提交前请检查快照。参见[调试数据的存储与脱敏](docs/debug.md#不把敏感信息提交进仓库)。
- 保存后重载 mock 文件和它的相对路径导入；编辑出错时保留上次可用的路由并显示诊断。用[悬浮条](../docs/images/float.png)在业务页面中切换场景。

## 什么时候用别的工具

easy-mok 面向开发服务器，不适合生产环境，也不能直接拦截单元测试里的请求；后者可以用 [MSW](https://mswjs.io/)。需要随机假数据时，可以考虑 [Mock.js](https://github.com/nuysoft/Mock)；需要按 JSON 生成 REST CRUD 接口时，可以考虑 [json-server](https://github.com/typicode/json-server)。

## 进一步阅读

- [使用手册](docs/README.md)：接入 dev server、编写 mock、配置场景和查看请求。
- [更新日志](CHANGELOG.md)

## License

[MIT](../LICENSE)
