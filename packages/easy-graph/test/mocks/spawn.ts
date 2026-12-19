import type { ExecOptions, SpawnOptions } from "child_process";
import { type Mock, type MockInstance, vi } from "vitest";
type OnCallbacks = { [event: string]: (...args: any[]) => void };
const EDITOR_VARIABLES = ["GIT_EDITOR", "GIT_SEQUENCE_EDITOR"];

export function clearInheritedGitEditors() {
	for (const key of EDITOR_VARIABLES) vi.stubEnv(key, undefined);
}

export function mockChildProcess(real: typeof import("child_process"), spawn: Mock, exec?: Mock) {
	return {
		...real,
		spawn: (command: string, args: readonly string[], options?: SpawnOptions) =>
			spawn(command, args, processOptionsForAssertion(options)),
		exec: (command: string, options: ExecOptions, callback: unknown) => {
			if (exec === undefined) throw new Error("Unexpected exec call in a Git test");
			return exec(command, processOptionsForAssertion(options), callback);
		},
	};
}

function processOptionsForAssertion(options?: SpawnOptions | ExecOptions) {
	if (options === undefined) return undefined;

	const { cwd, timeout, env } = options;
	// 只保留用例断言的显式编辑器覆盖。Vitest 展开参数时会输出捕获的全部字段。
	const editors: NodeJS.ProcessEnv = {};
	for (const key of EDITOR_VARIABLES) {
		const value = env?.[key];
		if (value !== undefined && value !== process.env[key]) editors[key] = value;
	}
	return { cwd, timeout, env: editors };
}

export function mockSpyOnSpawn(
	spyOnSpawn: MockInstance,
	callback: (
		onCallbacks: OnCallbacks,
		stderrOnCallbacks: OnCallbacks,
		stdoutOnCallbacks: OnCallbacks
	) => void
) {
	spyOnSpawn.mockImplementationOnce(() => {
		let onCallbacks: OnCallbacks = {},
			stderrOnCallbacks: OnCallbacks = {},
			stdoutOnCallbacks: OnCallbacks = {};
		setTimeout(() => {
			callback(onCallbacks, stderrOnCallbacks, stdoutOnCallbacks);
		}, 1);
		return {
			on: (event: string, callback: (...args: any[]) => void) =>
				(onCallbacks[event] = callback),
			stderr: {
				on: (event: string, callback: (...args: any[]) => void) =>
					(stderrOnCallbacks[event] = callback),
			},
			stdout: {
				on: (event: string, callback: (...args: any[]) => void) =>
					(stdoutOnCallbacks[event] = callback),
			},
		};
	});
}
