const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { promisify } = require("node:util");
const npLock = require("../../lib/np_lock");
const helper = require("../support/helper");

const exec = promisify(execFile);

describe("np-lock.json URL authentication", () => {
	const [root, cleanup] = helper.tmp();
	const lockFile = path.join(root, "np-lock.json");
	const modules = path.join(root, "node_modules");
	beforeEach(cleanup);
	afterEach(cleanup);

	it("rejects legacy credentials with a safe migration message", async () => {
		const old = {
			"parent@1.0.0": {
				__fixDependencies: {
					child: "https://example.invalid/file.tgz?token=fixture-secret",
				},
			},
		};
		await fs.writeFile(lockFile, JSON.stringify({ lockfileVersion: 1, packages: old }));
		await assert.rejects(
			npLock.read(root),
			error =>
				/legacy URL credentials.*regenerate it online/.test(error.message) &&
				!error.message.includes("fixture-secret")
		);
		await assert.rejects(npLock.write(root, old), { code: "NP_DEPENDENCY_URL_AUTH" });
	});

	it("preserves clean URL identities and legitimate SSH usernames", async () => {
		const packages = {
			"parent@1.0.0": {
				dependencies: {
					archive: "https://example.invalid/archive.tgz?target=linux",
					git: "git+ssh://git@example.invalid/pkg#main",
					query: "https://example.invalid?label=a@example.invalid",
				},
			},
		};
		assert.equal(await npLock.write(root, packages), true);
		assert.deepEqual(await npLock.read(root), packages);
	});

	it("refreshes a signed archive from the scoped registry and checks its pinned digest", async () => {
		const pkg = { name: "signed-demo", version: "1.0.0" };
		const original = await helper.packTarball(root, pkg, { "body.txt": "first" });
		const changed = await helper.packTarball(root, pkg, { "body.txt": "second" });
		let current = original;
		let issued = "fixture-signature-one";
		let manifestRequests = 0;
		let archiveRequests = 0;
		let origin;
		const server = http.createServer((req, res) => {
			if (req.url === "/registry/signed-demo") {
				manifestRequests++;
				if (req.headers.authorization !== "Bearer fixture-registry-auth") {
					res.statusCode = 401;
					return res.end("{}");
				}
				res.setHeader("content-type", "application/json");
				return res.end(
					JSON.stringify({
						name: pkg.name,
						"dist-tags": { latest: pkg.version },
						versions: {
							[pkg.version]: {
								...pkg,
								dist: {
									tarball:
										origin + "/downloads/archive.tgz?X-Amz-Signature=" + issued,
									shasum: current.shasum,
									integrity: current.integrity,
								},
							},
						},
					})
				);
			}
			archiveRequests++;
			if (req.headers.authorization || !req.url.endsWith("=" + issued)) {
				res.statusCode = 403;
				return res.end();
			}
			res.end(current.content);
		});
		await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
		const host = "127.0.0.1:" + server.address().port;
		origin = "http://" + host;
		const run = (cache, ...flags) =>
			exec(
				process.execPath,
				[helper.npminstall, "--lockfile", "--registry=" + origin + "/registry", ...flags],
				{
					cwd: root,
					timeout: 20000,
					env: { ...process.env, np_cache: path.join(root, cache) },
				}
			);
		try {
			await fs.writeFile(
				path.join(root, ".npmrc"),
				"//" + host + "/registry/:_authToken=fixture-registry-auth\n"
			);
			await fs.writeFile(
				path.join(root, "package.json"),
				JSON.stringify({
					name: "local",
					version: "1.0.0",
					dependencies: { [pkg.name]: pkg.version },
				})
			);
			await run("initial-cache");
			const lockText = await fs.readFile(lockFile, "utf8");
			assert(!lockText.includes("fixture-"));
			const dist = JSON.parse(lockText).packages["signed-demo@1.0.0"].dist;
			assert.equal(dist.runtimeTarball, true);
			assert.equal(dist.tarball, origin + "/downloads/archive.tgz");
			const manifestCache = path.join(root, "initial-cache/np-manifests/signed-demo");
			for (const filename of await fs.readdir(manifestCache)) {
				assert(
					!(await fs.readFile(path.join(manifestCache, filename), "utf8")).includes(
						"fixture-"
					)
				);
			}
			assert.equal(archiveRequests, 1);
			const beforeOffline = manifestRequests;
			await run("initial-cache", "--frozen-lockfile", "--offline");
			assert.equal(manifestRequests, beforeOffline);
			await fs.rm(modules, { recursive: true });
			await run("initial-cache", "--frozen-lockfile", "--offline");
			assert.equal(manifestRequests, beforeOffline);
			assert.equal(archiveRequests, 1);

			await fs.rm(modules, { recursive: true });
			issued = "fixture-signature-two";
			await run("cold-cache", "--frozen-lockfile");
			assert.equal(archiveRequests, 2);
			assert.equal(
				await fs.readFile(path.join(modules, pkg.name, "body.txt"), "utf8"),
				"first"
			);
			assert.equal(await fs.readFile(lockFile, "utf8"), lockText);

			await fs.rm(modules, { recursive: true });
			current = changed;
			await assert.rejects(
				run("changed-cache", "--frozen-lockfile"),
				error =>
					/configured registry did not return the pinned signed archive/i.test(
						error.stderr
					) && !error.stderr.includes("fixture-signature")
			);
			assert.equal(archiveRequests, 2);
		} finally {
			server.close();
		}
	});
});
