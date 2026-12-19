// 同一安装会话共享网络、物化预算和取消信号, 不持有许可等待子依赖.
"use strict";

const queues = Symbol("registry queues");
const tasks = new (require("node:async_hooks").AsyncLocalStorage)();
const subscriptions = new WeakMap();
const PRESSURE_HIGH_BYTES = 4 * 1024 * 1024;
const PRESSURE_LOW_BYTES = 2 * 1024 * 1024;
exports.LIFECYCLE_TIMEOUT_MS = 30 * 60 * 1000;

function cancelled() {
	return Object.assign(new Error("Installation cancelled"), {
		code: "ABORT_ERR",
		userError: true,
	});
}
exports.cancelled = cancelled;

exports.signal = () => tasks.getStore();
exports.check = (signal = tasks.getStore()) => {
	if (signal?.aborted) throw cancelled();
};

exports.withSignal = async (signal, work) => {
	if (!signal) return work();
	exports.check(signal);
	try {
		return await tasks.run(signal, work);
	} finally {
		exports.check(signal);
	}
};

exports.cli = async work => {
	if (typeof AbortController === "undefined") return work();
	const controller = new AbortController();
	let deadline;
	const stop = signal => {
		if (controller.signal.aborted) return;
		process.exitCode = signal === "SIGINT" ? 130 : 143;
		controller.abort();
		deadline = setTimeout(() => process.exit(process.exitCode), 5000);
		deadline.unref();
	};
	process.on("SIGINT", stop);
	process.on("SIGTERM", stop);
	try {
		return await exports.withSignal(controller.signal, () => work(controller.signal));
	} finally {
		clearTimeout(deadline);
		process.removeListener("SIGINT", stop);
		process.removeListener("SIGTERM", stop);
	}
};

exports.request = async (options, signal, request) => {
	exports.check(signal);
	if (!signal) return request(options);
	const controller = typeof AbortController === "undefined" ? null : new AbortController();
	let detach = controller && exports.onAbort(signal, () => controller.abort());
	try {
		const result = await request({ ...options, signal: controller?.signal || signal });
		if (options.streaming && detach && !result.res.destroyed) {
			result.res.once("close", detach);
			detach = null;
		}
		return result;
	} finally {
		detach?.();
	}
};

// 只给同一会话挂一个监听器, 不能在取消一次安装时结束另一个 API 调用的子进程.
exports.onAbort = (signal, stop) => {
	if (!signal) return () => {};
	if (signal.aborted) {
		stop();
		return () => {};
	}
	let group = subscriptions.get(signal);
	if (!group) {
		const hooks = new Set();
		const abort = () => {
			for (const hook of hooks) hook();
			hooks.clear();
			subscriptions.delete(signal);
		};
		group = { hooks, abort };
		subscriptions.set(signal, group);
		signal.addEventListener("abort", abort, { once: true });
	}
	group.hooks.add(stop);
	return () => {
		if (!group.hooks.delete(stop) || group.hooks.size) return;
		signal.removeEventListener("abort", group.abort);
		subscriptions.delete(signal);
	};
};

function createQueue(limit, perOrigin, signal, maxBytes = Infinity) {
	const active = new Map();
	const waiting = [];
	let running = 0;
	let inFlightBytes = 0;
	function abort() {
		const error = cancelled();
		for (const item of waiting.splice(0)) item.reject(error);
	}
	function drain() {
		if (signal?.aborted) return abort();
		while (running < limit && waiting.length) {
			const index = waiting.findIndex(item => (active.get(item.origin) || 0) < perOrigin);
			if (index < 0) break;
			if (waiting[index].bytes + inFlightBytes > maxBytes) break;
			const [{ origin, task, bytes, resolve, reject }] = waiting.splice(index, 1);
			inFlightBytes += bytes;
			running++;
			active.set(origin, (active.get(origin) || 0) + 1);
			Promise.resolve()
				.then(() => {
					exports.check(signal);
					return task();
				})
				.then(resolve, reject)
				.finally(() => {
					running--;
					inFlightBytes -= bytes;
					const remaining = active.get(origin) - 1;
					if (remaining) active.set(origin, remaining);
					else active.delete(origin);
					drain();
				});
		}
		if (!waiting.length) signal?.removeEventListener("abort", abort);
	}
	const schedule = (origin, task, bytes = 0) =>
		new Promise((resolve, reject) => {
			if (!waiting.length && !signal?.aborted)
				signal?.addEventListener("abort", abort, { once: true });
			waiting.push({ origin, task, bytes: Math.min(maxBytes, bytes), resolve, reject });
			drain();
		});
	schedule.spare = origin =>
		!waiting.length &&
		inFlightBytes < maxBytes &&
		running < limit - 1 &&
		(active.get(origin) || 0) < perOrigin - 1;
	return schedule;
}

exports.createQueue = createQueue;
function pool(options) {
	const session = options.cache;
	if (!session[queues])
		session[queues] = {
			metadata: createQueue(24, 12, options.signal),
			archive: createQueue(16, 10, options.signal),
			materialize: createQueue(12, 12, options.signal, 64 * 1024 * 1024),
			pressureBytes: 0,
			pressurePaused: false,
		};
	return session[queues];
}

// 完成前累计实际读取的归档和解压输出字节; 这不是磁盘待写字节的精确值.
exports.transfer = options => {
	if (options.offline) return { add() {}, release() {} };
	const group = pool(options);
	let bytes = 0;
	let released = false;
	return {
		add(size) {
			if (released) return;
			bytes += size;
			group.pressureBytes += size;
			if (group.pressureBytes >= PRESSURE_HIGH_BYTES) group.pressurePaused = true;
		},
		release() {
			if (released) return;
			released = true;
			group.pressureBytes -= bytes;
			if (group.pressureBytes <= PRESSURE_LOW_BYTES) group.pressurePaused = false;
		},
	};
};

exports.materialize = (options, bytes, task) => pool(options).materialize("", task, bytes);
exports.run = (options, stage, origin, task, speculative = false) => {
	exports.check(options.signal);
	// 离线安装不争用网络许可. 将本地解压按同一 registry 排队会拖慢暖重建.
	if (options.offline) return task();
	const group = pool(options);
	// 前台可能在持有许可时等待同一归档的预热. 预热只能立即启动, 绝不排在前台后面.
	if (
		speculative &&
		(group.pressurePaused || !group[stage].spare(origin) || !group.materialize.spare(""))
	)
		return Promise.resolve(null);
	return group[stage](origin, task);
};
