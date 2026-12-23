const coffee = require("coffee");
const assert = require("node:assert");
const install = require("../../lib/local_install");
const installProgress = require("../../../_official_np_core/test/install-progress.cjs");
const helper = require("../support/helper");

if (process.platform !== "win32") {
	describe("test/install/log.test.js", () => {
		const [tmp, cleanup] = helper.tmp();

		beforeEach(cleanup);
		afterEach(cleanup);

		it("首次安装按流水线累计解析与安装数量, 不显示未知分母", async () => {
			const frames = await installProgress.install(install, tmp);
			assert(frames.includes("Resolved 11, downloaded 0, installed 11"));
			assert(!frames.some(text => text.includes("/")));
		});

		it("短阶段隐藏, 长阶段实时显示下载、复用和链接进度", async () => {
			await installProgress.activity(require("../../lib/_core/cli/install_progress"));
		});

		it("should install pedding with detail log", () => {
			return coffee
				.fork(helper.npminstall, ["pedding", "--detail"], { cwd: tmp })
				.expect("stdout", /pedding@\* installed/)
				.expect("code", 0)
				.end();
		});

		it("should install pedding without detail log", () => {
			return coffee
				.fork(helper.npminstall, ["pedding"], { cwd: tmp })
				.notExpect("stdout", /pedding@\* installed/)
				.expect("code", 0)
				.end();
		});
	});
}
