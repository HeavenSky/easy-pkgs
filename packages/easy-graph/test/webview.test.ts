import { beforeAll, describe, expect, it } from "vitest";

import { GitFileChange, GitFileStatus } from "../src/types";
import { loadWebviewFunctions } from "./helpers/webview";

const web = loadWebviewFunctions([
	"buildFileTree",
	"getFileTreeFolder",
	"getFileTreeLeaf",
	"alterFileTreeFolderOpen",
	"alterFileTreeFileReviewed",
	"getChildByPathSegment",
	"getFilesInTree",
	"calcFileTreeFoldersReviewed",
	"getComparableMergeParents",
	"getRelativeFilePathsToCopy",
	"getRepoScope",
	"Graph",
	"GitGraphView",
]);

function change(
	newFilePath: string,
	oldFilePath: string = newFilePath,
	type: GitFileStatus = GitFileStatus.Modified
): GitFileChange {
	return {
		oldFilePath: oldFilePath,
		newFilePath: newFilePath,
		type: type,
		additions: 1,
		deletions: 1,
	};
}

const noNestedRepos = () => null;

describe("Webview File Tree", () => {
	it("Stores files and folders named after Object.prototype members", () => {
		const files = [
			change("constructor/toString.ts"),
			change("src/__proto__/hasOwnProperty"),
			change("valueOf"),
		];

		const tree = web.buildFileTree(files, null, noNestedRepos);

		const constructorFolder = web.getFileTreeFolder(tree, "constructor");
		expect(constructorFolder).toMatchObject({
			type: "folder",
			name: "constructor",
			folderPath: "constructor",
		});
		expect(web.getFileTreeLeaf(constructorFolder, "toString")).toBeUndefined();
		expect(web.getFileTreeLeaf(constructorFolder, "toString.ts")).toMatchObject({
			type: "file",
			index: 0,
		});
		const protoFolder = web.getFileTreeFolder(web.getFileTreeFolder(tree, "src"), "__proto__");
		expect(protoFolder).toMatchObject({ type: "folder", folderPath: "src/__proto__" });
		expect(web.getFileTreeLeaf(protoFolder, "hasOwnProperty")).toMatchObject({
			type: "file",
			index: 1,
		});
		expect(web.getFileTreeLeaf(tree, "valueOf")).toMatchObject({ type: "file", index: 2 });
		expect(web.getFilesInTree(tree, files).sort()).toEqual([
			"constructor/toString.ts",
			"src/__proto__/hasOwnProperty",
			"valueOf",
		]);
	});

	it("Does not find Object.prototype members in a tree restored from the saved state", () => {
		// The saved state is serialised as JSON, so the restored folders have a prototype again
		const tree = JSON.parse(
			JSON.stringify(web.buildFileTree([change("a/b.txt")], null, noNestedRepos))
		);

		expect(web.getFileTreeFolder(tree, "constructor")).toBeUndefined();
		expect(web.getFileTreeLeaf(tree, "toString")).toBeUndefined();
		expect(web.getChildByPathSegment(tree, "constructor/name", true)).toBeUndefined();
		web.alterFileTreeFolderOpen(tree, "constructor", false);
		web.alterFileTreeFileReviewed(tree, "constructor", false);
		expect(Object.keys(tree.contents)).toEqual(["a"]);
		expect(web.getFileTreeFolder(tree, "a").open).toBe(true);
	});

	it.each([
		[
			"the file is listed first",
			[
				change("a", "a", GitFileStatus.Deleted),
				change("a/b.txt", "a/b.txt", GitFileStatus.Added),
			],
			0,
			1,
		],
		[
			"the folder is listed first",
			[
				change("a/b.txt", "a/b.txt", GitFileStatus.Added),
				change("a", "a", GitFileStatus.Deleted),
			],
			1,
			0,
		],
	])(
		"Keeps a file and a folder with the same name (%s)",
		(_, files, fileIndex, folderFileIndex) => {
			const tree = web.buildFileTree(files, null, noNestedRepos);

			expect(web.getFileTreeLeaf(tree, "a")).toMatchObject({
				type: "file",
				name: "a",
				index: fileIndex,
			});
			expect(web.getFileTreeLeaf(web.getFileTreeFolder(tree, "a"), "b.txt")).toMatchObject({
				type: "file",
				index: folderFileIndex,
			});
			expect(web.getFilesInTree(tree, files).sort()).toEqual(["a", "a/b.txt"]);
			expect(web.getChildByPathSegment(tree, "a", true)).toMatchObject({ type: "file" });
			expect(web.getChildByPathSegment(tree, "a", false)).toMatchObject({ type: "folder" });
		}
	);

	it("Marks the reviewed file, not the folder with the same name", () => {
		const files = [change("a"), change("a/b.txt")];
		const tree = web.buildFileTree(
			files,
			{ id: "x", lastActive: 0, lastViewedFile: null, remainingFiles: ["a", "a/b.txt"] },
			noNestedRepos
		);
		web.calcFileTreeFoldersReviewed(tree);

		web.alterFileTreeFileReviewed(tree, "a", true);

		expect(web.getFileTreeLeaf(tree, "a").reviewed).toBe(true);
		expect(web.getFileTreeLeaf(web.getFileTreeFolder(tree, "a"), "b.txt").reviewed).toBe(false);
		expect(web.getFileTreeFolder(tree, "a").reviewed).toBe(false);
	});

	it("Shows a nested repository as a single entry", () => {
		const files = [change("modules/sub"), change("modules/sub/inner.txt"), change("readme.md")];

		const tree = web.buildFileTree(files, null, (relPath: string) =>
			relPath === "modules/sub" ? "/repo/modules/sub" : null
		);

		const modulesFolder = web.getFileTreeFolder(tree, "modules");
		expect(Object.keys(modulesFolder.contents)).toEqual(["sub"]);
		expect(web.getFileTreeLeaf(modulesFolder, "sub")).toEqual({
			type: "repo",
			name: "sub",
			path: "/repo/modules/sub",
		});
	});
});

describe("Webview View Changes from Parent N", () => {
	it("Numbers the loaded parents of a merge commit like <commit>^<n>", () => {
		const lookup = { p1: 1, p3: 7 };

		expect(web.getComparableMergeParents(["p1", "p2", "p3"], lookup)).toEqual([
			{ number: 1, hash: "p1" },
			{ number: 3, hash: "p3" },
		]);
	});

	it("Has no parents to compare for a commit that is not a merge", () => {
		expect(web.getComparableMergeParents(["p1"], { p1: 1 })).toEqual([]);
		expect(web.getComparableMergeParents([], {})).toEqual([]);
	});

	it("Ignores a parent whose hash is an Object.prototype member", () => {
		expect(web.getComparableMergeParents(["constructor", "p2"], { p2: 2 })).toEqual([
			{ number: 2, hash: "p2" },
		]);
	});
});

describe("Webview Copy All Relative File Paths to Clipboard", () => {
	const files = [
		change("src/main.ts"),
		change("docs/new.md", "src/old.md", GitFileStatus.Renamed),
		change("README.md"),
	];

	it('Copies every path, one per line, with "/" separators', () => {
		expect(web.getRelativeFilePathsToCopy(files, undefined)).toBe(
			"src/main.ts\ndocs/new.md\nREADME.md"
		);
		expect(web.getRelativeFilePathsToCopy(files, "  ")).toBe(
			"src/main.ts\ndocs/new.md\nREADME.md"
		);
	});

	it("Only copies the files shown by the file filter (renamed files also match by their old path)", () => {
		expect(web.getRelativeFilePathsToCopy(files, "src/")).toBe("src/main.ts\ndocs/new.md");
		expect(web.getRelativeFilePathsToCopy(files, "*.MD")).toBe("docs/new.md\nREADME.md");
		expect(web.getRelativeFilePathsToCopy(files, "nothing")).toBe("");
	});

	it("Copies a path only once", () => {
		expect(web.getRelativeFilePathsToCopy([change("a.txt"), change("a.txt")], undefined)).toBe(
			"a.txt"
		);
	});
});

describe("Webview Scope", () => {
	it('Expands "All" into every offered scope', () => {
		expect(Array.from(web.getRepoScope(["all"]))).toStrictEqual([
			"local",
			"remote",
			"reflog",
			"dangling",
		]);
	});

	it("Returns the selected scopes in the order of the Scope dropdown", () => {
		expect(Array.from(web.getRepoScope(["reflog", "local"]))).toStrictEqual([
			"local",
			"reflog",
		]);
		expect(Array.from(web.getRepoScope(["remote"]))).toStrictEqual(["remote"]);
		expect(Array.from(web.getRepoScope(["dangling", "reflog"]))).toStrictEqual([
			"reflog",
			"dangling",
		]);
	});

	it("Falls back to every offered scope when none of the selected scopes is offered", () => {
		expect(Array.from(web.getRepoScope(["unknown"]))).toStrictEqual([
			"local",
			"remote",
			"reflog",
			"dangling",
		]);
	});
});

describe("图谱可达性", () => {
	it("在两万节点的线性历史中遍历祖先和子节点", () => {
		const size = 20000;
		const commits = Array.from({ length: size }, (_, id) => ({
			hash: "commit-" + id,
			stash: null,
			parents: [],
		}));
		const vertices = commits.map((_, id) => ({
			id,
			hasParents: () => id < size - 1,
			isMerge: () => false,
			getParents: (): unknown[] => (id < size - 1 ? [vertices[id + 1]] : []),
			getChildren: (): unknown[] => (id > 0 ? [vertices[id - 1]] : []),
		}));
		const graph = Object.assign(Object.create(web.Graph.prototype), {
			commits,
			vertices,
			commitHead: commits[0].hash,
			dropReachability: new Map(),
			commitLookup: { [commits[0].hash]: 0 },
			muteConfig: { commitsNotAncestorsOfHead: true, mergeCommits: false },
		});

		expect(graph.dropCommitPossible(size - 2)).toBe(true);
		expect(graph.getAllChildren(size - 1)).toHaveLength(size);
		expect(graph.getMutedCommits(commits[0].hash).some(Boolean)).toBe(false);
	});
});

describe("提交图语言", () => {
	it.each([
		["en", "Show All", "Tag: "],
		["zh-CN", "全部", "标签："],
	])("%s 只翻译界面，不改变同名分支和标签的值", (lang, all, tag) => {
		const { GitGraphView } = loadWebviewFunctions(["GitGraphView"], lang);
		const view = Object.assign(Object.create(GitGraphView.prototype), {
			gitBranches: ["Show All"],
			gitTags: ["All"],
			config: { customBranchGlobPatterns: [] },
		});
		const options = view.getBranchOptions(true);
		expect(options[0]).toEqual({ name: all, value: "" });
		expect(options).toContainEqual({ name: "Show All", value: "Show All" });
		expect(options.at(-1)).toMatchObject({ name: tag + "All", value: "refs/tags/All" });
	});
});

describe("提交详情", () => {
	it("查看全部更改使用当前比较方向, 单提交保留根提交信息", () => {
		const view = Object.assign(Object.create(web.GitGraphView.prototype), {
			currentRepo: "/repo",
			commits: [
				{ hash: "new", parents: ["old"] },
				{ hash: "old", parents: [] },
			],
			commitLookup: { new: 0, old: 1 },
			expandedCommit: { commitHash: "new", compareWithHash: "old", compareReversed: true },
		});
		expect(view.getCdvViewAllChangesRequest(view.expandedCommit)).toMatchObject({
			command: "viewAllChanges",
			fromHash: "new",
			toHash: "old",
		});
		expect(
			view.getCdvViewAllChangesRequest({ commitHash: "old", compareWithHash: null })
		).toMatchObject({ command: "viewAllChanges", hasParents: false });
	});

	it("跨页面的文件请求 ID 不复用, 失败和过期回执不改变查看位置", () => {
		const file = change("a");
		const viewed: string[] = [];
		const page = () =>
			Object.assign(Object.create(web.GitGraphView.prototype), {
				expandedCommit: { codeReview: null },
				pendingFileViews: new Map(),
				showLastViewedFile: (path: string) => viewed.push(path),
				saveState: () => {},
			});
		const first = page().trackFileView(file);
		const next = page();
		const second = next.trackFileView(file);
		expect(first.requestId).not.toBe(second.requestId);
		expect(next.finishFileView(first.requestId, null)).toBe(false);
		next.finishFileView(second.requestId, "read error");
		expect(viewed).toEqual([]);
		next.finishFileView(next.trackFileView(file).requestId, null);
		expect(viewed).toEqual(["a"]);
		expect(next.pendingFileViews.size).toBe(0);
	});

	it("重建后只恢复当前评审的文件进度和上次查看位置", () => {
		const { GitGraphView, document } = loadWebviewFunctions(["GitGraphView", "document"]);
		Object.assign(document, { getElementById: () => null });
		const files = [change("a"), change("b")];
		const review = { id: "abc", sessionId: "now", remainingFiles: ["a", "b"] };
		const tree = web.buildFileTree(files, review, noNestedRepos);
		const viewed: string[] = [];
		const view = Object.assign(Object.create(GitGraphView.prototype), {
			currentRepo: "/repo",
			expandedCommit: { fileTree: tree, fileChanges: files, codeReview: review },
			saveState: () => {},
			showLastViewedFile: (path: string) => viewed.push(path),
		});
		const msg = {
			repo: "/repo",
			review: { id: "abc", sessionId: "now" },
			remainingFiles: ["b"],
			lastViewedFile: "a",
		};
		view.applyReviewProgress({ ...msg, review: { id: "abc", sessionId: "old" } });
		expect(review.remainingFiles).toEqual(["a", "b"]);
		view.applyReviewProgress(msg);
		expect(review.remainingFiles).toEqual(["b"]);
		expect(web.getFileTreeLeaf(tree, "a").reviewed).toBe(true);
		expect(viewed).toEqual(["a"]);
	});
});

describe("Webview 请求代次", () => {
	it("旧加载错误不会清空正在加载的图谱", () => {
		const view = Object.assign(Object.create(web.GitGraphView.prototype), {
			currentRepoRefreshState: {
				inProgress: true,
				loadCommitsRefreshId: 3,
				loadRepoInfoRefreshId: 3,
			},
			displayLoadDataError: () => {
				throw new Error("Stale response applied");
			},
		});
		expect(() =>
			view.processLoadRepoInfoResponse({ refreshId: 2, error: "old repository" })
		).not.toThrow();
		expect(() =>
			view.processLoadCommitsResponse({ refreshId: 2, error: "old commits" })
		).not.toThrow();
	});

	it("详情响应必须匹配仓库、请求和当前未提交分组", () => {
		const view = Object.assign(Object.create(web.GitGraphView.prototype), {
			currentRepo: "/repo",
			commitDetailsRequestId: 2,
			uncommittedGroup: "staged",
			expandedCommit: { commitHash: "*", compareWithHash: null },
		});
		expect(
			view.isCurrentCommitDetailsResponse({
				repo: "/repo",
				requestId: 1,
				uncommittedGroup: "staged",
			})
		).toBe(false);
		expect(
			view.isCurrentCommitDetailsResponse({
				repo: "/repo",
				requestId: 2,
				uncommittedGroup: "unstaged",
			})
		).toBe(false);
		expect(
			view.isCurrentCommitDetailsResponse({
				repo: "/repo",
				requestId: 2,
				uncommittedGroup: "staged",
			})
		).toBe(true);
	});
});

beforeAll(() => {
	expect(Object.values(web).every(fn => typeof fn === "function")).toBe(true);
});
