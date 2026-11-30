// 未保存修改的离开确认: 编辑器登记脏状态, 切换路由或页面前询问
import { useEffect } from "react";
import type { MouseEvent } from "react";

const dirtyEditors = new Set<symbol>();

export const confirmLeave = () =>
	dirtyEditors.size === 0 || window.confirm("有未保存的修改, 确定放弃并离开?");

export const guardLink = (event: MouseEvent<HTMLAnchorElement>) => {
	if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
		return;
	if (!confirmLeave()) event.preventDefault();
};

const onBeforeUnload = (event: BeforeUnloadEvent) => {
	event.preventDefault();
	event.returnValue = true;
};

const guardHistory = (event: NavigateEvent) => {
	if (
		event.navigationType === "traverse" &&
		event.destination.sameDocument &&
		event.cancelable &&
		!confirmLeave()
	)
		event.preventDefault();
};

export const useUnsaved = (isDirty: boolean) => {
	useEffect(() => {
		if (!isDirty) {
			return undefined;
		}
		const editor = Symbol();
		if (!dirtyEditors.size) {
			window.addEventListener("beforeunload", onBeforeUnload);
			window.navigation?.addEventListener("navigate", guardHistory);
		}
		dirtyEditors.add(editor);
		return () => {
			dirtyEditors.delete(editor);
			if (!dirtyEditors.size) {
				window.removeEventListener("beforeunload", onBeforeUnload);
				window.navigation?.removeEventListener("navigate", guardHistory);
			}
		};
	}, [isDirty]);
};
