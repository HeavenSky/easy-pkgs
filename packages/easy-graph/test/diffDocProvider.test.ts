import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as vscode from "./mocks/vscode";
vi.mock("vscode", () => import("./mocks/vscode"));
vi.mock("../src/dataSource");
vi.mock("../src/logger");

import * as path from "path";
import { ConfigurationChangeEvent } from "vscode";
import { DataSource } from "../src/dataSource";
import {
	DiffDocProvider,
	DiffSide,
	decodeDiffDocUri,
	encodeDiffDocUri,
	encodePatchDocUri,
} from "../src/diffDocProvider";
import { Logger } from "../src/logger";
import { GitFileStatus } from "../src/types";
import { GitExecutable, INDEX, UNCOMMITTED, viewDiff, viewFileAtRevision } from "../src/utils";
import { EventEmitter } from "../src/utils/event";

let onDidChangeConfiguration: EventEmitter<ConfigurationChangeEvent>;
let onDidChangeGitExecutable: EventEmitter<GitExecutable>;
let logger: Logger;
let dataSource: DataSource;

beforeAll(() => {
	onDidChangeConfiguration = new EventEmitter<ConfigurationChangeEvent>();
	onDidChangeGitExecutable = new EventEmitter<GitExecutable>();
	logger = new Logger();
	dataSource = new DataSource(
		null,
		onDidChangeConfiguration.subscribe,
		onDidChangeGitExecutable.subscribe,
		logger
	);
});

afterAll(() => {
	dataSource.dispose();
	logger.dispose();
	onDidChangeConfiguration.dispose();
	onDidChangeGitExecutable.dispose();
});

describe("DiffDocProvider", () => {
	it("Should construct a DiffDocProvider, provide a document, and be disposed", async () => {
		// Setup
		const uri = encodeDiffDocUri(
			"/repo",
			"path/to/file.txt",
			"1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b",
			GitFileStatus.Modified,
			DiffSide.New
		);
		vi.spyOn(dataSource, "getCommitFile").mockResolvedValueOnce("file-contents");

		// Run
		const diffDocProvider = new DiffDocProvider(dataSource);
		const disposables = diffDocProvider["disposables"];
		const docContents = await diffDocProvider.provideTextDocumentContent(uri);

		// Assert
		expect(docContents).toBe("file-contents");
		expect(diffDocProvider["docs"].size).toBe(1);
		expect(diffDocProvider.onDidChange).toBeTruthy();

		// Run
		diffDocProvider.dispose();

		// Assert
		expect(disposables[0].dispose).toHaveBeenCalled();
		expect(disposables[1].dispose).toHaveBeenCalled();
		expect(diffDocProvider["docs"].size).toBe(0);
	});

	it("索引变更时刷新暂存区文档并重新读取内容", async () => {
		const uri = encodeDiffDocUri(
			"/repo",
			"file.txt",
			INDEX,
			GitFileStatus.Modified,
			DiffSide.New
		);
		vi.spyOn(dataSource, "getIndexPath").mockResolvedValueOnce("/git/worktrees/repo/index");
		const read = vi
			.spyOn(dataSource, "getCommitFile")
			.mockResolvedValueOnce("first")
			.mockResolvedValueOnce("second");
		const watcher = {
			onDidCreate: vi.fn(),
			onDidChange: vi.fn(),
			onDidDelete: vi.fn(),
			dispose: vi.fn(),
		};
		vscode.workspace.createFileSystemWatcher.mockReturnValueOnce(watcher);
		const provider = new DiffDocProvider(dataSource);
		const fire = vi.fn();
		Object.assign(provider["onDidChangeEventEmitter"], { fire });

		try {
			expect(await provider.provideTextDocumentContent(uri)).toBe("first");
			expect(watcher.onDidChange).toHaveBeenCalledTimes(1);
			watcher.onDidChange.mock.calls[0][0]();
			expect(fire).toHaveBeenCalledWith(uri);
			expect(await provider.provideTextDocumentContent(uri)).toBe("second");
			expect(read).toHaveBeenCalledTimes(2);
		} finally {
			provider.dispose();
		}
		expect(watcher.dispose).toHaveBeenCalledOnce();
	});

	it("Should provide the patch of a commit", async () => {
		// Setup
		const uri = encodePatchDocUri("/repo", "1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b");
		const spyOnGetCommitPatch = vi
			.spyOn(dataSource, "getCommitShowPatch")
			.mockResolvedValueOnce("patch-contents");

		// Run
		const diffDocProvider = new DiffDocProvider(dataSource);
		const docContents = await diffDocProvider.provideTextDocumentContent(uri);

		// Assert
		expect(docContents).toBe("patch-contents");
		expect(spyOnGetCommitPatch).toHaveBeenCalledWith(
			"/repo",
			"1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b"
		);
		expect(uri.scheme).toBe(DiffDocProvider.scheme);
		expect(uri.path).toBe("1a2b3c4.diff"); // Abbreviated to the default core.abbrev of easy-graph.builtin
		expect(decodeDiffDocUri(uri)).toStrictEqual({
			filePath: "",
			commit: "1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b",
			repo: "/repo",
			exists: true,
			patch: true,
		});

		// Teardown
		diffDocProvider.dispose();
	});

	it("Should remove a cached document once it is closed", async () => {
		// Setup
		const uri = encodeDiffDocUri(
			"/repo",
			"path/to/file.txt",
			"1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b",
			GitFileStatus.Modified,
			DiffSide.New
		);
		vi.spyOn(dataSource, "getCommitFile").mockResolvedValueOnce("file-contents");

		let closeTextDocument: (doc: { uri: vscode.Uri }) => void;
		vscode.workspace.onDidCloseTextDocument.mockImplementationOnce(
			(callback: (_: { uri: vscode.Uri }) => void) => {
				closeTextDocument = callback;
				return { dispose: vi.fn() };
			}
		);

		// Run
		const diffDocProvider = new DiffDocProvider(dataSource);
		const docContents = await diffDocProvider.provideTextDocumentContent(uri);

		// Assert
		expect(docContents).toBe("file-contents");
		expect(diffDocProvider["docs"].size).toBe(1);

		// Run
		closeTextDocument!({ uri: uri });

		// Assert
		expect(diffDocProvider["docs"].size).toBe(0);

		// Teardown
		diffDocProvider.dispose();
	});

	it("Should reuse a cached document if it exists", async () => {
		// Setup
		const uri = encodeDiffDocUri(
			"/repo",
			"path/to/file.txt",
			"1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b",
			GitFileStatus.Modified,
			DiffSide.New
		);
		const spyOnGetCommitFile = vi.spyOn(dataSource, "getCommitFile");
		spyOnGetCommitFile.mockResolvedValueOnce("file-contents");

		// Run
		const diffDocProvider = new DiffDocProvider(dataSource);
		const docContents1 = await diffDocProvider.provideTextDocumentContent(uri);
		const docContents2 = await diffDocProvider.provideTextDocumentContent(uri);

		// Assert
		expect(docContents1).toBe("file-contents");
		expect(docContents2).toBe("file-contents");
		expect(spyOnGetCommitFile).toHaveBeenCalledTimes(1);

		// Teardown
		diffDocProvider.dispose();
	});

	it("Should return an empty document if requested", async () => {
		// Setup
		const uri = encodeDiffDocUri(
			"/repo",
			"path/to/file.txt",
			UNCOMMITTED,
			GitFileStatus.Deleted,
			DiffSide.New
		);

		// Run
		const diffDocProvider = new DiffDocProvider(dataSource);
		const docContents = await diffDocProvider.provideTextDocumentContent(uri);

		// Assert
		expect(docContents).toBe("");

		// Teardown
		diffDocProvider.dispose();
	});

	it("历史内容读取失败必须传到单文件和 Diff 请求，不能打开空白编辑器", async () => {
		const provider = new DiffDocProvider(dataSource);
		const uri = encodeDiffDocUri("/repo", "a", "abc", GitFileStatus.Modified, DiffSide.New);
		const read = vi.spyOn(dataSource, "getCommitFile").mockRejectedValue("error-message");
		vscode.workspace.openTextDocument.mockImplementation((uri: vscode.Uri) =>
			provider.provideTextDocumentContent(uri)
		);
		try {
			await expect(provider.provideTextDocumentContent(uri)).rejects.toThrow(
				"Unable to retrieve file: error-message"
			);
			expect(await viewFileAtRevision("/repo", "abc", "a")).not.toBeNull();
			expect(
				await viewDiff("/repo", "abc", "abc", "a", "a", GitFileStatus.Added)
			).not.toBeNull();
			expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
			read.mockResolvedValueOnce("");
			vscode.commands.executeCommand.mockResolvedValueOnce(undefined);
			expect(await viewDiff("/repo", "abc", "abc", "a", "a", GitFileStatus.Added)).toBeNull();
			expect(vscode.commands.executeCommand).toHaveBeenCalledOnce();
		} finally {
			read.mockReset();
			vscode.workspace.openTextDocument.mockReset();
			provider.dispose();
		}
	});
});

describe("encodeDiffDocUri", () => {
	it("Should return a file URI if requested on uncommitted changes and it is not deleted", () => {
		// Run
		const uri = encodeDiffDocUri(
			"/repo",
			"path/to/file.txt",
			UNCOMMITTED,
			GitFileStatus.Added,
			DiffSide.New
		);

		// Assert
		expect(uri.scheme).toBe("file");
		expect(uri.fsPath).toBe(path.join("/repo", "path/to/file.txt"));
	});

	it("Should return an empty file URI if requested on a file displayed on the old side of the diff, and it is added", () => {
		// Run
		const uri = encodeDiffDocUri(
			"/repo",
			"path/to/file.txt",
			"1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b",
			GitFileStatus.Added,
			DiffSide.Old
		);

		// Assert
		expect(uri.scheme).toBe("easy-graph");
		expect(uri.fsPath).toBe("file");
		expect(uri.query).toBe(
			"eyJmaWxlUGF0aCI6InBhdGgvdG8vZmlsZS50eHQiLCJjb21taXQiOiIxYTJiM2M0ZDVlNmYxYTJiM2M0ZDVlNmYxYTJiM2M0ZDVlNmYxYTJiIiwicmVwbyI6Ii9yZXBvIiwiZXhpc3RzIjpmYWxzZX0="
		);
	});

	it("Should return an empty file URI if requested on a file displayed on the new side of the diff, and it is deleted", () => {
		// Run
		const uri = encodeDiffDocUri(
			"/repo",
			"path/to/file.txt",
			"1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b",
			GitFileStatus.Deleted,
			DiffSide.New
		);

		// Assert
		expect(uri.scheme).toBe("easy-graph");
		expect(uri.fsPath).toBe("file");
		expect(uri.query).toBe(
			"eyJmaWxlUGF0aCI6InBhdGgvdG8vZmlsZS50eHQiLCJjb21taXQiOiIxYTJiM2M0ZDVlNmYxYTJiM2M0ZDVlNmYxYTJiM2M0ZDVlNmYxYTJiIiwicmVwbyI6Ii9yZXBvIiwiZXhpc3RzIjpmYWxzZX0="
		);
	});

	it("Should return a easy-graph URI with the provided file extension", () => {
		// Run
		const uri = encodeDiffDocUri(
			"/repo",
			"path/to/file.txt",
			"1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b",
			GitFileStatus.Modified,
			DiffSide.New
		);

		// Assert
		expect(uri.scheme).toBe("easy-graph");
		expect(uri.fsPath).toBe("file.txt");
		expect(uri.query).toBe(
			"eyJmaWxlUGF0aCI6InBhdGgvdG8vZmlsZS50eHQiLCJjb21taXQiOiIxYTJiM2M0ZDVlNmYxYTJiM2M0ZDVlNmYxYTJiM2M0ZDVlNmYxYTJiIiwicmVwbyI6Ii9yZXBvIiwiZXhpc3RzIjp0cnVlfQ=="
		);
	});

	it("Should return a easy-graph URI with no file extension when it is not provided", () => {
		// Run
		const uri = encodeDiffDocUri(
			"/repo",
			"path/to/file",
			"1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b",
			GitFileStatus.Modified,
			DiffSide.New
		);

		// Assert
		expect(uri.scheme).toBe("easy-graph");
		expect(uri.fsPath).toBe("file");
		expect(uri.query).toBe(
			"eyJmaWxlUGF0aCI6InBhdGgvdG8vZmlsZSIsImNvbW1pdCI6IjFhMmIzYzRkNWU2ZjFhMmIzYzRkNWU2ZjFhMmIzYzRkNWU2ZjFhMmIiLCJyZXBvIjoiL3JlcG8iLCJleGlzdHMiOnRydWV9"
		);
	});
});

describe("decodeDiffDocUri", () => {
	it("Should return the parsed DiffDocUriData from the URI", () => {
		// Run
		const value = decodeDiffDocUri(
			vscode.Uri.file("file.txt").with({
				scheme: "easy-graph",
				query: "eyJmaWxlUGF0aCI6InBhdGgvdG8vZmlsZS50eHQiLCJjb21taXQiOiIxYTJiM2M0ZDVlNmYxYTJiM2M0ZDVlNmYxYTJiM2M0ZDVlNmYxYTJiIiwicmVwbyI6Ii9yZXBvIiwiZXhpc3RzIjp0cnVlfQ==",
			})
		);

		// Assert
		expect(value).toStrictEqual({
			filePath: "path/to/file.txt",
			commit: "1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b",
			repo: "/repo",
			exists: true,
		});
	});
});
