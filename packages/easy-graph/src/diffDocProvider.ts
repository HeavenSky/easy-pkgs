import * as path from "path";
import * as vscode from "vscode";
import { DataSource } from "./dataSource";
import { GitFileStatus } from "./types";
import { INDEX, UNCOMMITTED, abbrevCommit, getPathFromStr, showErrorMessage } from "./utils";
import { Disposable, toDisposable } from "./utils/disposable";

export const enum DiffSide {
	Old,
	New,
}

/**
 * Manages providing a specific revision of a repository file for use in the Visual Studio Code Diff View.
 */
export class DiffDocProvider extends Disposable implements vscode.TextDocumentContentProvider {
	public static scheme = "easy-graph";
	private readonly dataSource: DataSource;
	private readonly docs = new Map<string, DiffDocument>();
	private readonly indexWatches = new Map<
		string,
		{ uris: Map<string, vscode.Uri>; watcher?: vscode.FileSystemWatcher }
	>();
	private readonly onDidChangeEventEmitter = new vscode.EventEmitter<vscode.Uri>();

	/**
	 * Creates the Git Graph Diff Document Provider.
	 * @param dataSource The Git Graph DataSource instance.
	 */
	constructor(dataSource: DataSource) {
		super();
		this.dataSource = dataSource;

		this.registerDisposables(
			vscode.workspace.onDidCloseTextDocument(doc => {
				const key = doc.uri.toString();
				this.docs.delete(key);
				for (const [repo, entry] of this.indexWatches) {
					if (entry.uris.delete(key) && entry.uris.size === 0) {
						entry.watcher?.dispose();
						this.indexWatches.delete(repo);
					}
				}
			}),
			this.onDidChangeEventEmitter,
			toDisposable(() => {
				this.docs.clear();
				for (const entry of this.indexWatches.values()) entry.watcher?.dispose();
				this.indexWatches.clear();
			})
		);
	}

	/**
	 * An event to signal a resource has changed.
	 */
	get onDidChange() {
		return this.onDidChangeEventEmitter.event;
	}

	/**
	 * Provides the content of a text document at a specific Git revision.
	 * @param uri The `easy-graph://file.ext?encoded-data` URI.
	 * @returns The content of the text document.
	 */
	public provideTextDocumentContent(uri: vscode.Uri): string | Thenable<string> {
		const document = this.docs.get(uri.toString());
		if (document) {
			return document.value;
		}

		const request = decodeDiffDocUri(uri);
		if (!request.exists) {
			// Return empty file (used for one side of added / deleted file diff)
			return "";
		}

		const isIndex = request.commit === INDEX && request.patch !== true;
		if (isIndex) this.watchIndex(request.repo, uri);

		return (
			request.patch === true
				? this.dataSource.getCommitShowPatch(request.repo, request.commit)
				: this.dataSource.getCommitFile(request.repo, request.commit, request.filePath)
		).then(
			contents => {
				const document = new DiffDocument(contents);
				if (!isIndex) this.docs.set(uri.toString(), document);
				return document.value;
			},
			errorMessage => {
				showErrorMessage(vscode.l10n.t("Unable to retrieve file: {0}", errorMessage));
				return "";
			}
		);
	}

	private watchIndex(repo: string, uri: vscode.Uri) {
		const current = this.indexWatches.get(repo);
		if (current !== undefined) {
			current.uris.set(uri.toString(), uri);
			return;
		}

		const entry: { uris: Map<string, vscode.Uri>; watcher?: vscode.FileSystemWatcher } = {
			uris: new Map([[uri.toString(), uri]]),
		};
		this.indexWatches.set(repo, entry);
		void this.dataSource
			.getIndexPath(repo)
			.then(indexPath => {
				if (this.indexWatches.get(repo) !== entry) return;
				const watcher = vscode.workspace.createFileSystemWatcher(
					new vscode.RelativePattern(
						vscode.Uri.file(path.dirname(indexPath)),
						path.basename(indexPath)
					)
				);
				entry.watcher = watcher;
				const refresh = () => {
					for (const openUri of entry.uris.values())
						this.onDidChangeEventEmitter.fire(openUri);
				};
				watcher.onDidCreate(refresh);
				watcher.onDidChange(refresh);
				watcher.onDidDelete(refresh);
			})
			.catch(() => {
				if (this.indexWatches.get(repo) === entry) this.indexWatches.delete(repo);
			});
	}
}

/**
 * Represents the content of a Diff Document.
 */
class DiffDocument {
	private readonly body: string;

	/**
	 * Creates a Diff Document with the specified content.
	 * @param body The content of the document.
	 */
	constructor(body: string) {
		this.body = body;
	}

	/**
	 * Get the content of the Diff Document.
	 */
	get value() {
		return this.body;
	}
}

/* Encoding and decoding URI's */

/**
 * Represents the data passed through `easy-graph://file.ext?encoded-data` URI's by the DiffDocProvider.
 */
type DiffDocUriData = {
	filePath: string;
	commit: string;
	repo: string;
	exists: boolean;
	patch?: boolean; // TRUE => The document is the patch of the commit
};

/**
 * Produce the URI of a file to be used in the Visual Studio Diff View.
 * @param repo The repository the file is within.
 * @param filePath The path of the file.
 * @param commit The commit hash specifying the revision of the file.
 * @param type The Git file status of the change.
 * @param diffSide The side of the Diff View that this URI will be displayed on.
 * @returns A URI of the form `easy-graph://file.ext?encoded-data` or `file://path/file.ext`
 */
export function encodeDiffDocUri(
	repo: string,
	filePath: string,
	commit: string,
	type: GitFileStatus,
	diffSide: DiffSide
): vscode.Uri {
	if (commit === UNCOMMITTED && type !== GitFileStatus.Deleted) {
		return vscode.Uri.file(path.join(repo, filePath));
	}

	const fileDoesNotExist =
		(diffSide === DiffSide.Old && type === GitFileStatus.Added) ||
		(diffSide === DiffSide.New && type === GitFileStatus.Deleted);
	const data: DiffDocUriData = {
		filePath: getPathFromStr(filePath),
		commit: commit,
		repo: repo,
		exists: !fileDoesNotExist,
	};

	let extension: string;
	if (fileDoesNotExist) {
		extension = "";
	} else {
		const extIndex = data.filePath.indexOf(".", data.filePath.lastIndexOf("/") + 1);
		extension = extIndex > -1 ? data.filePath.substring(extIndex) : "";
	}

	return vscode.Uri.file("file" + extension).with({
		scheme: DiffDocProvider.scheme,
		query: Buffer.from(JSON.stringify(data)).toString("base64"),
	});
}

/**
 * Produce the URI of a readonly document containing the patch of a commit.
 * @param repo The repository the commit is in.
 * @param commitHash The commit hash.
 * @returns A URI of the form `easy-graph://<abbreviated hash>.diff?encoded-data`
 */
export function encodePatchDocUri(repo: string, commitHash: string): vscode.Uri {
	const data: DiffDocUriData = {
		filePath: "",
		commit: commitHash,
		repo: repo,
		exists: true,
		patch: true,
	};
	return vscode.Uri.file(abbrevCommit(commitHash) + ".diff").with({
		scheme: DiffDocProvider.scheme,
		query: Buffer.from(JSON.stringify(data)).toString("base64"),
	});
}

/**
 * Decode the data from a `easy-graph://file.ext?encoded-data` URI.
 * @param uri The URI to decode data from.
 * @returns The decoded DiffDocUriData.
 */
export function decodeDiffDocUri(uri: vscode.Uri): DiffDocUriData {
	return JSON.parse(Buffer.from(uri.query, "base64").toString());
}
