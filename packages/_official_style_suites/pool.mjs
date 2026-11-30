// 在多个 worker 中逐条执行判定函数, 单条超时则重启该 worker 并记为 timeout.
// 判定模块须导出 setup(options) => (case) => result | Promise<result>.
import { cpus } from "node:os";
import { Worker } from "node:worker_threads";

const WORKER = new URL("./pool-worker.mjs", import.meta.url);

export function runPool(
	cases,
	moduleUrl,
	options = {},
	{ timeout = 5000, startupTimeout = 30000, size = Math.max(1, cpus().length - 1) } = {}
) {
	return new Promise((resolve, reject) => {
		const results = Array.from({ length: cases.length });
		const workers = new Map();
		const firstBatch = [];
		const slots = Math.min(size, cases.length);
		let next = 0;
		let finished = 0;
		let stopped = false;

		function stop(worker) {
			clearTimeout(workers.get(worker));
			workers.delete(worker);
			void worker.terminate();
		}

		function abort(error) {
			if (stopped) return;
			stopped = true;
			for (const worker of workers.keys()) stop(worker);
			reject(error);
		}

		function start(initial = false) {
			if (stopped || next >= cases.length) return;
			let w;
			try {
				w = new Worker(WORKER, {
					workerData: { moduleUrl: String(moduleUrl), options },
					execArgv: [],
				});
			} catch (error) {
				abort(error);
				return;
			}
			let ready = false;
			let index = -1;
			workers.set(
				w,
				setTimeout(() => abort(new Error("Worker startup timed out.")), startupTimeout)
			);

			const finishCase = result => {
				results[index] = result;
				index = -1;
				if (++finished === cases.length) {
					stopped = true;
					for (const worker of workers.keys()) stop(worker);
					resolve(results);
				}
			};
			const failure = (level, error) => {
				if (!workers.has(w)) return;
				if (!ready || index < 0) {
					abort(new Error("Worker initialization failed.", { cause: error }));
					return;
				}
				const id = cases[index].id;
				stop(w);
				finishCase({
					id,
					level,
					...(error && { error: String(error.message).slice(0, 200) }),
				});
				start();
			};
			const feed = () => {
				if (stopped || !workers.has(w)) return;
				if (next >= cases.length) return stop(w);
				index = next++;
				workers.set(
					w,
					setTimeout(() => failure("timeout"), timeout)
				);
				try {
					w.postMessage(cases[index]);
				} catch (error) {
					abort(error);
				}
			};
			w.on("message", message => {
				if (!workers.has(w)) return;
				clearTimeout(workers.get(w));
				if (!ready && message.type === "ready") {
					ready = true;
					if (initial) {
						firstBatch.push(feed);
						if (firstBatch.length === slots)
							for (const startCase of firstBatch) startCase();
						return;
					}
				} else if (ready && index >= 0 && message.type === "result")
					finishCase(message.result);
				else return abort(new Error("Unexpected worker message."));
				feed();
			});
			w.on("error", error => failure("crash", error));
			w.on("exit", code => failure("crash", new Error("Worker exited with code " + code)));
		}

		if (!cases.length) return resolve(results);
		if (!Number.isSafeInteger(size) || size < 1)
			return reject(new Error("Invalid worker pool size."));
		for (let i = 0; i < slots; i++) start(true);
	});
}
