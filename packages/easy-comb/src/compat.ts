// Node 14 没有 Object.hasOwn 和 AggregateError, 不修改宿主的全局对象.
export const hasOwn = (object: object, key: PropertyKey) =>
	Object.prototype.hasOwnProperty.call(object, key);

export const Aggregate =
	globalThis.AggregateError ??
	class extends Error {
		readonly errors: unknown[];

		constructor(errors: unknown[], message: string) {
			super(message);
			this.name = "AggregateError";
			this.errors = errors;
		}
	};
