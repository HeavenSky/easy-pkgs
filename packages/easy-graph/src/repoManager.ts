import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { getConfig, getRepoScopeFromLegacyOverrides } from "./config";
import { DataSource } from "./dataSource";
import { DEFAULT_REPO_STATE, ExtensionState } from "./extensionState";
import { Logger } from "./logger";
import {
	BooleanOverride,
	ErrorInfo,
	FileViewType,
	GitRepoSet,
	GitRepoState,
	PullRequestConfig,
	PullRequestConfigBase,
	PullRequestProvider,
	RepoCommitOrdering,
	RepoScopeOption,
} from "./types";
import {
	evalPromises,
	getPathFromStr,
	getPathFromUri,
	getRepoName,
	pathWithTrailingSlash,
	realpath,
	showErrorMessage,
	showInformationMessage,
} from "./utils";
import { BufferedQueue } from "./utils/bufferedQueue";
import { Disposable, toDisposable } from "./utils/disposable";
import { Event, EventEmitter } from "./utils/event";

export interface RepoChangeEvent {
	readonly repos: GitRepoSet;
	readonly numRepos: number;
	readonly loadRepo: string | null;
}

/**
 * Detects and manages repositories in Git Graph.
 */
export class RepoManager extends Disposable {
	private readonly dataSource: DataSource;
	private readonly extensionState: ExtensionState;
	private readonly logger: Logger;

	private repos: GitRepoSet;
	private readonly disabledRepos: GitRepoSet = {};
	private maxDepthOfRepoSearch: number;
	private repoSearchExclude: RegExp[] | null = null;

	private readonly folderWatchers: { [workspace: string]: vscode.FileSystemWatcher } = {};
	private readonly configWatcher: vscode.FileSystemWatcher;

	private readonly repoEventEmitter: EventEmitter<RepoChangeEvent>;

	private readonly onWatcherCreateQueue: BufferedQueue<string>;
	private readonly onWatcherChangeQueue: BufferedQueue<string>;
	private readonly checkRepoConfigQueue: BufferedQueue<string>;
	private readonly checkRepoSubmodulesQueue: BufferedQueue<string>;

	/**
	 * Creates the Git Graph Repository Manager, and runs startup tasks.
	 * @param dataSource The Git Graph DataSource instance.
	 * @param extensionState The Git Graph ExtensionState instance.
	 * @param logger The Git Graph Logger instance.
	 */
	constructor(
		dataSource: DataSource,
		extensionState: ExtensionState,
		onDidChangeConfiguration: Event<vscode.ConfigurationChangeEvent>,
		logger: Logger
	) {
		super();
		this.dataSource = dataSource;
		this.extensionState = extensionState;
		this.logger = logger;
		this.repos = extensionState.getRepos();
		for (const repo of extensionState.getIgnoredRepos()) {
			this.disabledRepos[repo] = this.repos[repo] ?? { ...DEFAULT_REPO_STATE };
			delete this.repos[repo];
		}
		this.maxDepthOfRepoSearch = getConfig().maxDepthOfRepoSearch;

		this.configWatcher = vscode.workspace.createFileSystemWatcher(
			"**/.vscode/vscode-git-graph.json"
		);
		this.configWatcher.onDidCreate(this.onConfigWatcherCreateOrChange.bind(this));
		this.configWatcher.onDidChange(this.onConfigWatcherCreateOrChange.bind(this));

		this.repoEventEmitter = new EventEmitter<RepoChangeEvent>();

		this.onWatcherCreateQueue = new BufferedQueue<string>(
			this.processOnWatcherCreateEvent.bind(this),
			this.sendRepos.bind(this)
		);
		this.onWatcherChangeQueue = new BufferedQueue<string>(
			this.processOnWatcherChangeEvent.bind(this),
			this.sendRepos.bind(this)
		);
		this.checkRepoConfigQueue = new BufferedQueue<string>(
			this.checkRepoForNewConfig.bind(this),
			this.sendRepos.bind(this)
		);
		this.checkRepoSubmodulesQueue = new BufferedQueue<string>(
			this.searchRepoForSubmodules.bind(this),
			this.sendRepos.bind(this)
		);

		this.startupTasks();

		this.registerDisposables(
			// Monitor changes to the workspace folders to:
			// - search added folders for repositories
			// - remove repositories within deleted folders
			// - apply changes to the order of workspace folders
			vscode.workspace.onDidChangeWorkspaceFolders(async e => {
				let changes = false,
					path;
				if (e.added.length > 0) {
					for (let i = 0; i < e.added.length; i++) {
						path = getPathFromUri(e.added[i].uri);
						if (await this.searchDirectoryForRepos(path, this.maxDepthOfRepoSearch))
							changes = true;
						this.startWatchingFolder(path);
					}
				}
				if (e.removed.length > 0) {
					for (let i = 0; i < e.removed.length; i++) {
						path = getPathFromUri(e.removed[i].uri);
						if (this.removeReposWithinFolder(path)) changes = true;
						this.stopWatchingFolder(path);
					}
				}
				if (this.updateReposWorkspaceFolderIndex()) {
					this.saveRepos();
					changes = true;
				}

				if (changes) {
					this.sendRepos();
				}
			}),

			// Monitor changes to the maxDepthOfRepoSearch Extension Setting, and trigger a new search if needed
			onDidChangeConfiguration(event => {
				if (event.affectsConfiguration("easy-graph.maxDepthOfRepoSearch")) {
					this.maxDepthOfRepoSearchChanged();
				}
				if (event.affectsConfiguration("easy-graph.repoSearchExclude")) {
					this.repoSearchExclude = null;
				}
				if (event.affectsConfiguration("easy-graph.repositories")) {
					this.addConfiguredRepos().then(changed => {
						if (changed) this.sendRepos();
					});
				}
			}),

			// Dispose the Repository Event Emitter when disposed
			this.repoEventEmitter,

			// Dispose the configWatcher
			this.configWatcher,

			// Dispose the onWatcherCreateQueue
			this.onWatcherCreateQueue,

			// Dispose the onWatcherChangeQueue
			this.onWatcherChangeQueue,

			// Dispose the checkRepoConfigQueue,
			this.checkRepoConfigQueue,

			// Dispose the checkRepoSubmodulesQueue
			this.checkRepoSubmodulesQueue,

			// Stop watching folders when disposed
			toDisposable(() => {
				const folders = Object.keys(this.folderWatchers);
				for (let i = 0; i < folders.length; i++) {
					this.stopWatchingFolder(folders[i]);
				}
			})
		);
	}

	/**
	 * Get the Event that can be used to subscribe to updates when the repositories available in Git Graph change.
	 */
	get onDidChangeRepos() {
		return this.repoEventEmitter.subscribe;
	}

	/**
	 * Apply the new value of `easy-graph.maxDepthOfRepoSearch` to the RepoManager.
	 */
	private maxDepthOfRepoSearchChanged() {
		const newDepth = getConfig().maxDepthOfRepoSearch;
		if (newDepth > this.maxDepthOfRepoSearch) {
			this.maxDepthOfRepoSearch = newDepth;
			this.searchWorkspaceForRepos();
		} else {
			this.maxDepthOfRepoSearch = newDepth;
		}
	}

	/**
	 * Run various startup tasks when Git Graph is activated.
	 */
	private async startupTasks() {
		this.removeReposNotInWorkspace();
		if (this.updateReposWorkspaceFolderIndex()) {
			this.saveRepos();
		}
		if (!(await this.checkReposExist())) {
			// On startup, ensure that sendRepo is called (even if no changes were made)
			this.sendRepos();
		}
		this.checkReposForNewConfig();
		await this.searchWorkspaceForRepos();
		this.startWatchingFolders();
	}

	/**
	 * Add the repositories declared in the `easy-graph.repositories` Extension Setting.
	 */
	private async addConfiguredRepos() {
		let changes = false;
		const paths = getConfiguredRepoPaths();
		for (let i = 0; i < paths.length; i++) {
			const root = await this.dataSource.repoRoot(paths[i]);
			if (root === null) {
				this.logger.logError(
					'The path "' +
						paths[i] +
						'" in "easy-graph.repositories" is not a Git repository.'
				);
				continue;
			}
			if (this.isKnownRepo(root)) continue;
			if (await this.addRepo(root)) changes = true;
		}
		return changes;
	}

	/**
	 * Remove any repositories that are no longer in the current workspace.
	 */
	private removeReposNotInWorkspace() {
		const workspaceFolderInfo = getWorkspaceFolderInfoForRepoInclusionMapping();
		const rootsExact = workspaceFolderInfo.rootsExact,
			rootsFolder = workspaceFolderInfo.rootsFolder,
			repoPaths = Object.keys(this.repos);
		const configuredRepos = getConfiguredRepoPaths();
		for (let i = 0; i < repoPaths.length; i++) {
			const repoPathFolder = pathWithTrailingSlash(repoPaths[i]);
			if (configuredRepos.includes(repoPaths[i])) continue; // Declared in "easy-graph.repositories", so it's kept even if it's outside of the workspace
			if (
				rootsExact.indexOf(repoPaths[i]) === -1 &&
				!rootsFolder.find(root => repoPaths[i].startsWith(root)) &&
				!rootsExact.find(root => root.startsWith(repoPathFolder))
			) {
				this.removeRepo(repoPaths[i]);
			}
		}
	}

	/**
	 * Register a new repository with Git Graph.
	 * @param path The path of the repository.
	 * @param loadRepo If TRUE and the Git Graph View is visible, load the Git Graph View with the repository being registered.
	 */
	public async registerRepo(
		path: string,
		loadRepo: boolean
	): Promise<{ root: string | null; error: string | null }> {
		const result = await this.registerPath(path, false);
		if (result.root !== null) this.sendRepos(loadRepo ? result.root : null);
		return result;
	}

	public async registerRepos(paths: string[], enableOnly: boolean) {
		const errors: string[] = [];
		let added = 0;
		for (const path of paths) {
			const result = await this.registerPath(path, enableOnly);
			if (result.error !== null) errors.push(result.error);
			else added++;
		}
		if (added > 0) this.sendRepos();
		return { added, errors };
	}

	private async registerPath(path: string, enableOnly: boolean) {
		const root = await this.dataSource.repoRoot(path);
		if (root === null || (enableOnly && (root !== path || !this.disabledRepos[root]))) {
			return {
				root: null,
				error:
					vscode.l10n.t('The folder "') +
					path +
					vscode.l10n.t('" is not a Git repository.'),
			};
		} else if (typeof this.repos[root] !== "undefined") {
			return {
				root: null,
				error:
					vscode.l10n.t('The folder "') +
					path +
					vscode.l10n.t('" is contained within the known repository "') +
					root +
					'".',
			};
		} else {
			const saved = this.disabledRepos[root];
			if (saved) {
				const disabled = { ...this.disabledRepos };
				delete disabled[root];
				const error = await this.persistMembership(
					{ ...this.repos, [root]: saved },
					disabled
				);
				if (error) return { root: null, error };
				delete this.disabledRepos[root];
			}
			if (!(await this.addRepo(root, saved))) {
				return { root: null, error: vscode.l10n.t("Unable to save the repository list.") };
			}
			return { root, error: null };
		}
	}

	public getDisabledRepos() {
		return { ...this.disabledRepos };
	}

	public async hideRepos(paths: string[], action: "disable" | "remove") {
		const changed = new Set<string>();
		const active = { ...this.repos };
		const disabled = { ...this.disabledRepos };
		for (const repo of paths) {
			if (action === "disable") {
				if (!active[repo]) continue;
				disabled[repo] = active[repo];
			} else {
				if (!active[repo] && !disabled[repo]) continue;
				delete disabled[repo];
			}
			delete active[repo];
			changed.add(repo);
		}
		if (changed.size === 0) return changed;
		const error = await this.persistMembership(active, disabled);
		if (error) {
			showErrorMessage(error);
			return null;
		}
		for (const repo of changed) {
			if (disabled[repo]) this.disabledRepos[repo] = disabled[repo];
			else delete this.disabledRepos[repo];
			delete this.repos[repo];
		}
		this.sendRepos();
		return changed;
	}

	private async persistMembership(active: GitRepoSet, disabled: GitRepoSet) {
		const error = await this.extensionState.saveRepos({ ...disabled, ...active });
		if (error) return error;

		const ignoredError = await this.extensionState.setIgnoredRepos(Object.keys(disabled));
		if (ignoredError) {
			// 两个工作区键分开写入, 第二次失败时恢复原列表, 避免重启后丢失被移除的仓库设置.
			await this.saveRepos();
			return ignoredError;
		}
		return null;
	}

	private async saveRepos() {
		const error = await this.extensionState.saveRepos({ ...this.disabledRepos, ...this.repos });
		if (error) showErrorMessage(error);
		return error;
	}

	/**
	 * Get a set of all known repositories in the current workspace.
	 * @returns The set of repositories.
	 */
	public getRepos() {
		return Object.assign({}, this.repos);
	}

	/**
	 * Get the number of all known repositories in the current workspace.
	 * @returns The number of repositories.
	 */
	public getNumRepos() {
		return Object.keys(this.repos).length;
	}

	/**
	 * Get the repository that contains the specified file.
	 * @param path The path of the file.
	 * @returns The path of the repository containing the file, or NULL if no known repository contains the file.
	 */
	public getRepoContainingFile(path: string) {
		let repoPaths = Object.keys(this.repos),
			repo = null;
		for (let i = 0; i < repoPaths.length; i++) {
			if (
				path.startsWith(pathWithTrailingSlash(repoPaths[i])) &&
				(repo === null || repo.length < repoPaths[i].length)
			)
				repo = repoPaths[i];
		}
		return repo;
	}

	/**
	 * Get all known repositories that are contained in the specified folder.
	 * @param path The path of the folder.
	 * @returns An array of the paths of all known repositories contained in the specified folder.
	 */
	private getReposInFolder(path: string) {
		let pathFolder = pathWithTrailingSlash(path),
			repoPaths = Object.keys(this.repos),
			reposInFolder: string[] = [];
		for (let i = 0; i < repoPaths.length; i++) {
			if (repoPaths[i] === path || repoPaths[i].startsWith(pathFolder))
				reposInFolder.push(repoPaths[i]);
		}
		return reposInFolder;
	}

	/**
	 * Get the path of the known repository matching the specified repository path (checking symbolic links if necessary).
	 * @param repo The path of the repository.
	 * @returns The path of the known repository, or NULL if the specified repository is unknown.
	 */
	public async getKnownRepo(repo: string) {
		if (this.isKnownRepo(repo)) {
			// The path is already known as a repo
			return repo;
		}

		// Check to see if a known repository contains a symlink that resolves the repo
		let canonicalRepo = await realpath(repo);
		let repoPaths = Object.keys(this.repos);
		for (let i = 0; i < repoPaths.length; i++) {
			if (canonicalRepo === (await realpath(repoPaths[i]))) {
				return repoPaths[i];
			}
		}

		// Repo is unknown
		return null;
	}

	/**
	 * Check to see if a repository exactly matches a known repository.
	 * @param repo The path of the repository to check.
	 * @returns TRUE => Known repository, FALSE => Unknown repository.
	 */
	public isKnownRepo(repo: string) {
		return typeof this.repos[repo] !== "undefined";
	}

	/**
	 * Add a new repository to Git Graph.
	 * @param repo The path of the repository.
	 * @param saved 禁用前保存的仓库设置.
	 * @returns TRUE => The repository was added, FALSE => The repository is ignored and couldn't be added.
	 */
	private async addRepo(repo: string, saved?: GitRepoState) {
		if (this.disabledRepos[repo]) {
			return false;
		} else {
			this.repos[repo] = saved ?? { ...DEFAULT_REPO_STATE };
			this.updateReposWorkspaceFolderIndex(repo);
			if (!saved && (await this.saveRepos())) {
				delete this.repos[repo];
				return false;
			}
			this.logger.log("Added new repo: " + repo);
			await this.checkRepoForNewConfig(repo, !saved);
			await this.searchRepoForSubmodules(repo);
			return true;
		}
	}

	/**
	 * Remove a known repository from Git Graph.
	 * @param repo The path of the repository.
	 */
	private removeRepo(repo: string) {
		delete this.repos[repo];
		this.saveRepos();
		this.logger.log("Removed repo: " + repo);
	}

	/**
	 * Remove all repositories that are contained within the specified folder.
	 * @param path The path of the folder.
	 * @returns TRUE => At least one repository was removed, FALSE => No repositories were removed.
	 */
	private removeReposWithinFolder(path: string) {
		let reposInFolder = this.getReposInFolder(path);
		for (let i = 0; i < reposInFolder.length; i++) {
			this.removeRepo(reposInFolder[i]);
		}
		return reposInFolder.length > 0;
	}

	/**
	 * Checks if the specified path is within a known repository.
	 * @param path The path to check.
	 * @returns TRUE => Path is within a known repository, FALSE => Path isn't within a known repository.
	 */
	private isDirectoryWithinRepos(path: string) {
		let repoPaths = Object.keys(this.repos);
		for (let i = 0; i < repoPaths.length; i++) {
			if (path === repoPaths[i] || path.startsWith(pathWithTrailingSlash(repoPaths[i])))
				return true;
		}
		return false;
	}

	/**
	 * Send the latest set of known repositories to subscribers as they have changed.
	 * @param loadRepo The optional path of a repository to load in the Git Graph View.
	 */
	private sendRepos(loadRepo: string | null = null) {
		this.repoEventEmitter.emit({
			repos: this.getRepos(),
			numRepos: this.getNumRepos(),
			loadRepo: loadRepo,
		});
	}

	/**
	 * Check that all known repositories still exist. If they don't, remove them.
	 * @returns TRUE => At least one repository was removed or transferred, FALSE => No repositories were removed.
	 */
	public checkReposExist() {
		let repoPaths = Object.keys(this.repos),
			changes = false;
		return evalPromises(repoPaths, 3, path => this.dataSource.repoRoot(path, true))
			.then(results => {
				for (let i = 0; i < repoPaths.length; i++) {
					const root = results[i];
					if (!this.isKnownRepo(repoPaths[i])) continue;
					if (root === null || (root !== undefined && this.disabledRepos[root])) {
						this.removeRepo(repoPaths[i]);
						changes = true;
					} else if (root !== undefined && repoPaths[i] !== root) {
						this.transferRepoState(repoPaths[i], root);
						changes = true;
					}
				}
			})
			.catch(() => {})
			.then(() => {
				if (changes) {
					this.sendRepos();
				}
				return changes;
			});
	}

	/**
	 * Update each repositories workspaceFolderIndex based on the current workspace.
	 * @param repo If provided, only update this specific repository.
	 * @returns TRUE => At least one repository was changed, FALSE => No repositories were changed.
	 */
	private updateReposWorkspaceFolderIndex(repo: string | null = null) {
		const workspaceFolderInfo = getWorkspaceFolderInfoForRepoInclusionMapping();
		const rootsExact = workspaceFolderInfo.rootsExact,
			rootsFolder = workspaceFolderInfo.rootsFolder,
			workspaceFolders = workspaceFolderInfo.workspaceFolders;
		const repoPaths =
			repo !== null && this.isKnownRepo(repo) ? [repo] : Object.keys(this.repos);
		let changes = false,
			rootIndex: number,
			workspaceFolderIndex: number | null;
		for (let i = 0; i < repoPaths.length; i++) {
			rootIndex = rootsExact.indexOf(repoPaths[i]);
			if (rootIndex === -1) {
				// Find a workspace folder that contains the repository
				rootIndex = rootsFolder.findIndex(root => repoPaths[i].startsWith(root));
			}
			if (rootIndex === -1) {
				// Find a workspace folder that is contained within the repository
				const repoPathFolder = pathWithTrailingSlash(repoPaths[i]);
				rootIndex = rootsExact.findIndex(root => root.startsWith(repoPathFolder));
			}
			workspaceFolderIndex = rootIndex > -1 ? workspaceFolders[rootIndex].index : null;
			if (this.repos[repoPaths[i]].workspaceFolderIndex !== workspaceFolderIndex) {
				this.repos[repoPaths[i]].workspaceFolderIndex = workspaceFolderIndex;
				changes = true;
			}
		}
		return changes;
	}

	/**
	 * Set the state of a known repository.
	 * @param repo The repository the state belongs to.
	 * @param state The state.
	 */
	public setRepoState(repo: string, state: Partial<GitRepoState>) {
		if (!this.isKnownRepo(repo)) return false;
		this.repos[repo] = { ...this.repos[repo], ...state };
		this.saveRepos();
		return true;
	}

	/**
	 * Transfer the repository state from one known repository to another.
	 * @param oldRepo The repository to transfer the state from.
	 * @param newRepo The repository to transfer the state to.
	 */
	private transferRepoState(oldRepo: string, newRepo: string) {
		this.repos[newRepo] = this.repos[oldRepo];
		delete this.repos[oldRepo];
		this.updateReposWorkspaceFolderIndex(newRepo);
		this.saveRepos();
		this.extensionState.transferRepo(oldRepo, newRepo);

		this.logger.log("Transferred repo state: " + oldRepo + " -> " + newRepo);
	}

	/* Repo Searching */

	/**
	 * 启动和手动扫描共用子模块、工作区目录和显式配置路径的发现流程。
	 * @returns TRUE => At least one repository was added, FALSE => No repositories were added.
	 */
	public async searchWorkspaceForRepos() {
		this.logger.log("Searching workspace for new repos ...");
		const startedAt = new Date().getTime();
		this.repoSearchExclude = null; // Reload the exclude patterns, as "files.exclude" may have changed
		const rootFolders = vscode.workspace.workspaceFolders;
		let changes = await this.checkReposForNewSubmodules();
		if (typeof rootFolders !== "undefined") {
			for (let i = 0; i < rootFolders.length; i++) {
				if (
					await this.searchDirectoryForRepos(
						getPathFromUri(rootFolders[i].uri),
						this.maxDepthOfRepoSearch
					)
				)
					changes = true;
			}
		}
		if (await this.addConfiguredRepos()) changes = true;
		this.logger.log("Completed searching workspace for new repos");
		this.logger.log(
			"Searching workspace for new repos took " + (new Date().getTime() - startedAt) + "ms"
		);
		if (changes) this.sendRepos();
		return changes;
	}

	/**
	 * Search the specified directory for new repositories (and add them).
	 * @param directory The path of the directory to search.
	 * @param maxDepth The maximum depth to recursively search.
	 * @returns TRUE => At least one repository was added, FALSE => No repositories were added.
	 */
	private searchDirectoryForRepos(directory: string, maxDepth: number) {
		return new Promise<boolean>(resolve => {
			if (this.isDirectoryWithinRepos(directory)) {
				resolve(false);
				return;
			}

			this.dataSource
				.repoRoot(directory)
				.then(async root => {
					if (root !== null) {
						resolve(!this.isKnownRepo(root) && (await this.addRepo(root)));
					} else if (maxDepth > 0) {
						fs.readdir(directory, async (err, dirContents) => {
							if (err) {
								resolve(false);
							} else {
								let dirs = [];
								for (let i = 0; i < dirContents.length; i++) {
									if (
										dirContents[i] !== ".git" &&
										!this.isExcludedFromRepoSearch(
											directory + "/" + dirContents[i]
										) &&
										(await isDirectory(directory + "/" + dirContents[i]))
									) {
										dirs.push(directory + "/" + dirContents[i]);
									}
								}
								resolve(
									(
										await evalPromises(dirs, 2, dir =>
											this.searchDirectoryForRepos(dir, maxDepth - 1)
										)
									).indexOf(true) > -1
								);
							}
						});
					} else {
						resolve(false);
					}
				})
				.catch(() => resolve(false));
		});
	}

	/**
	 * Check if a path is excluded from the repository search by `easy-graph.repoSearchExclude` or `files.exclude`.
	 * @param path The path to check.
	 * @returns TRUE => The path (or one of its parent folders) is excluded, FALSE => The path isn't excluded.
	 */
	private isExcludedFromRepoSearch(path: string) {
		if (this.repoSearchExclude === null) {
			this.repoSearchExclude = getConfig().repoSearchExclude.map(globToRegExp);
		}
		if (this.repoSearchExclude.length === 0) return false;

		// Glob patterns are matched relative to the workspace folder containing the path
		const workspaceFolder = (vscode.workspace.workspaceFolders || [])
			.map(folder => getPathFromUri(folder.uri))
			.find(folder => path.startsWith(pathWithTrailingSlash(folder)));
		const relativePath =
			typeof workspaceFolder === "string"
				? path.substring(pathWithTrailingSlash(workspaceFolder).length)
				: path;
		const segments = relativePath.split("/");
		for (let i = 1; i <= segments.length; i++) {
			const subPath = segments.slice(0, i).join("/");
			if (subPath !== "" && this.repoSearchExclude.some(regexp => regexp.test(subPath)))
				return true;
		}
		return false;
	}

	/**
	 * Check the know repositories for any new submodules (and add them).
	 */
	private async checkReposForNewSubmodules() {
		let repoPaths = Object.keys(this.repos),
			changes = false;
		for (let i = 0; i < repoPaths.length; i++) {
			if (await this.searchRepoForSubmodules(repoPaths[i])) changes = true;
		}
		return changes;
	}

	/**
	 * Search a repository for any new submodules (and add them).
	 * @param repo The path of the repository to search.
	 * @returns TRUE => At least one submodule was added, FALSE => No submodules were added.
	 */
	private async searchRepoForSubmodules(repo: string) {
		let submodules = await this.dataSource.getSubmodules(repo),
			changes = false;
		for (let i = 0; i < submodules.length; i++) {
			if (!this.isKnownRepo(submodules[i])) {
				if (await this.addRepo(submodules[i])) changes = true;
			}
		}
		return changes;
	}

	/* Workspace Folder Watching */

	/**
	 * Start watching each of the folders in the current workspace for changes.
	 */
	private startWatchingFolders() {
		let rootFolders = vscode.workspace.workspaceFolders;
		if (typeof rootFolders !== "undefined") {
			for (let i = 0; i < rootFolders.length; i++) {
				this.startWatchingFolder(getPathFromUri(rootFolders[i].uri));
			}
		}
	}

	/**
	 * Start watching the specified directory for file system events.
	 * @param path The path of the directory.
	 */
	private startWatchingFolder(path: string) {
		const watcher = vscode.workspace.createFileSystemWatcher(path + "/**");
		watcher.onDidCreate(this.onWatcherCreate.bind(this));
		watcher.onDidChange(this.onWatcherChange.bind(this));
		watcher.onDidDelete(this.onWatcherDelete.bind(this));
		this.folderWatchers[path] = watcher;
	}

	/**
	 * Stop watching the specified directory for file system events.
	 * @param path The path of the directory.
	 */
	private stopWatchingFolder(path: string) {
		this.folderWatchers[path].dispose();
		delete this.folderWatchers[path];
	}

	/**
	 * Handle a file system creation event.
	 * @param uri The URI of the creation event.
	 */
	private onWatcherCreate(uri: vscode.Uri) {
		let path = getPathFromUri(uri);
		if (path.indexOf("/.git/") > -1) return;
		if (this.checkForNewSubmodules(path)) return;
		if (path.endsWith("/.git")) path = path.slice(0, -5);
		if (this.isExcludedFromRepoSearch(path)) return;
		this.onWatcherCreateQueue.enqueue(path);
	}

	/**
	 * Handle a file system change event.
	 * @param uri The URI of the change event.
	 */
	private onWatcherChange(uri: vscode.Uri) {
		let path = getPathFromUri(uri);
		if (path.indexOf("/.git/") > -1) return;
		if (this.checkForNewSubmodules(path)) return;
		if (path.endsWith("/.git")) path = path.slice(0, -5);
		// Change events are only used to detect removed repositories, so skip the paths that don't contain a known repository
		if (this.getReposInFolder(path).length === 0) return;
		this.onWatcherChangeQueue.enqueue(path);
	}

	/**
	 * Check a known repository for new submodules when its ".gitmodules" file changes, or a submodule's ".git" is created within it.
	 * @param path The path of the file system event.
	 * @returns TRUE => The event was fully handled, FALSE => The event should also be processed normally.
	 */
	private checkForNewSubmodules(path: string) {
		let repo: string | null = null;
		if (path.endsWith("/.gitmodules")) {
			repo = this.getRepoContainingFile(path);
			if (repo !== null && path !== repo + "/.gitmodules") repo = null;
		} else if (path.endsWith("/.git")) {
			const dir = path.slice(0, -5);
			repo = this.isKnownRepo(dir) ? null : this.getRepoContainingFile(dir);
		}
		if (repo === null) return false;
		this.checkRepoSubmodulesQueue.enqueue(repo);
		return path.endsWith("/.gitmodules");
	}

	/**
	 * Handle a file system deletion event.
	 * @param uri The URI of the deletion event.
	 */
	private onWatcherDelete(uri: vscode.Uri) {
		let path = getPathFromUri(uri);
		if (path.indexOf("/.git/") > -1) return;
		if (path.endsWith("/.git")) path = path.slice(0, -5);
		if (this.removeReposWithinFolder(path)) this.sendRepos();
	}

	/**
	 * Process a file system creation event.
	 * @param path The path of the file that was created.
	 * @returns TRUE => Change was made. FALSE => No change was made.
	 */
	private async processOnWatcherCreateEvent(path: string) {
		if (await isDirectory(path)) {
			if (await this.searchDirectoryForRepos(path, this.maxDepthOfRepoSearch)) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Process a file system change event.
	 * @param path The path of the file that was changed.
	 * @returns TRUE => Change was made. FALSE => No change was made.
	 */
	private async processOnWatcherChangeEvent(path: string) {
		if (!(await doesPathExist(path))) {
			if (this.removeReposWithinFolder(path)) {
				return true;
			}
		}
		return false;
	}

	/* Repository Configuration Management */

	/**
	 * Check the known repositories for new configuration files.
	 */
	private checkReposForNewConfig() {
		Object.keys(this.repos).forEach(repo => this.checkRepoConfigQueue.enqueue(repo));
	}

	/**
	 * Check to see if the repository has a new configuration file.
	 * @param repo The repository to check.
	 * @param isRepoNew Is the repository new (was it just added)
	 */
	private async checkRepoForNewConfig(repo: string, isRepoNew: boolean = false) {
		try {
			const file = await readExternalConfigFile(repo);
			const state = this.repos[repo];
			if (
				state &&
				file !== null &&
				typeof file.exportedAt === "number" &&
				file.exportedAt > state.lastImportAt
			) {
				const validationError = validateExternalConfigFile(file);
				if (validationError === null) {
					const yes = vscode.l10n.t("Yes");
					const action = isRepoNew
						? yes
						: await vscode.window.showInformationMessage(
								vscode.l10n.t(
									'A newer Easy Graph Repository Configuration File has been detected for the repository "{0}". Would you like to override your current repository configuration with the new changes?',
									state.name || getRepoName(repo)
								),
								yes,
								vscode.l10n.t("No")
							);
					if (this.isKnownRepo(repo) && action) {
						const state = this.repos[repo];
						if (action === yes) {
							applyExternalConfigFile(file, state);
						}
						state.lastImportAt = file.exportedAt;
						this.saveRepos();
						if (!isRepoNew && action === yes) {
							showInformationMessage(
								vscode.l10n.t(
									'Easy Graph Repository Configuration was successfully imported for the repository "{0}".',
									state.name || getRepoName(repo)
								)
							);
						}
						return true;
					}
				} else {
					showErrorMessage(
						vscode.l10n.t(
							'The value for "{0}" in the configuration file "{1}" is invalid.',
							validationError,
							getPathFromStr(path.join(repo, ".vscode", "vscode-git-graph.json"))
						)
					);
				}
			}
		} catch {}
		return false;
	}

	/**
	 * Handle a file system create or change event for a configuration file.
	 * @param uri The URI of the create or change event.
	 */
	private onConfigWatcherCreateOrChange(uri: vscode.Uri) {
		const path = getPathFromUri(uri);
		const repo = this.getRepoContainingFile(path);
		if (repo !== null) {
			this.checkRepoConfigQueue.enqueue(repo);
		}
	}

	/**
	 * Export a repositories configuration.
	 * @param repo The path of the repository to export.
	 * @returns The ErrorInfo produced when performing this action.
	 */
	public exportRepoConfig(repo: string): Promise<ErrorInfo> {
		const file = generateExternalConfigFile(this.repos[repo]);
		return writeExternalConfigFile(repo, file).then(
			message => {
				showInformationMessage(message);
				if (this.isKnownRepo(repo)) {
					this.repos[repo].lastImportAt = file.exportedAt!;
					this.saveRepos();
				}
				return null;
			},
			error => error
		);
	}
}

/**
 * Gets the current workspace folders, and generates information required to identify whether a repository is within any of the workspace folders.
 * @returns The Workspace Folder Information.
 */
function getWorkspaceFolderInfoForRepoInclusionMapping() {
	let rootsExact = [],
		rootsFolder = [],
		workspaceFolders = vscode.workspace.workspaceFolders || [],
		path;
	for (let i = 0; i < workspaceFolders.length; i++) {
		path = getPathFromUri(workspaceFolders[i].uri);
		rootsExact.push(path);
		rootsFolder.push(pathWithTrailingSlash(path));
	}
	return { workspaceFolders: workspaceFolders, rootsExact: rootsExact, rootsFolder: rootsFolder };
}

/**
 * Get the paths declared in the `easy-graph.repositories` Extension Setting, resolving `~`, `${workspaceFolder}`, `${workspaceFolder:name}` and relative paths (relative to the first workspace folder).
 * @returns The absolute paths.
 */
function getConfiguredRepoPaths() {
	const workspaceFolders = vscode.workspace.workspaceFolders || [];
	const firstFolder =
		workspaceFolders.length > 0 ? getPathFromUri(workspaceFolders[0].uri) : null;
	const result: string[] = [];
	getConfig().repositories.forEach(value => {
		let repoPath = value.trim().replace(/\$\{workspaceFolder:([^}]+)\}/g, (match, name) => {
			const folder = workspaceFolders.find(folder => folder.name === name);
			return folder ? getPathFromUri(folder.uri) : match;
		});
		if (firstFolder !== null)
			repoPath = repoPath.replace(/\$\{workspaceFolder\}/g, firstFolder);
		if (repoPath === "~" || repoPath.startsWith("~/"))
			repoPath = os.homedir() + repoPath.substring(1);
		if (repoPath.indexOf("${") > -1) return;
		if (!path.isAbsolute(repoPath)) {
			if (firstFolder === null) return;
			repoPath = path.join(firstFolder, repoPath);
		}
		repoPath = getPathFromStr(path.normalize(repoPath));
		if (repoPath.length > 1 && repoPath.endsWith("/")) repoPath = repoPath.slice(0, -1);
		if (!result.includes(repoPath)) result.push(repoPath);
	});
	return result;
}

/**
 * Convert a glob pattern (as used by `files.exclude`) into a regular expression that matches a whole relative path.
 * Supports `**`, `*`, `?`, `{a,b}` and `[...]`.
 * @param glob The glob pattern.
 * @returns The regular expression.
 */
export function globToRegExp(glob: string) {
	let regexp = "",
		inGroup = false;
	const pattern = glob.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
	for (let i = 0; i < pattern.length; i++) {
		const char = pattern[i];
		if (char === "*") {
			if (pattern[i + 1] === "*") {
				if (pattern[i + 2] === "/") {
					regexp += "(?:.*/)?";
					i += 2;
				} else {
					regexp += ".*";
					i += 1;
				}
			} else {
				regexp += "[^/]*";
			}
		} else if (char === "?") {
			regexp += "[^/]";
		} else if (char === "{") {
			regexp += "(?:";
			inGroup = true;
		} else if (char === "}" && inGroup) {
			regexp += ")";
			inGroup = false;
		} else if (char === "," && inGroup) {
			regexp += "|";
		} else if (char === "[") {
			const end = pattern.indexOf("]", i + 1);
			if (end > i + 1) {
				regexp += "[" + pattern.substring(i + 1, end).replace(/^!/, "^") + "]";
				i = end;
			} else {
				regexp += "\\[";
			}
		} else {
			regexp += char.replace(/[.+^$()|\]]/g, "\\$&");
		}
	}
	try {
		return new RegExp("^" + regexp + "$");
	} catch {
		return /$^/;
	}
}

/**
 * Check if the specified path is a directory.
 * @param path The path to check.
 * @returns TRUE => Directory, FALSE => Not a directory.
 */
function isDirectory(path: string) {
	return new Promise<boolean>(resolve => {
		fs.stat(path, (err, stats) => {
			resolve(err ? false : stats.isDirectory());
		});
	});
}

/**
 * Check if the specified path exists.
 * @param path The path to check.
 * @returns TRUE => Path exists, FALSE => Path doesn't exist.
 */
function doesPathExist(path: string) {
	return new Promise<boolean>(resolve => {
		fs.stat(path, err => resolve(!err));
	});
}

/** External Repo Config File */

export namespace ExternalRepoConfig {
	export const enum FileViewType {
		Tree = "tree",
		List = "list",
	}

	export interface IssueLinkingRule {
		readonly issue: string;
		readonly url: string;
	}

	export type IssueLinkingConfig = IssueLinkingRule | ReadonlyArray<IssueLinkingRule>;

	export const enum PullRequestProvider {
		Bitbucket = "bitbucket",
		Custom = "custom",
		GitHub = "github",
		GitLab = "gitlab",
	}

	interface PullRequestConfigBuiltIn extends PullRequestConfigBase {
		readonly provider: Exclude<PullRequestProvider, PullRequestProvider.Custom>;
		readonly custom: null;
	}

	interface PullRequestConfigCustom extends PullRequestConfigBase {
		readonly provider: PullRequestProvider.Custom;
		readonly custom: { readonly name: string; readonly templateUrl: string };
	}

	export type PullRequestConfig = PullRequestConfigBuiltIn | PullRequestConfigCustom;

	export interface File {
		commitOrdering?: RepoCommitOrdering;
		customLogArgs?: string;
		excludeBranches?: string[];
		fileViewType?: FileViewType;
		hideRemotes?: string[];
		includeCommitsMentionedByReflogs?: boolean; // Legacy, replaced by scope (only imported)
		issueLinkingConfig?: IssueLinkingConfig;
		name?: string | null;
		onlyFollowFirstParent?: boolean;
		onRepoLoadShowCheckedOutBranch?: boolean;
		onRepoLoadShowSpecificBranches?: string[];
		pullRequestConfig?: PullRequestConfig;
		scope?: RepoScopeOption[];
		showRemoteBranches?: boolean; // Legacy, replaced by scope (only imported)
		showStashes?: boolean;
		showTags?: boolean;
		exportedAt?: number;
	}
}

const REPO_SCOPE_OPTIONS: ReadonlyArray<string> = [
	"all",
	"local",
	"remote",
	"reflog",
	"dangling",
] satisfies ReadonlyArray<RepoScopeOption>;

/**
 * Reads the External Configuration File for a repository from the File System.
 * @param repo The path of the repository.
 * @returns A promise resolving to the parsed config file, or NULL if the file couldn't be read or parsed.
 */
function readExternalConfigFile(repo: string) {
	return new Promise<Readonly<ExternalRepoConfig.File> | null>(resolve => {
		fs.readFile(path.join(repo, ".vscode", "vscode-git-graph.json"), (err, data) => {
			if (err) {
				resolve(null);
			} else {
				try {
					const contents = JSON.parse(data.toString());
					resolve(typeof contents === "object" ? contents : null);
				} catch {
					resolve(null);
				}
			}
		});
	});
}

/**
 * Writes the External Configuration File of a repository to the File System.
 * @param repo The path of the repository.
 * @param file The file contents.
 * @returns A promise that resolves to a success message, or rejects to an error message.
 */
function writeExternalConfigFile(repo: string, file: ExternalRepoConfig.File) {
	return new Promise<string>((resolve, reject) => {
		const vscodePath = path.join(repo, ".vscode");
		fs.mkdir(vscodePath, err => {
			if (!err || err.code === "EEXIST") {
				const configPath = path.join(vscodePath, "vscode-git-graph.json");
				fs.writeFile(configPath, JSON.stringify(file, null, 4), err => {
					if (err) {
						reject(
							vscode.l10n.t(
								'Failed to write the Easy Graph Repository Configuration File to "'
							) +
								getPathFromStr(configPath) +
								'".'
						);
					} else {
						resolve(
							vscode.l10n.t(
								'Successfully exported the Easy Graph Repository Configuration to "{0}".',
								getPathFromStr(configPath)
							)
						);
					}
				});
			} else {
				reject(
					vscode.l10n.t('An unexpected error occurred while checking if the "') +
						getPathFromStr(vscodePath) +
						vscode.l10n.t(
							'" directory exists. This directory is used to store the Easy Graph Repository Configuration file.'
						)
				);
			}
		});
	});
}

/**
 * Generate the External Config File's contents from the Git Repositories state.
 * @param state The state being exported.
 * @returns The file contents.
 */
function generateExternalConfigFile(state: GitRepoState): Readonly<ExternalRepoConfig.File> {
	const file: ExternalRepoConfig.File = {};

	if (state.commitOrdering !== RepoCommitOrdering.Default) {
		file.commitOrdering = state.commitOrdering;
	}
	if (state.customLogArgs !== "") {
		file.customLogArgs = state.customLogArgs;
	}
	if (state.excludeBranches.length > 0) {
		file.excludeBranches = state.excludeBranches;
	}
	if (state.fileViewType !== FileViewType.Default) {
		switch (state.fileViewType) {
			case FileViewType.Tree:
				file.fileViewType = ExternalRepoConfig.FileViewType.Tree;
				break;
			case FileViewType.List:
				file.fileViewType = ExternalRepoConfig.FileViewType.List;
				break;
		}
	}
	if (state.hideRemotes.length > 0) {
		file.hideRemotes = state.hideRemotes;
	}
	if (state.issueLinkingConfig !== null) {
		file.issueLinkingConfig = state.issueLinkingConfig;
	}
	if (state.name !== null) {
		file.name = state.name;
	}
	if (state.onlyFollowFirstParent !== BooleanOverride.Default) {
		file.onlyFollowFirstParent = state.onlyFollowFirstParent === BooleanOverride.Enabled;
	}
	if (state.onRepoLoadShowCheckedOutBranch !== BooleanOverride.Default) {
		file.onRepoLoadShowCheckedOutBranch =
			state.onRepoLoadShowCheckedOutBranch === BooleanOverride.Enabled;
	}
	if (state.onRepoLoadShowSpecificBranches !== null) {
		file.onRepoLoadShowSpecificBranches = state.onRepoLoadShowSpecificBranches;
	}
	if (state.pullRequestConfig !== null) {
		let provider: ExternalRepoConfig.PullRequestProvider;
		switch (state.pullRequestConfig.provider) {
			case PullRequestProvider.Bitbucket:
				provider = ExternalRepoConfig.PullRequestProvider.Bitbucket;
				break;
			case PullRequestProvider.Custom:
				provider = ExternalRepoConfig.PullRequestProvider.Custom;
				break;
			case PullRequestProvider.GitHub:
				provider = ExternalRepoConfig.PullRequestProvider.GitHub;
				break;
			case PullRequestProvider.GitLab:
				provider = ExternalRepoConfig.PullRequestProvider.GitLab;
				break;
		}
		file.pullRequestConfig = Object.assign({}, state.pullRequestConfig, { provider: provider });
	}
	if (state.scope !== null) {
		file.scope = state.scope;
	}
	if (state.showStashes !== BooleanOverride.Default) {
		file.showStashes = state.showStashes === BooleanOverride.Enabled;
	}
	if (state.showTags !== BooleanOverride.Default) {
		file.showTags = state.showTags === BooleanOverride.Enabled;
	}
	file.exportedAt = new Date().getTime();
	return file;
}

/**
 * Validate an external configuration file.
 * @param file The external configuration file.
 * @returns NULL => Value, String => The first field that is invalid.
 */
function validateExternalConfigFile(file: Readonly<ExternalRepoConfig.File>) {
	if (
		typeof file.commitOrdering !== "undefined" &&
		file.commitOrdering !== RepoCommitOrdering.Date &&
		file.commitOrdering !== RepoCommitOrdering.AuthorDate &&
		file.commitOrdering !== RepoCommitOrdering.Topological
	) {
		return "commitOrdering";
	}
	if (typeof file.customLogArgs !== "undefined" && typeof file.customLogArgs !== "string") {
		return "customLogArgs";
	}
	if (
		typeof file.excludeBranches !== "undefined" &&
		(!Array.isArray(file.excludeBranches) ||
			file.excludeBranches.some(branch => typeof branch !== "string"))
	) {
		return "excludeBranches";
	}
	if (
		typeof file.fileViewType !== "undefined" &&
		file.fileViewType !== ExternalRepoConfig.FileViewType.Tree &&
		file.fileViewType !== ExternalRepoConfig.FileViewType.List
	) {
		return "fileViewType";
	}
	if (
		typeof file.hideRemotes !== "undefined" &&
		(!Array.isArray(file.hideRemotes) ||
			file.hideRemotes.some(remote => typeof remote !== "string"))
	) {
		return "hideRemotes";
	}
	if (
		typeof file.includeCommitsMentionedByReflogs !== "undefined" &&
		typeof file.includeCommitsMentionedByReflogs !== "boolean"
	) {
		return "includeCommitsMentionedByReflogs";
	}
	if (typeof file.issueLinkingConfig !== "undefined") {
		// A single rule, or a non-empty array of rules
		const isValidRule = (rule: any) =>
			typeof rule === "object" &&
			rule !== null &&
			typeof rule.issue === "string" &&
			typeof rule.url === "string";
		const config: any = file.issueLinkingConfig;
		if (
			Array.isArray(config)
				? config.length === 0 || !config.every(isValidRule)
				: !isValidRule(config)
		) {
			return "issueLinkingConfig";
		}
	}
	if (typeof file.name !== "undefined" && typeof file.name !== "string") {
		return "name";
	}
	if (
		typeof file.onlyFollowFirstParent !== "undefined" &&
		typeof file.onlyFollowFirstParent !== "boolean"
	) {
		return "onlyFollowFirstParent";
	}
	if (
		typeof file.onRepoLoadShowCheckedOutBranch !== "undefined" &&
		typeof file.onRepoLoadShowCheckedOutBranch !== "boolean"
	) {
		return "onRepoLoadShowCheckedOutBranch";
	}
	if (
		typeof file.onRepoLoadShowSpecificBranches !== "undefined" &&
		(!Array.isArray(file.onRepoLoadShowSpecificBranches) ||
			file.onRepoLoadShowSpecificBranches.some(branch => typeof branch !== "string"))
	) {
		return "onRepoLoadShowSpecificBranches";
	}
	if (
		typeof file.pullRequestConfig !== "undefined" &&
		(typeof file.pullRequestConfig !== "object" ||
			file.pullRequestConfig === null ||
			(file.pullRequestConfig.provider !== ExternalRepoConfig.PullRequestProvider.Bitbucket &&
				(file.pullRequestConfig.provider !==
					ExternalRepoConfig.PullRequestProvider.Custom ||
					typeof file.pullRequestConfig.custom !== "object" ||
					file.pullRequestConfig.custom === null ||
					typeof file.pullRequestConfig.custom.name !== "string" ||
					typeof file.pullRequestConfig.custom.templateUrl !== "string") &&
				file.pullRequestConfig.provider !== ExternalRepoConfig.PullRequestProvider.GitHub &&
				file.pullRequestConfig.provider !==
					ExternalRepoConfig.PullRequestProvider.GitLab) ||
			typeof file.pullRequestConfig.hostRootUrl !== "string" ||
			typeof file.pullRequestConfig.sourceRemote !== "string" ||
			typeof file.pullRequestConfig.sourceOwner !== "string" ||
			typeof file.pullRequestConfig.sourceRepo !== "string" ||
			(typeof file.pullRequestConfig.destRemote !== "string" &&
				file.pullRequestConfig.destRemote !== null) ||
			typeof file.pullRequestConfig.destOwner !== "string" ||
			typeof file.pullRequestConfig.destRepo !== "string" ||
			typeof file.pullRequestConfig.destProjectId !== "string" ||
			typeof file.pullRequestConfig.destBranch !== "string")
	) {
		return "pullRequestConfig";
	}
	if (
		typeof file.scope !== "undefined" &&
		(!Array.isArray(file.scope) ||
			file.scope.length === 0 ||
			file.scope.some(scope => !REPO_SCOPE_OPTIONS.includes(scope)))
	) {
		return "scope";
	}
	if (
		typeof file.showRemoteBranches !== "undefined" &&
		typeof file.showRemoteBranches !== "boolean"
	) {
		return "showRemoteBranches";
	}
	if (typeof file.showStashes !== "undefined" && typeof file.showStashes !== "boolean") {
		return "showStashes";
	}
	if (typeof file.showTags !== "undefined" && typeof file.showTags !== "boolean") {
		return "showTags";
	}
	return null;
}

/**
 * Apply the configuration provided in an external configuration file to a repository state.
 * @param file The file to apply.
 * @param state The state to be updated.
 */
function applyExternalConfigFile(file: Readonly<ExternalRepoConfig.File>, state: GitRepoState) {
	if (typeof file.commitOrdering !== "undefined") {
		state.commitOrdering = file.commitOrdering;
	}
	if (typeof file.customLogArgs !== "undefined") {
		state.customLogArgs = file.customLogArgs;
	}
	if (typeof file.excludeBranches !== "undefined") {
		state.excludeBranches = file.excludeBranches;
	}
	if (typeof file.fileViewType !== "undefined") {
		switch (file.fileViewType) {
			case ExternalRepoConfig.FileViewType.Tree:
				state.fileViewType = FileViewType.Tree;
				break;
			case ExternalRepoConfig.FileViewType.List:
				state.fileViewType = FileViewType.List;
				break;
		}
	}
	if (typeof file.hideRemotes !== "undefined") {
		state.hideRemotes = file.hideRemotes;
	}
	if (typeof file.issueLinkingConfig !== "undefined") {
		const config = file.issueLinkingConfig;
		const copyRule = (rule: ExternalRepoConfig.IssueLinkingRule) => ({
			issue: rule.issue,
			url: rule.url,
		});
		state.issueLinkingConfig = Array.isArray(config)
			? (<ReadonlyArray<ExternalRepoConfig.IssueLinkingRule>>config).map(copyRule)
			: copyRule(<ExternalRepoConfig.IssueLinkingRule>config);
	}
	if (typeof file.name !== "undefined") {
		state.name = file.name;
	}
	if (typeof file.onlyFollowFirstParent !== "undefined") {
		state.onlyFollowFirstParent = file.onlyFollowFirstParent
			? BooleanOverride.Enabled
			: BooleanOverride.Disabled;
	}
	if (typeof file.onRepoLoadShowCheckedOutBranch !== "undefined") {
		state.onRepoLoadShowCheckedOutBranch = file.onRepoLoadShowCheckedOutBranch
			? BooleanOverride.Enabled
			: BooleanOverride.Disabled;
	}
	if (typeof file.onRepoLoadShowSpecificBranches !== "undefined") {
		state.onRepoLoadShowSpecificBranches = file.onRepoLoadShowSpecificBranches;
	}
	if (typeof file.pullRequestConfig !== "undefined") {
		let provider: PullRequestProvider;
		switch (file.pullRequestConfig.provider) {
			case ExternalRepoConfig.PullRequestProvider.Bitbucket:
				provider = PullRequestProvider.Bitbucket;
				break;
			case ExternalRepoConfig.PullRequestProvider.Custom:
				provider = PullRequestProvider.Custom;
				break;
			case ExternalRepoConfig.PullRequestProvider.GitHub:
				provider = PullRequestProvider.GitHub;
				break;
			case ExternalRepoConfig.PullRequestProvider.GitLab:
				provider = PullRequestProvider.GitLab;
				break;
		}
		state.pullRequestConfig = <PullRequestConfig>{
			provider: provider,
			custom:
				provider === PullRequestProvider.Custom
					? {
							name: file.pullRequestConfig.custom!.name,
							templateUrl: file.pullRequestConfig.custom!.templateUrl,
						}
					: null,
			hostRootUrl: file.pullRequestConfig.hostRootUrl,
			sourceRemote: file.pullRequestConfig.sourceRemote,
			sourceOwner: file.pullRequestConfig.sourceOwner,
			sourceRepo: file.pullRequestConfig.sourceRepo,
			destRemote: file.pullRequestConfig.destRemote,
			destOwner: file.pullRequestConfig.destOwner,
			destRepo: file.pullRequestConfig.destRepo,
			destProjectId: file.pullRequestConfig.destProjectId,
			destBranch: file.pullRequestConfig.destBranch,
		};
	}
	if (typeof file.scope !== "undefined") {
		state.scope = file.scope.slice();
	} else if (
		typeof file.showRemoteBranches !== "undefined" ||
		typeof file.includeCommitsMentionedByReflogs !== "undefined"
	) {
		// A file exported before the Scope dropdown replaced the Remotes & Reflog overrides
		const toOverride = (value: boolean | undefined) =>
			typeof value === "undefined"
				? BooleanOverride.Default
				: value
					? BooleanOverride.Enabled
					: BooleanOverride.Disabled;
		state.scope = getRepoScopeFromLegacyOverrides(
			toOverride(file.showRemoteBranches),
			toOverride(file.includeCommitsMentionedByReflogs)
		);
	}
	if (typeof file.showStashes !== "undefined") {
		state.showStashes = file.showStashes ? BooleanOverride.Enabled : BooleanOverride.Disabled;
	}
	if (typeof file.showTags !== "undefined") {
		state.showTags = file.showTags ? BooleanOverride.Enabled : BooleanOverride.Disabled;
	}
}
