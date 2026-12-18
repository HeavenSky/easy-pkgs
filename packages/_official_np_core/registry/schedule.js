// 一个安装会话共用两条有界队列. 只包住元数据或归档流, 不占着许可等待子依赖.
"use strict";

const queues = Symbol("registry queues");

function createQueue(limit, perOrigin, signal) {
	const active = new Map();
	const waiting = [];
	let running = 0;
	function abort() {
		const error = Object.assign(new Error("Installation cancelled"), { code: "ABORT_ERR" });
		for (const item of waiting.splice(0)) item.reject(error);
	}
	function drain() {
		if (signal?.aborted) return abort();
		while (running < limit && waiting.length) {
			const index = waiting.findIndex(item => (active.get(item.origin) || 0) < perOrigin);
			if (index < 0) break;
			const [{ origin, task, resolve, reject }] = waiting.splice(index, 1);
			running++;
			active.set(origin, (active.get(origin) || 0) + 1);
			Promise.resolve()
				.then(task)
				.then(resolve, reject)
				.finally(() => {
					running--;
					const remaining = active.get(origin) - 1;
					if (remaining) active.set(origin, remaining);
					else active.delete(origin);
					drain();
				});
		}
		if (!waiting.length) signal?.removeEventListener("abort", abort);
	}
	return (origin, task) =>
		new Promise((resolve, reject) => {
			if (!waiting.length && !signal?.aborted)
				signal?.addEventListener("abort", abort, { once: true });
			waiting.push({ origin, task, resolve, reject });
			drain();
		});
}

exports.createQueue = createQueue;
exports.run = (options, stage, origin, task) => {
	// 离线安装不争用网络许可. 将本地解压按同一 registry 排队会拖慢暖重建.
	if (options.offline && !options.signal) return task();
	const session = options.cache;
	if (!session[queues])
		session[queues] = {
			metadata: createQueue(24, 12, options.signal),
			archive: createQueue(16, 10, options.signal),
		};
	return session[queues][stage](origin, task);
};
