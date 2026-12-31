import * as cp from "child_process";
import * as fs from "fs";
import { decode, encodingExists } from "iconv-lite";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { AskpassEnvironment, AskpassManager } from "./askpass/askpassManager";
import { getConfig, getGitProcessEnvironment } from "./config";
import { Logger } from "./logger";
import { redactRemoteUrls } from "./utils/remoteUrl";
import {
	ActionedUser,
	ApplyPatchMode,
	CommitOrdering,
	DateType,
	DeepWriteable,
	ErrorInfo,
	ErrorInfoExtensionPrefix,
	GitBuiltinState,
	GitCommit,
	GitCommitDetails,
	GitCommitStash,
	GitConfigLocation,
	GitFileChange,
	GitFileStatus,
	GitOperation,
	GitOperationAction,
	GitPushBranchMode,
	GitRepoConfig,
	GitRepoConfigBranches,
	GitResetMode,
	GitSignature,
	GitSignatureStatus,
	GitStash,
	GitTagDetails,
	LogFilter,
	MergeActionOn,
	RebaseActionOn,
	RepoScope,
	RebaseTodoEntry,
	RebaseTodoItem,
	RebaseTodoPreview,
	RebaseTodoTarget,
	SquashMessageFormat,
	TagType,
	UncommittedGroup,
	Writeable,
} from "./types";
import {
	DEFAULT_ABBREV_LENGTH,
	GitExecutable,
	GitVersionRequirement,
	UNABLE_TO_FIND_GIT_MSG,
	UNCOMMITTED,
	abbrevCommit,
	constructIncompatibleGitVersionMessage,
	doesVersionMeetRequirement,
	evalPromises,
	getCommitWebUrl,
	getPathFromStr,
	getPathFromUri,
	openGitTerminal,
	pathWithTrailingSlash,
	realpath,
	resolveSpawnOutput,
	showErrorMessage,
} from "./utils";
import { Disposable } from "./utils/disposable";
import { Event } from "./utils/event";

const DRIVE_LETTER_PATH_REGEX = /^[a-z]:\//;
const EOL_REGEX = /\r\n|\r|\n/g;
// Records output by `git log` are separated by "\n" only, a lone "\r" can occur within a commit subject
const RECORD_EOL_REGEX = /\r?\n/g;
const INVALID_BRANCH_REGEXP = /^\(.* .*\)$/;
const REMOTE_HEAD_BRANCH_REGEXP = /^remotes\/.*\/HEAD$/;
// `git config --list` lowercases the variable name, the branch name (the subsection) keeps its case
const BRANCH_CONFIG_KEY_REGEXP = /^branch\.(.+)\.(remote|pushremote|merge)$/;
const GIT_LOG_SEPARATOR = "XX7Nal-YARtTpjCikii9nJxER19D6diSyk-AWkPb";
// The types of file changes displayed in the Commit Details View: Added, Modified, Deleted, Renamed and Type changed
const DIFF_FILTER = "AMDRT";
// The Branches dropdown option for the checked out branch and its upstream. "@{" can't occur in a branch name.
export const HEAD_AND_UPSTREAM_BRANCH = "HEAD+@{upstream}";
// Custom git log arguments that would break the parsing of the output, or conflict with the arguments set by Easy Graph
const BLOCKED_CUSTOM_LOG_ARGS = [
	"--",
	"-c",
	"-g",
	"-L",
	"-m",
	"-n",
	"-p",
	"-u",
	"-z",
	"--abbrev-commit",
	"--author-date-order",
	"--boundary",
	"--cc",
	"--children",
	"--count",
	"--date-order",
	"--decorate",
	"--diff-merges",
	"--dirstat",
	"--do-walk",
	"--encoding",
	"--exit-code",
	"--follow",
	"--format",
	"--graph",
	"--left-right",
	"--line-prefix",
	"--log-size",
	"--max-count",
	"--name-only",
	"--name-status",
	"--no-walk",
	"--notes",
	"--null",
	"--numstat",
	"--oneline",
	"--output",
	"--parents",
	"--patch",
	"--patch-with-raw",
	"--patch-with-stat",
	"--pretty",
	"--raw",
	"--reverse",
	"--shortstat",
	"--show-notes",
	"--show-signature",
	"--source",
	"--stat",
	"--summary",
	"--topo-order",
	"--walk-reflogs",
];

/**
 * The commit filtering applied when loading commits, including the data resolved by the DataSource itself.
 */
type InternalLogFilter = LogFilter & {
	readonly remoteRefs?: ReadonlyArray<string> | null; // The remote-tracking branches to show, NULL => Unable to determine
	readonly remoteFetchSpecs?: RemoteFetchSpecs;
	readonly hiddenRemoteRefs?: readonly string[];
	readonly dangling?: DanglingCommitSelection; // The dangling commits loaded by the Dangling scope
};
// The subject of a commit created by `git stash`: "WIP on <branch>: <commit>" or "On <branch>: <message>"
const STASH_SUBJECT_REGEXP = /^(WIP on |On [^:]+: )/;
// The maximum time the Git commands finding the dangling commits may run for, after which no dangling commits are shown
const DANGLING_COMMITS_TIMEOUT_MS = 10000;
const COMMIT_HASH_REGEXP = /^[0-9a-f]{4,64}$/i;
const FULL_COMMIT_HASH_REGEXP = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// Messages output by Git (and credential helpers) when authenticating with an HTTPS remote fails
const HTTPS_AUTH_FAILURE_REGEXP =
	/Authentication failed|could not read (Username|Password)|terminal prompts disabled|Invalid username or (password|token)|HTTP Basic: Access denied/i;
export const BACKUP_REF_PREFIX = "refs/easy-graph/backup/";
const CHECKED_REBASE_TODO_AWK = [
	"BEGIN {",
	'  expectedCount = split(expected, hashes, ",")',
	'  editCount = split(edited, entries, ",")',
	"}",
	"/^[[:space:]]*($|#)/ { next }",
	'$1 == "pick" && NF >= 2 {',
	"  if (++seen > expectedCount || $2 != hashes[seen]) invalid = 1",
	"  last = $2",
	"  next",
	"}",
	'$1 == "update-ref" && last != "" { refs[last] = refs[last] $0 "\\n"; next }',
	"{ invalid = 1 }",
	"END {",
	"  if (invalid || seen != expectedCount) exit 1",
	"  for (i = 1; i <= editCount; i++) {",
	'    split(entries[i], fields, " ")',
	"    print entries[i]",
	'    if (fields[1] != "drop") printf "%s", refs[fields[2]]',
	"  }",
	"}",
].join("\n");

export const enum GitConfigKey {
	DiffGuiTool = "diff.guitool",
	DiffTool = "diff.tool",
	RemotePushDefault = "remote.pushdefault",
	UserEmail = "user.email",
	UserName = "user.name",
}

const GPG_STATUS_CODE_PARSING_DETAILS: Readonly<{
	[statusCode: string]: GpgStatusCodeParsingDetails;
}> = {
	GOODSIG: { status: GitSignatureStatus.GoodAndValid, uid: true },
	BADSIG: { status: GitSignatureStatus.Bad, uid: true },
	ERRSIG: { status: GitSignatureStatus.CannotBeChecked, uid: false },
	EXPSIG: { status: GitSignatureStatus.GoodButExpired, uid: true },
	EXPKEYSIG: { status: GitSignatureStatus.GoodButMadeByExpiredKey, uid: true },
	REVKEYSIG: { status: GitSignatureStatus.GoodButMadeByRevokedKey, uid: true },
};

/**
 * Interfaces Git Graph with the Git executable to provide all Git integrations.
 */
export class DataSource extends Disposable {
	private readonly logger: Logger;
	private readonly askpassEnv: AskpassEnvironment;
	private gitExecutable!: GitExecutable | null;
	private gitExecutableSupportsGpgInfo!: boolean;
	private gitFormats!: { readonly [useMailmap: string]: GitCommandFormats }; // Keyed by 'true' / 'false', whether author & committer names are mailmapped
	private readonly mailmapOfRepo = new Map<string, boolean>(); // The effective `log.mailmap` of each repository, from its last loaded repository info
	private readonly danglingCommits = new Map<string, Promise<DanglingCommits>>(); // The dangling commits of each repository, until it changes

	/**
	 * Creates the Git Graph Data Source.
	 * @param gitExecutable The Git executable available to Git Graph at startup.
	 * @param onDidChangeGitExecutable The Event emitting the Git executable for Git Graph to use.
	 * @param logger The Git Graph Logger instance.
	 */
	constructor(
		gitExecutable: GitExecutable | null,
		onDidChangeConfiguration: Event<vscode.ConfigurationChangeEvent>,
		onDidChangeGitExecutable: Event<GitExecutable>,
		logger: Logger
	) {
		super();
		this.logger = logger;
		this.setGitExecutable(gitExecutable);

		const askpassManager = new AskpassManager();
		this.askpassEnv = askpassManager.getEnv();

		this.registerDisposables(
			onDidChangeConfiguration(event => {
				if (
					event.affectsConfiguration("easy-graph.date.type") ||
					event.affectsConfiguration("easy-graph.repository.commits.showSignatureStatus")
				) {
					this.generateGitCommandFormats();
				}
				if (event.affectsConfiguration("easy-graph.builtin")) {
					// The effective `log.mailmap` is loaded again with the repository info
					this.mailmapOfRepo.clear();
				}
			}),
			onDidChangeGitExecutable(gitExecutable => {
				this.setGitExecutable(gitExecutable);
			}),
			askpassManager
		);
	}

	/**
	 * Check if the Git executable is unknown.
	 * @returns TRUE => Git executable is unknown, FALSE => Git executable is known.
	 */
	public isGitExecutableUnknown() {
		return this.gitExecutable === null;
	}

	/**
	 * Set the Git executable used by the DataSource.
	 * @param gitExecutable The Git executable.
	 */
	private setGitExecutable(gitExecutable: GitExecutable | null) {
		this.gitExecutable = gitExecutable;
		this.gitExecutableSupportsGpgInfo =
			gitExecutable !== null &&
			doesVersionMeetRequirement(gitExecutable.version, GitVersionRequirement.GpgInfo);
		this.generateGitCommandFormats();
	}

	/**
	 * Generate the format strings used by various Git commands.
	 */
	private generateGitCommandFormats() {
		const config = getConfig();
		const dateType = config.dateType === DateType.Author ? "%at" : "%ct";
		// Git applies `log.mailmap` to its default output only, the format placeholders choose between the mailmapped and the recorded identity
		const generate = (useMailmap: boolean): GitCommandFormats => ({
			commitDetails: [
				"%H",
				"%P", // Hash & Parent Information
				useMailmap ? "%aN" : "%an",
				useMailmap ? "%aE" : "%ae",
				"%at",
				useMailmap ? "%cN" : "%cn",
				useMailmap ? "%cE" : "%ce",
				"%ct", // Author / Commit Information
				...(config.showSignatureStatus && this.gitExecutableSupportsGpgInfo
					? ["%G?", "%GS", "%GK"]
					: ["", "", ""]), // GPG Key Information
				"%B", // Body
			].join(GIT_LOG_SEPARATOR),
			log: [
				"%H",
				"%P", // Hash & Parent Information
				useMailmap ? "%aN" : "%an",
				useMailmap ? "%aE" : "%ae",
				dateType, // Author / Commit Information
				"%s", // Subject
			].join(GIT_LOG_SEPARATOR),
			stash: [
				"%H",
				"%P",
				"%gD", // Hash, Parent & Selector Information
				useMailmap ? "%aN" : "%an",
				useMailmap ? "%aE" : "%ae",
				dateType, // Author / Commit Information
				"%s", // Subject
			].join(GIT_LOG_SEPARATOR),
		});
		this.gitFormats = { true: generate(true), false: generate(false) };
	}

	/**
	 * Get the format strings of the Git commands run in a repository.
	 * @param repo The path of the repository.
	 * @returns The format strings.
	 */
	private getGitFormats(repo: string) {
		return this.gitFormats[this.useMailmap(repo) ? "true" : "false"];
	}

	private useMailmap(repo: string) {
		let useMailmap = this.mailmapOfRepo.get(repo);
		if (typeof useMailmap === "undefined") {
			// Before the repository info is loaded, an unset override follows Git's default of `log.mailmap` (true since Git 2.23)
			const override = getConfig(repo).builtin["log.mailmap"];
			useMailmap = override === null ? true : override;
		}
		return useMailmap;
	}

	/* Get Data Methods - Core */

	/**
	 * Get the high-level information of a repository.
	 * @param repo The path of the repository.
	 * @param showRemoteBranches Are remote branches shown.
	 * @param showStashes Are stashes shown.
	 * @param hideRemotes An array of hidden remotes.
	 * @returns The repositories information.
	 */
	public async getRepoInfo(
		repo: string,
		showRemoteBranches: boolean,
		showStashes: boolean,
		hideRemotes: ReadonlyArray<string>
	): Promise<GitRepoInfo> {
		// Loaded first, as the effective `log.mailmap` chooses the format of the stashes
		const builtin = await this.getBuiltinGitState(repo);
		return Promise.all([
			this.getBranches(repo, showRemoteBranches, hideRemotes),
			this.getRemotes(repo),
			showStashes ? this.getStashes(repo) : Promise.resolve([]),
		])
			.then(results => {
				/* eslint no-console: "error" */
				return {
					branches: results[0].branches,
					head: results[0].head,
					remotes: results[1],
					stashes: results[2],
					builtin: builtin,
					error: null,
				};
			})
			.catch(errorMessage => {
				return {
					branches: [],
					head: null,
					remotes: [],
					stashes: [],
					builtin: builtin,
					error: errorMessage,
				};
			});
	}

	/**
	 * Get the effective values of the `easy-graph.builtin` Git config keys in a repository: the override in the Extension Setting, or
	 * else the Git config of the repository, or else Git's default.
	 * @param repo The path of the repository.
	 * @returns The values used by the Easy Graph View.
	 */
	public async getBuiltinGitState(repo: string): Promise<GitBuiltinState> {
		const overrides = getConfig(repo).builtin;
		const abbrevArgs =
			overrides["core.abbrev"] === null
				? []
				: ["-c", "core.abbrev=" + overrides["core.abbrev"]];
		// The two spawned commands are independent, run them concurrently
		const [gitConfig, abbrevLength] = await Promise.all([
			// `git config` exits with 1 when none of the keys are set
			this._spawnGit(
				[
					"config",
					"-z",
					"--get-regexp",
					"^(fetch\\.prune|fetch\\.prunetags|log\\.mailmap|merge\\.ff|pull\\.ff|push\\.autosetupremote)$",
				],
				repo,
				stdout => {
					const values: { [key: string]: string } = {};
					stdout
						.toString()
						.split("\0")
						.forEach(entry => {
							// A key without a value (e.g. `[fetch] prune`) is a boolean TRUE
							const separator = entry.indexOf("\n");
							if (separator > -1)
								values[entry.substring(0, separator).toLowerCase()] =
									entry.substring(separator + 1);
							else if (entry !== "") values[entry.toLowerCase()] = "";
						});
					return values;
				},
				true
			).catch(() => <{ [key: string]: string }>{}),
			this.spawnGit(
				[...abbrevArgs, "rev-parse", "--short", "HEAD"],
				repo,
				stdout => stdout.trim().length
			).catch(() =>
				overrides["core.abbrev"] === null ? DEFAULT_ABBREV_LENGTH : overrides["core.abbrev"]
			),
		]);

		const mailmap =
			overrides["log.mailmap"] ?? parseGitBoolean(gitConfig["log.mailmap"]) ?? true;
		this.mailmapOfRepo.set(repo, mailmap);
		const mergeFf = parseGitFastForward(gitConfig["merge.ff"]);
		const fetchPrune =
			overrides["fetch.prune"] ?? parseGitBoolean(gitConfig["fetch.prune"]) ?? false;
		return {
			abbrevLength: abbrevLength > 0 ? abbrevLength : DEFAULT_ABBREV_LENGTH,
			fetchPrune: fetchPrune,
			fetchPruneTags:
				overrides["fetch.pruneTags"] ??
				parseGitBoolean(gitConfig["fetch.prunetags"]) ??
				false,
			mergeNoFastForward: (overrides["merge.ff"] ?? mergeFf ?? true) === false,
			// `git pull` merges with `merge.ff` when `pull.ff` is unset
			pullNoFastForward:
				(overrides["pull.ff"] ??
					parseGitFastForward(gitConfig["pull.ff"]) ??
					mergeFf ??
					true) === false,
			pushSetUpstream:
				overrides["push.autoSetupRemote"] ??
				parseGitBoolean(gitConfig["push.autosetupremote"]) ??
				false,
		};
	}

	/**
	 * Get the branches that are checked out in the worktrees of a repository.
	 * @param repo The path of the repository.
	 * @returns A map from branch name to the path of the worktree it is checked out in (empty if the worktrees can't be listed).
	 */
	public getWorktreeBranches(repo: string): Promise<{ [branch: string]: string }> {
		return this.spawnGit(["worktree", "list", "--porcelain"], repo, stdout => {
			const worktrees: { [branch: string]: string } = {};
			let worktreePath = "";
			stdout.split(EOL_REGEX).forEach(line => {
				if (line.startsWith("worktree ")) {
					worktreePath = line.substring(9);
				} else if (line.startsWith("branch refs/heads/")) {
					worktrees[line.substring(18)] = worktreePath;
				}
			});
			return worktrees;
		}).catch(() => ({}));
	}

	/**
	 * Get the dangling commits of a repository (the commits in its object database that no reference reaches, ignoring reflogs, e.g. those
	 * of deleted branches and dropped stashes). The result is cached until invalidateDanglingCommits is called for the repository. Objects
	 * that `git gc` has already pruned can't be found. If they can't be determined in time, there are no dangling commits.
	 * @param repo The path of the repository.
	 * @returns The dangling commits.
	 */
	public getDanglingCommits(repo: string): Promise<DanglingCommits> {
		let danglingCommits = this.danglingCommits.get(repo);
		if (typeof danglingCommits === "undefined") {
			danglingCommits = this.findDanglingCommits(repo);
			this.danglingCommits.set(repo, danglingCommits);
		}
		return danglingCommits;
	}

	/**
	 * Invalidate the cached dangling commits of a repository (e.g. when it is refreshed or changed), so that they're found again when next needed.
	 * @param repo The path of the repository.
	 */
	public invalidateDanglingCommits(repo: string) {
		this.danglingCommits.delete(repo);
	}

	/**
	 * Find the dangling commits of a repository.
	 * @param repo The path of the repository.
	 * @returns The dangling commits.
	 */
	private findDanglingCommits(repo: string): Promise<DanglingCommits> {
		const noDanglingCommits: DanglingCommits = { tips: [], unreachable: {} };
		return this._spawnGit(
			["fsck", "--no-reflogs", "--connectivity-only", "--no-progress"],
			repo,
			stdout => parseDanglingCommits(stdout.toString()),
			false,
			DANGLING_COMMITS_TIMEOUT_MS
		)
			.then(hashes => {
				if (hashes.length === 0) return noDanglingCommits;
				return this._spawnGit(
					[
						"-c",
						"log.showSignature=false",
						"log",
						"--no-walk",
						"--format=" + this.getGitFormats(repo).log,
						...hashes,
						"--",
					],
					repo,
					stdout => parseCommitRecords(stdout.toString()),
					false,
					DANGLING_COMMITS_TIMEOUT_MS
				).then(tips => {
					tips.sort((a, b) => b.date - a.date);
					// The commits that aren't reachable from any reference or HEAD: the ancestors of the tips, and of the base commits of the dropped stashes
					// (the index & untracked files commits of the stashes aren't included)
					const revisions = unique(
						tips.map(tip => (isStashCommit(tip) ? tip.parents[0] : tip.hash))
					);
					return this._spawnGit(
						["rev-list", "--parents", ...revisions, "--not", "--all", "--"],
						repo,
						stdout => {
							const unreachable: { [hash: string]: string[] } = {};
							stdout
								.toString()
								.split(EOL_REGEX)
								.forEach(line => {
									const hashes = line.split(" ");
									if (hashes[0] !== "") unreachable[hashes[0]] = hashes.slice(1);
								});
							return { tips: tips, unreachable: unreachable };
						},
						false,
						DANGLING_COMMITS_TIMEOUT_MS
					);
				});
			})
			.catch(errorMessage => {
				this.logger.logError(
					vscode.l10n.t('Unable to find the dangling commits of the repository "') +
						repo +
						'": ' +
						errorMessage
				);
				return noDanglingCommits;
			});
	}

	/**
	 * Get the nearest ancestor of a commit that is included in the loaded commits.
	 * @param repo The path of the repository.
	 * @param commitHash The hash of the commit.
	 * @param commitLookup The lookup of the loaded commits.
	 * @returns The hash of the nearest loaded ancestor, or NULL if none could be found.
	 */
	private getNearestLoadedAncestor(
		repo: string,
		commitHash: string,
		commitLookup: { [hash: string]: number }
	): Promise<string | null> {
		return this.spawnGit(["rev-list", "--max-count=1000", commitHash], repo, stdout => {
			const hashes = stdout.split(EOL_REGEX);
			for (let i = 0; i < hashes.length; i++) {
				if (typeof commitLookup[hashes[i]] === "number") return hashes[i];
			}
			return null;
		}).catch(() => null);
	}
	/**
	 * Get the commits in a repository.
	 * @param repo The path of the repository.
	 * @param branches The list of branch heads to display, or NULL (show all).
	 * @param maxCommits The maximum number of commits to return.
	 * @param showTags Are tags are shown.
	 * @param scope The sources of the commits loaded when showing all branches. Remote branch labels are only shown when it includes remote.
	 * @param onlyFollowFirstParent Only follow the first parent of commits.
	 * @param commitOrdering The order for commits to be returned.
	 * @param remotes An array of known remotes.
	 * @param hideRemotes An array of hidden remotes.
	 * @param stashes An array of all stashes in the repository.
	 * @returns The commits in the repository.
	 */
	public getCommits(
		repo: string,
		branches: ReadonlyArray<string> | null,
		authors: ReadonlyArray<string> | null,
		maxCommits: number,
		showTags: boolean,
		scope: ReadonlyArray<RepoScope>,
		onlyFollowFirstParent: boolean,
		commitOrdering: CommitOrdering,
		remotes: ReadonlyArray<string>,
		hideRemotes: ReadonlyArray<string>,
		stashes: ReadonlyArray<GitStash>,
		simplifyByDecoration: boolean,
		pathFilter: string | readonly string[] | null,
		messageFilter: string | null = null,
		filter: InternalLogFilter = {}
	): Promise<GitCommitData> {
		const config = getConfig();
		const pathFilterActive = pathFilter !== null && pathFilter.length > 0;
		const showTagsConfig = showTags && config.showCommitsOnlyReferencedByTags;
		const showRemoteBranches = scope.includes("remote");

		const customLogArgsError =
			typeof filter.customLogArgs === "string"
				? validateCustomLogArgs(filter.customLogArgs)
				: null;
		if (customLogArgsError !== null) {
			return Promise.resolve({
				commits: [],
				head: null,
				tags: [],
				moreCommitsAvailable: false,
				error: customLogArgsError,
				pathFilterActive: false,
			});
		}

		if (showRemoteBranches && remotes.length > 0 && filter.remoteFetchSpecs === undefined) {
			return this.getRemoteFetchSpecs(repo).then(async configuredSpecs => {
				const specs = new Map(
					[...configuredSpecs].filter(([remote]) => remotes.includes(remote))
				);
				const hiddenRemoteRefs =
					hideRemotes.length === 0
						? []
						: await this.getHiddenRemoteRefs(repo, specs, hideRemotes);
				return this.getCommits(
					repo,
					branches,
					authors,
					maxCommits,
					showTags,
					scope,
					onlyFollowFirstParent,
					commitOrdering,
					remotes,
					hideRemotes,
					stashes,
					simplifyByDecoration,
					pathFilter,
					messageFilter,
					{ ...filter, remoteFetchSpecs: specs, hiddenRemoteRefs: hiddenRemoteRefs }
				);
			});
		}

		// Resolve the "HEAD + upstream" branch option, and the remote branches that have a local branch, before loading the commits
		const resolveUpstream = branches !== null && branches.includes(HEAD_AND_UPSTREAM_BRANCH);
		const resolveRemoteRefs =
			branches === null &&
			showRemoteBranches &&
			filter.remoteRefs === undefined &&
			config.onlyShowRemoteBranchesWithLocalBranches;
		if (resolveUpstream || resolveRemoteRefs) {
			return Promise.all([
				resolveUpstream ? this.getUpstreamRef(repo) : Promise.resolve(null),
				resolveRemoteRefs
					? this.getRemoteRefsWithLocalBranch(
							repo,
							filter.remoteFetchSpecs ?? new Map(),
							hideRemotes
						)
					: Promise.resolve(undefined),
			]).then(([upstream, remoteRefs]) => {
				const resolvedBranches =
					branches !== null
						? unique(
								branches.flatMap(branch =>
									branch === HEAD_AND_UPSTREAM_BRANCH
										? upstream !== null
											? ["HEAD", upstream]
											: ["HEAD"]
										: [branch]
								)
							)
						: null;
				return this.getCommits(
					repo,
					resolvedBranches,
					authors,
					maxCommits,
					showTags,
					scope,
					onlyFollowFirstParent,
					commitOrdering,
					remotes,
					hideRemotes,
					stashes,
					simplifyByDecoration,
					pathFilter,
					messageFilter,
					resolveRemoteRefs ? { ...filter, remoteRefs: remoteRefs ?? null } : filter
				);
			});
		}

		// Find the dangling commits of the Dangling scope (which only applies when showing all branches without custom revisions) before loading the commits.
		// They have a separate limit of maxCommits, so that they can't push the other commits out of the loaded commits.
		const hasCustomRevisions =
			typeof filter.customLogArgs === "string" &&
			parseCustomLogArgs(filter.customLogArgs).some(arg => !arg.startsWith("-"));
		if (
			branches === null &&
			scope.includes("dangling") &&
			filter.dangling === undefined &&
			!hasCustomRevisions
		) {
			return this.getDanglingCommits(repo).then(danglingCommits => {
				return this.getCommits(
					repo,
					branches,
					authors,
					maxCommits,
					showTags,
					scope,
					onlyFollowFirstParent,
					commitOrdering,
					remotes,
					hideRemotes,
					stashes,
					simplifyByDecoration,
					pathFilter,
					messageFilter,
					{
						...filter,
						dangling: selectDanglingCommits(danglingCommits, stashes, maxCommits),
					}
				);
			});
		}
		const dangling = branches === null ? (filter.dangling ?? null) : null;
		const numLogCommits = maxCommits + 1 + (dangling !== null ? dangling.numCommits : 0);
		const allStashes = dangling !== null ? stashes.concat(dangling.stashes) : stashes;

		// Build commits query first (spawn #1) to maintain mock-compatible spawn order
		let commitsPromise: Promise<{
			commits: (GitCommitRecord & {
				isPathFilterMatch?: boolean;
				isSyntheticParent?: boolean;
			})[];
			moreCommitsAvailable: boolean;
		}>;

		if (pathFilterActive) {
			// Spawn matching hashes (classification) and simplified topology in parallel.
			// getLog uses --full-history --simplify-merges when pathFilter is set,
			// so git handles topology filtering and parent rewriting natively.
			const matchHashesPromise = this.getMatchingHashes(
				repo,
				branches,
				authors,
				numLogCommits,
				showTagsConfig,
				scope,
				onlyFollowFirstParent,
				commitOrdering,
				remotes,
				hideRemotes,
				stashes,
				simplifyByDecoration,
				pathFilter!,
				messageFilter,
				filter
			);
			const logPromise = this.getLog(
				repo,
				branches,
				authors,
				numLogCommits,
				showTagsConfig,
				scope,
				onlyFollowFirstParent,
				commitOrdering,
				remotes,
				hideRemotes,
				stashes,
				simplifyByDecoration,
				pathFilter!,
				messageFilter,
				filter
			);
			commitsPromise = Promise.all([matchHashesPromise, logPromise]).then(
				([{ hashes }, logCommits]) => {
					const limited = limitCommits(
						logCommits,
						maxCommits,
						dangling !== null ? dangling.hashes : null
					);
					return {
						commits: limited.commits.map(c => ({
							...c,
							isPathFilterMatch: hashes.has(c.hash),
							isSyntheticParent: !hashes.has(c.hash),
						})),
						moreCommitsAvailable: limited.moreCommitsAvailable,
					};
				}
			);
		} else {
			commitsPromise = this.getLog(
				repo,
				branches,
				authors,
				numLogCommits,
				showTagsConfig,
				scope,
				onlyFollowFirstParent,
				commitOrdering,
				remotes,
				hideRemotes,
				stashes,
				simplifyByDecoration,
				null,
				messageFilter,
				filter
			).then(commits =>
				limitCommits(commits, maxCommits, dangling !== null ? dangling.hashes : null)
			);
		}

		// Refs query (spawn #2) after commits to preserve spawn order
		const refsPromise = this.getRefs(
			repo,
			showRemoteBranches,
			config.showRemoteHeads,
			filter.hiddenRemoteRefs ?? []
		).then(
			(refData: GitRefData) => refData,
			(errorMessage: string) => errorMessage
		);

		return Promise.all([commitsPromise, refsPromise])
			.then(async results => {
				let { commits, moreCommitsAvailable } = results[0];
				let refData: GitRefData | string = results[1],
					i;

				// It doesn't matter if getRefs() was rejected if no commits exist
				if (typeof refData === "string") {
					// getRefs() returned an error message (string)
					if (commits.length > 0) {
						// Commits exist, throw the error
						throw refData;
					} else {
						// No commits exist, so getRefs() will always return an error. Set refData to the default value
						refData = { head: null, heads: [], tags: [], remotes: [] };
					}
				}

				const remoteRefs = filter.remoteRefs;
				if (Array.isArray(remoteRefs)) {
					// Only label the remote branches that have a local branch
					refData.remotes = refData.remotes.filter(remote =>
						remoteRefs.includes("refs/remotes/" + remote.name)
					);
				}

				// A stash commit loaded by git log (e.g. through the reflog of refs/stash with the Reflog scope) is shown as a stash, so the commits
				// that only hold its index and untracked files (its second and third parents) aren't shown as commits of their own
				const stashHashes = new Set(allStashes.map(stash => stash.hash)),
					stashInternals = new Set<string>();
				commits.forEach(commit => {
					if (stashHashes.has(commit.hash))
						commit.parents.slice(1).forEach(parent => stashInternals.add(parent));
				});
				if (stashInternals.size > 0) {
					commits = commits
						.filter(commit => !stashInternals.has(commit.hash))
						.map(commit =>
							stashHashes.has(commit.hash)
								? { ...commit, parents: commit.parents.slice(0, 1) }
								: commit
						);
				}

				if (filter.hideMergeCommits) {
					// Hide merge commits, unless they are referenced by HEAD, a branch or a tag
					const referenced = new Set<string>(
						[...refData.heads, ...refData.tags, ...refData.remotes].map(ref => ref.hash)
					);
					if (refData.head !== null) referenced.add(refData.head);
					commits = removeMergeCommits(commits, referenced);
				}

				// Fallback: if HEAD still not in filtered commits (e.g. not in getLog result)
				if (
					typeof refData !== "string" &&
					refData.head !== null &&
					pathFilterActive &&
					!commits.some(c => c.hash === refData.head)
				) {
					const headCommit = await this.getCommitRecord(repo, refData.head);
					if (headCommit !== null) {
						const commitHashSet = new Set(commits.map(c => c.hash));
						const rewrittenParents = headCommit.parents.filter(p =>
							commitHashSet.has(p)
						);
						let insertIdx = 0;
						while (
							insertIdx < commits.length &&
							commits[insertIdx].date > headCommit.date
						) {
							insertIdx++;
						}
						const headParentsChanged =
							headCommit.parents.length !== rewrittenParents.length ||
							headCommit.parents.some((p, idx) => p !== rewrittenParents[idx]);
						commits.splice(insertIdx, 0, {
							...headCommit,
							parents: rewrittenParents,
							isPathFilterMatch: false,
							isSyntheticParent: headParentsChanged,
						});
					}
				}

				if (refData.head !== null && config.showUncommittedChanges) {
					for (i = 0; i < commits.length; i++) {
						if (refData.head === commits[i].hash) {
							const numUncommittedChanges = await this.getUncommittedChanges(repo);
							if (numUncommittedChanges > 0) {
								commits.unshift({
									hash: UNCOMMITTED,
									parents: [refData.head],
									author: "*",
									email: "",
									date: Math.round(new Date().getTime() / 1000),
									message:
										vscode.l10n.t("Uncommitted Changes (") +
										numUncommittedChanges +
										")",
								});
							}
							break;
						}
					}
				}

				let commitNodes: DeepWriteable<GitCommit>[] = [];
				let commitLookup: { [hash: string]: number } = {};

				for (i = 0; i < commits.length; i++) {
					commitLookup[commits[i].hash] = i;
					commitNodes.push({
						...commits[i],
						heads: [],
						tags: [],
						remotes: [],
						stash: null,
						isSyntheticParent: commits[i].isSyntheticParent ?? false,
						isPathFilterMatch: commits[i].isPathFilterMatch ?? true,
					});
				}

				/* Anchor stashes whose base commit isn't loaded (e.g. after a rebase while only some branches are shown) to their nearest loaded ancestor */
				const stashAnchors: { [stashHash: string]: string } = {};
				if (branches !== null && !pathFilterActive && messageFilter === null) {
					for (i = 0; i < stashes.length; i++) {
						if (
							typeof commitLookup[stashes[i].hash] !== "number" &&
							typeof commitLookup[stashes[i].baseHash] !== "number"
						) {
							const anchor = await this.getNearestLoadedAncestor(
								repo,
								stashes[i].baseHash,
								commitLookup
							);
							if (anchor !== null) stashAnchors[stashes[i].hash] = anchor;
						}
					}
				}

				/* Insert Stashes (including the dropped stashes found by the Dangling scope) */
				let toAdd: { index: number; data: GitStash; parent: string }[] = [];
				for (i = 0; i < allStashes.length; i++) {
					if (typeof commitLookup[allStashes[i].hash] === "number") {
						commitNodes[commitLookup[allStashes[i].hash]].stash = {
							selector: allStashes[i].selector,
							baseHash: allStashes[i].baseHash,
							untrackedFilesHash: allStashes[i].untrackedFilesHash,
						};
					} else if (typeof commitLookup[allStashes[i].baseHash] === "number") {
						toAdd.push({
							index: commitLookup[allStashes[i].baseHash],
							data: allStashes[i],
							parent: allStashes[i].baseHash,
						});
					} else if (typeof stashAnchors[allStashes[i].hash] === "string") {
						toAdd.push({
							index: commitLookup[stashAnchors[allStashes[i].hash]],
							data: allStashes[i],
							parent: stashAnchors[allStashes[i].hash],
						});
					} else if (i >= stashes.length) {
						// A dropped stash whose base commit isn't loaded (e.g. it's on a branch when neither Local nor Remote is selected) is placed by its
						// date, with the base commit as a parent that isn't loaded
						const date = allStashes[i].date,
							index = commitNodes.findIndex(
								commit => commit.hash !== UNCOMMITTED && commit.date < date
							);
						toAdd.push({
							index: index > -1 ? index : commitNodes.length,
							data: allStashes[i],
							parent: allStashes[i].baseHash,
						});
					}
				}
				toAdd.sort((a, b) =>
					a.index !== b.index ? a.index - b.index : b.data.date - a.data.date
				);
				for (i = toAdd.length - 1; i >= 0; i--) {
					let stash = toAdd[i].data;
					commitNodes.splice(toAdd[i].index, 0, {
						hash: stash.hash,
						parents: [toAdd[i].parent],
						author: stash.author,
						email: stash.email,
						date: stash.date,
						message: stash.message,
						heads: [],
						tags: [],
						remotes: [],
						stash: {
							selector: stash.selector,
							baseHash: stash.baseHash,
							untrackedFilesHash: stash.untrackedFilesHash,
						},
						isSyntheticParent: false,
						isPathFilterMatch: true,
					});
				}
				for (i = 0; i < commitNodes.length; i++) {
					// Correct commit lookup after stashes have been spliced in
					commitLookup[commitNodes[i].hash] = i;
					// Mark the commits that aren't reachable from any branch, tag, stash or HEAD
					if (dangling !== null && dangling.hashes.has(commitNodes[i].hash))
						commitNodes[i].dangling = true;
				}

				/* Annotate Heads */
				for (i = 0; i < refData.heads.length; i++) {
					if (typeof commitLookup[refData.heads[i].hash] === "number")
						commitNodes[commitLookup[refData.heads[i].hash]].heads.push(
							refData.heads[i].name
						);
				}

				/* Annotate Tags */
				if (showTags) {
					for (i = 0; i < refData.tags.length; i++) {
						if (typeof commitLookup[refData.tags[i].hash] === "number")
							commitNodes[commitLookup[refData.tags[i].hash]].tags.push({
								name: refData.tags[i].name,
								annotated: refData.tags[i].annotated,
							});
					}
				}

				/* Annotate Remotes */
				for (i = 0; i < refData.remotes.length; i++) {
					if (typeof commitLookup[refData.remotes[i].hash] === "number") {
						const name = refData.remotes[i].name,
							source = getRemoteBranchSource(
								"refs/remotes/" + name,
								filter.remoteFetchSpecs
							);
						commitNodes[commitLookup[refData.remotes[i].hash]].remotes.push(
							remoteTrackingLabel(name, source)
						);
					}
				}

				/* Annotate orphaned refs to nearest ancestor (path filter only) */
				if (pathFilterActive) {
					const orphanedByHash = new Map<
						string,
						{
							heads: string[];
							tags: { name: string; annotated: boolean }[];
							remotes: DeepWriteable<GitCommit>["remotes"];
						}
					>();

					const addOrphaned = (hash: string) => {
						if (!orphanedByHash.has(hash)) {
							orphanedByHash.set(hash, { heads: [], tags: [], remotes: [] });
						}
						return orphanedByHash.get(hash)!;
					};

					for (i = 0; i < refData.heads.length; i++) {
						if (typeof commitLookup[refData.heads[i].hash] !== "number") {
							addOrphaned(refData.heads[i].hash).heads.push(refData.heads[i].name);
						}
					}
					if (showTags) {
						// An annotated tag is listed twice, with the hash of the tag object and with the hash of its commit (annotated). Only
						// the latter is a commit, the tag object would otherwise be attached to an ancestor as a second copy of the tag.
						const annotatedTagNames = new Set(
							refData.tags.filter(tag => tag.annotated).map(tag => tag.name)
						);
						for (i = 0; i < refData.tags.length; i++) {
							if (
								typeof commitLookup[refData.tags[i].hash] !== "number" &&
								(refData.tags[i].annotated ||
									!annotatedTagNames.has(refData.tags[i].name))
							) {
								addOrphaned(refData.tags[i].hash).tags.push({
									name: refData.tags[i].name,
									annotated: refData.tags[i].annotated,
								});
							}
						}
					}
					for (i = 0; i < refData.remotes.length; i++) {
						if (typeof commitLookup[refData.remotes[i].hash] !== "number") {
							const name = refData.remotes[i].name,
								source = getRemoteBranchSource(
									"refs/remotes/" + name,
									filter.remoteFetchSpecs
								);
							addOrphaned(refData.remotes[i].hash).remotes.push(
								remoteTrackingLabel(name, source)
							);
						}
					}

					const orphanedEntries = Array.from(orphanedByHash.entries());
					const ancestors = await evalPromises(orphanedEntries, 4, ([hash]) =>
						this.findNearestAncestorInSet(repo, hash, commitLookup).catch(() => null)
					);
					for (let j = 0; j < orphanedEntries.length; j++) {
						const ancestor = ancestors[j];
						if (ancestor !== null) {
							const node = commitNodes[commitLookup[ancestor]];
							const refs = orphanedEntries[j][1];
							node.heads.push(...refs.heads);
							node.tags.push(...refs.tags);
							node.remotes.push(...refs.remotes);
						}
					}
				}

				return {
					commits: commitNodes,
					head: refData.head,
					tags: unique(refData.tags.map(tag => tag.name)),
					moreCommitsAvailable: moreCommitsAvailable,
					error: null,
					pathFilterActive: pathFilterActive,
				};
			})
			.catch(errorMessage => {
				return {
					commits: [],
					head: null,
					tags: [],
					moreCommitsAvailable: false,
					error: errorMessage,
					pathFilterActive: false,
				};
			});
	}

	/**
	 * Get the full name of the upstream of the checked out branch.
	 * @param repo The path of the repository.
	 * @returns The full reference name (e.g. `refs/remotes/origin/main`), or NULL if there is no upstream.
	 */
	private getUpstreamRef(repo: string): Promise<string | null> {
		return this.spawnGit(["rev-parse", "--symbolic-full-name", "@{upstream}"], repo, stdout => {
			const ref = stdout.trim();
			return ref !== "" ? ref : null;
		}).catch(() => null);
	}

	/**
	 * Get the remote-tracking branches that have a corresponding local branch, i.e. a local branch with the same name, or a local branch tracking it.
	 * @param repo The path of the repository.
	 * @param remotes An array of known remotes.
	 * @param hideRemotes An array of hidden remotes.
	 * @returns The full reference names of the remote-tracking branches, or NULL if they couldn't be determined.
	 */
	private getRemoteRefsWithLocalBranch(
		repo: string,
		specs: RemoteFetchSpecs,
		hideRemotes: ReadonlyArray<string>
	): Promise<string[] | null> {
		return this.spawnGit(
			["for-each-ref", "--format=%(refname)%00%(upstream)", "refs/heads", "refs/remotes"],
			repo,
			stdout => {
				const localBranches = new Set<string>(),
					upstreams = new Set<string>(),
					remoteRefs: string[] = [];
				stdout.split(EOL_REGEX).forEach(line => {
					const [ref, upstream] = line.split("\0");
					if (ref.startsWith("refs/heads/")) {
						localBranches.add(ref.substring(11));
						if (upstream) upstreams.add(upstream);
					} else if (ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD")) {
						remoteRefs.push(ref);
					}
				});
				return remoteRefs.filter(ref => {
					const source = getRemoteBranchSource(ref, specs);
					if (source !== null && hideRemotes.includes(source.remote)) return false;
					return (
						upstreams.has(ref) || (source !== null && localBranches.has(source.branch))
					);
				});
			}
		).catch(() => null);
	}

	/**
	 * Get various Git config variables for a repository that are consumed by the Git Graph View.
	 * @param repo The path of the repository.
	 * @param remotes An array of known remotes.
	 * @returns The config data.
	 */
	public getConfig(repo: string, remotes: ReadonlyArray<string>): Promise<GitRepoConfigData> {
		return Promise.all([
			this.getConfigList(repo),
			this.getConfigList(repo, GitConfigLocation.Local),
			this.getConfigList(repo, GitConfigLocation.Global),
			this.getAuthorList(repo),
		])
			.then(results => {
				const consolidatedConfigs = results[0],
					localConfigs = results[1],
					globalConfigs = results[2],
					authors = results[3];

				const branches: GitRepoConfigBranches = {};
				Object.keys(localConfigs).forEach(key => {
					// branch.<name>.remote, branch.<name>.pushremote and branch.<name>.merge (the upstream ref on the remote)
					const match = key.match(BRANCH_CONFIG_KEY_REGEXP);
					if (match === null) return;
					const branchName = match[1],
						field =
							match[2] === "pushremote"
								? "pushRemote"
								: (match[2] as "remote" | "merge");
					const existing = Object.prototype.hasOwnProperty.call(branches, branchName)
						? branches[branchName]
						: { pushRemote: null, remote: null, merge: null };
					branches[branchName] = Object.assign({}, existing, {
						[field]: localConfigs[key],
					});
				});
				return {
					config: {
						branches: branches,
						authors,
						diffTool: getConfigValue(consolidatedConfigs, GitConfigKey.DiffTool),
						guiDiffTool: getConfigValue(consolidatedConfigs, GitConfigKey.DiffGuiTool),
						pushDefault: getConfigValue(
							consolidatedConfigs,
							GitConfigKey.RemotePushDefault
						),
						remotes: remotes.map(remote => ({
							name: remote,
							url: getConfigValue(localConfigs, "remote." + remote + ".url"),
							pushUrl: getConfigValue(localConfigs, "remote." + remote + ".pushurl"),
						})),
						user: {
							name: {
								local: getConfigValue(localConfigs, GitConfigKey.UserName),
								global: getConfigValue(globalConfigs, GitConfigKey.UserName),
							},
							email: {
								local: getConfigValue(localConfigs, GitConfigKey.UserEmail),
								global: getConfigValue(globalConfigs, GitConfigKey.UserEmail),
							},
						},
					},
					error: null,
				};
			})
			.catch(errorMessage => {
				return {
					config: null,
					error:
						errorMessage ||
						vscode.l10n.t(
							"An unexpected error occurred while spawning the Git child process."
						),
				};
			});
	}

	private getAuthorList(repo: string): Promise<ActionedUser[]> {
		const useMailmap = this.useMailmap(repo);
		const format = useMailmap ? "%aN%x00%aE" : "%an%x00%ae";
		const args = [
			"-c",
			"log.showSignature=false",
			"log",
			"--all",
			"--reflog",
			"--format=" + format,
			"--",
		];
		return this.spawnGit(args, repo, stdout => {
			const authors = new Map<string, ActionedUser>();
			for (const line of stdout.split(RECORD_EOL_REGEX)) {
				const [name, email] = line.split("\0");
				if (email === undefined) continue;
				const id = email !== "" ? "\0" + email : name;
				if (!authors.has(id)) authors.set(id, { name: name, email: email, id: id });
			}
			return Array.from(authors.values()).sort(
				(a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email)
			);
		});
	}

	/* Get Data Methods - Commit Details View */

	/**
	 * Get the commit details for the Commit Details View.
	 * @param repo The path of the repository.
	 * @param commitHash The hash of the commit open in the Commit Details View.
	 * @param hasParents Does the commit have parents
	 * @returns The commit details.
	 */
	public getCommitDetails(
		repo: string,
		commitHash: string,
		hasParents: boolean
	): Promise<GitCommitDetailsData> {
		// '~1' rather than '^', as '^' is an escape character when Git is run via a Windows batch file (e.g. git.bat)
		const fromCommit = commitHash + (hasParents ? "~1" : "");
		return Promise.all([
			this.getCommitDetailsBase(repo, commitHash),
			this.getDiffNameStatus(repo, fromCommit, commitHash),
			this.getDiffNumStat(repo, fromCommit, commitHash),
		])
			.then(results => {
				results[0].fileChanges = generateFileChanges(results[1], results[2], null);
				return { commitDetails: results[0], error: null };
			})
			.catch(errorMessage => {
				return { commitDetails: null, error: errorMessage };
			});
	}

	/**
	 * Get the stash details for the Commit Details View.
	 * @param repo The path of the repository.
	 * @param commitHash The hash of the stash commit open in the Commit Details View.
	 * @param stash The stash.
	 * @returns The stash details.
	 */
	public getStashDetails(
		repo: string,
		commitHash: string,
		stash: GitCommitStash
	): Promise<GitCommitDetailsData> {
		return Promise.all([
			this.getCommitDetailsBase(repo, commitHash),
			this.getDiffNameStatus(repo, stash.baseHash, commitHash),
			this.getDiffNumStat(repo, stash.baseHash, commitHash),
			stash.untrackedFilesHash !== null
				? this.getDiffNameStatus(repo, stash.untrackedFilesHash, stash.untrackedFilesHash)
				: Promise.resolve([]),
			stash.untrackedFilesHash !== null
				? this.getDiffNumStat(repo, stash.untrackedFilesHash, stash.untrackedFilesHash)
				: Promise.resolve([]),
		])
			.then(results => {
				results[0].fileChanges = generateFileChanges(results[1], results[2], null);
				if (stash.untrackedFilesHash !== null) {
					generateFileChanges(results[3], results[4], null).forEach(fileChange => {
						if (fileChange.type === GitFileStatus.Added) {
							fileChange.type = GitFileStatus.Untracked;
							results[0].fileChanges.push(fileChange);
						}
					});
				}
				return { commitDetails: results[0], error: null };
			})
			.catch(errorMessage => {
				return { commitDetails: null, error: errorMessage };
			});
	}

	/**
	 * Get the uncommitted details for the Commit Details View.
	 * @param repo The path of the repository.
	 * @param group The group of uncommitted changes: all changes (HEAD to the working tree), the staged changes (HEAD to the index), or the unstaged changes (the index to the working tree, including untracked files).
	 * @returns The uncommitted details.
	 */
	public getUncommittedDetails(
		repo: string,
		group: UncommittedGroup = "all"
	): Promise<GitCommitDetailsData> {
		const fileChanges: Promise<Writeable<GitFileChange>[]> =
			group === "all"
				? Promise.all([
						this.getDiffNameStatus(repo, "HEAD", ""),
						this.getDiffNumStat(repo, "HEAD", ""),
						this.getStatus(repo),
					]).then(results => generateFileChanges(results[0], results[1], results[2]))
				: Promise.all([
						this.getIndexDiff(repo, group === "staged", "--name-status").then(
							parseDiffNameStatus
						),
						this.getIndexDiff(repo, group === "staged", "--numstat").then(
							parseDiffNumStat
						),
						group === "unstaged"
							? this.getStatus(repo).then((status): GitStatusFiles => ({
									deleted: [],
									untracked: status.untracked,
								}))
							: Promise.resolve(null),
					]).then(results => generateFileChanges(results[0], results[1], results[2]));

		return fileChanges
			.then(fileChanges => {
				return {
					commitDetails: {
						hash: UNCOMMITTED,
						parents: [],
						author: "",
						authorEmail: "",
						authorDate: 0,
						committer: "",
						committerEmail: "",
						committerDate: 0,
						signature: null,
						body: "",
						fileChanges: fileChanges,
					},
					error: null,
				};
			})
			.catch(errorMessage => {
				return { commitDetails: null, error: errorMessage };
			});
	}

	/**
	 * Get the comparison details for the Commit Comparison View.
	 * @param repo The path of the repository.
	 * @param fromHash The commit hash the comparison is from.
	 * @param toHash The commit hash the comparison is to.
	 * @returns The comparison details.
	 */
	public getCommitComparison(
		repo: string,
		fromHash: string,
		toHash: string
	): Promise<GitCommitComparisonData> {
		return Promise.all([
			this.getDiffNameStatus(repo, fromHash, toHash === UNCOMMITTED ? "" : toHash),
			this.getDiffNumStat(repo, fromHash, toHash === UNCOMMITTED ? "" : toHash),
			toHash === UNCOMMITTED ? this.getStatus(repo) : Promise.resolve(null),
		])
			.then(results => {
				return {
					fileChanges: generateFileChanges(results[0], results[1], results[2]),
					error: null,
				};
			})
			.catch(errorMessage => {
				return { fileChanges: [], error: errorMessage };
			});
	}

	/**
	 * Get the contents of a file at a specific revision.
	 * @param repo The path of the repository.
	 * @param commitHash The commit hash specifying the revision of the file.
	 * @param filePath The path of the file relative to the repositories root.
	 * @returns The file contents.
	 */
	public getCommitFile(repo: string, commitHash: string, filePath: string) {
		return this._spawnGit(["show", commitHash + ":" + filePath], repo, stdout => {
			const encoding = getConfig(repo).fileEncoding;
			return decode(stdout, encodingExists(encoding) ? encoding : "utf8");
		});
	}

	/* Get Data Methods - General */

	/**
	 * Get the subject of a commit.
	 * @param repo The path of the repository.
	 * @param commitHash The commit hash.
	 * @returns The subject string, or NULL if an error occurred.
	 */
	public getCommitSubject(repo: string, commitHash: string): Promise<string | null> {
		return this.spawnGit(
			["-c", "log.showSignature=false", "log", "--format=%s", "-n", "1", commitHash, "--"],
			repo,
			stdout => {
				return stdout.trim().replace(/\s+/g, " ");
			}
		).then(
			subject => subject,
			() => null
		);
	}

	/**
	 * Get the full message (subject and body) of a commit.
	 * @param repo The path of the repository.
	 * @param commitHash The commit hash.
	 * @returns The message, or NULL if an error occurred.
	 */
	public getCommitMessage(repo: string, commitHash: string): Promise<string | null> {
		return this.spawnGit(
			["-c", "log.showSignature=false", "log", "--format=%B", "-n", "1", commitHash, "--"],
			repo,
			stdout => {
				return stdout.replace(/\s+$/, "");
			}
		).then(
			message => message,
			() => null
		);
	}

	/**
	 * Get the notes (`git notes`, of the default notes ref) of a commit.
	 * @param repo The path of the repository.
	 * @param commitHash The commit hash.
	 * @returns The notes, or NULL if the commit has no notes.
	 */
	public getCommitNotes(repo: string, commitHash: string): Promise<string | null> {
		return this.spawnGit(["notes", "show", commitHash], repo, stdout =>
			stdout.replace(/\s+$/, "")
		).then(
			notes => (notes !== "" ? notes : null),
			() => null
		);
	}

	/**
	 * Get the names of the local and remote branches that contain a commit.
	 * @param repo The path of the repository.
	 * @param commitHash The commit hash.
	 * @returns The branch names (remote branches are prefixed with their remote, e.g. "origin/main").
	 */
	public getBranchesContainingCommit(
		repo: string,
		commitHash: string
	): Promise<{ branches: string[]; error: ErrorInfo }> {
		return this.spawnGit(
			["branch", "-a", "--no-color", "--contains=" + commitHash],
			repo,
			stdout => {
				return stdout
					.split(EOL_REGEX)
					.filter(line => line.length > 2)
					.map(line => line.substring(2).split(" -> ")[0])
					.filter(
						branchName =>
							!INVALID_BRANCH_REGEXP.test(branchName) &&
							!REMOTE_HEAD_BRANCH_REGEXP.test(branchName)
					)
					.map(branchName =>
						branchName.startsWith("remotes/") ? branchName.substring(8) : branchName
					);
			}
		).then(
			branches => ({ branches: branches, error: null }),
			errorMessage => ({ branches: [], error: errorMessage })
		);
	}

	/**
	 * Get the patch of a commit, as output by `git show --patch`.
	 * @param repo The path of the repository.
	 * @param commitHash The commit hash.
	 * @returns The patch.
	 */
	public getCommitShowPatch(repo: string, commitHash: string): Promise<string> {
		return this.spawnGit(
			[
				"-c",
				"log.showSignature=false",
				"show",
				"--patch",
				"--no-color",
				"--format=fuller",
				commitHash,
				"--",
			],
			repo,
			stdout => stdout
		);
	}

	/**
	 * Get the paths of all files in the tree of a commit.
	 * @param repo The path of the repository.
	 * @param commitHash The commit hash.
	 * @returns The file paths, relative to the root of the repository.
	 */
	public getFilesAtCommit(repo: string, commitHash: string): Promise<string[]> {
		return this.spawnGit(["ls-tree", "-r", "--name-only", "-z", commitHash], repo, stdout =>
			stdout.split("\0").filter(filePath => filePath !== "")
		);
	}

	/**
	 * Get the patch of a commit (in the `git format-patch` mailbox format, which can be applied with `git am`).
	 * Merge commits are output by `git show` relative to their first parent, as `git format-patch` skips them.
	 * @param repo The path of the repository.
	 * @param commitHash The commit hash.
	 * @returns The patch, or an error message.
	 */
	public async getCommitPatch(
		repo: string,
		commitHash: string,
		requireMailbox = false
	): Promise<{ patch: string | null; error: ErrorInfo }> {
		if (!COMMIT_HASH_REGEXP.test(commitHash)) {
			return { patch: null, error: vscode.l10n.t("Invalid commit hash.") };
		}
		try {
			let patch = await this.spawnGit(
				[
					"-c",
					"log.showSignature=false",
					"format-patch",
					"-1",
					"--stdout",
					"--no-signature",
					"--no-zero-commit",
					commitHash,
				],
				repo,
				stdout => stdout
			);
			const source = patch.match(/^From ([0-9a-f]{40,64}) /)?.[1];
			if (source === undefined || !source.startsWith(commitHash.toLowerCase())) {
				if (requireMailbox)
					return {
						patch: null,
						error:
							vscode.l10n.t("Commit ") +
							abbrevCommit(commitHash) +
							vscode.l10n.t(
								" cannot be exported as a mailbox patch. Choose Git Diff to save a plain diff."
							),
					};
				patch = await this.spawnGit(
					[
						"-c",
						"log.showSignature=false",
						"show",
						"--format=fuller",
						"--patch",
						"-m",
						"--first-parent",
						commitHash,
					],
					repo,
					stdout => stdout
				);
			}
			return { patch: patch, error: null };
		} catch (error) {
			return { patch: null, error: error as ErrorInfo };
		}
	}

	/**
	 * Save the patches of one or more commits to a file.
	 * @param repo The path of the repository.
	 * @param commitHashes The commit hashes, ordered newest to oldest.
	 * @param filePath The path of the file to save the patches to.
	 * @returns The ErrorInfo from the executed commands.
	 */
	public async savePatch(
		repo: string,
		commitHashes: ReadonlyArray<string>,
		filePath: string
	): Promise<ErrorInfo> {
		if (commitHashes.length === 0)
			return vscode.l10n.t("Select a commit before saving a patch.");
		const patches: string[] = [];
		if (filePath.toLowerCase().endsWith(".diff")) {
			if (commitHashes.length !== 1)
				return vscode.l10n.t("Select one commit to save a Git diff.");
			const hash = commitHashes[0];
			if (!COMMIT_HASH_REGEXP.test(hash)) return vscode.l10n.t("Invalid commit hash.");
			try {
				const diff = await this.spawnGit(
					[
						"-c",
						"log.showSignature=false",
						"show",
						"--format=",
						"--patch",
						"--binary",
						"--no-color",
						"--first-parent",
						"-m",
						hash,
						"--",
					],
					repo,
					stdout => stdout
				);
				if (diff === "") return vscode.l10n.t("The selected commit has no diff to save.");
				patches.push(diff);
			} catch (error) {
				return String(error);
			}
		} else {
			// Oldest first, so the mailbox can be applied in order.
			for (const hash of commitHashes.slice().reverse()) {
				const result = await this.getCommitPatch(repo, hash, true);
				if (result.patch === null) return result.error;
				patches.push(result.patch);
			}
		}
		try {
			fs.writeFileSync(filePath, patches.join(""));
			return null;
		} catch (error) {
			return (
				vscode.l10n.t('Unable to write the patch file "') +
				filePath +
				'": ' +
				(error instanceof Error ? error.message : String(error))
			);
		}
	}

	/**
	 * Apply a patch file to a repository.
	 * @param repo The path of the repository.
	 * @param filePath The path of the patch file.
	 * @param mode `am` => create commits from a mailbox (`git am`), `apply` => apply to the working tree, `applyIndex` => apply to the working tree and index.
	 * @param threeWay Fall back to a 3-way merge if the patch doesn't apply cleanly.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async applyPatch(
		repo: string,
		filePath: string,
		mode: ApplyPatchMode,
		threeWay: boolean
	): Promise<ErrorInfo> {
		if (mode === "apply" && threeWay) {
			return vscode.l10n.t(
				"Three-way application requires the index. Select the Working Tree & Index or Mailbox mode."
			);
		}
		let amStatePath: string | null = null;
		if (mode === "am") {
			try {
				amStatePath = await this.spawnGit(
					["rev-parse", "--git-path", "rebase-apply"],
					repo,
					stdout => path.resolve(repo, stdout.replace(/\r?\n$/, ""))
				);
				if (await gitStateExists(amStatePath)) {
					return vscode.l10n.t(
						"A patch or rebase operation is already in progress. Finish or abort it before applying a patch."
					);
				}
			} catch (error) {
				return String(error);
			}
		}
		const args = mode === "am" ? ["am"] : ["apply"];
		if (mode === "applyIndex") {
			args.push("--index");
		}
		if (threeWay) {
			args.push("--3way");
		}
		if (mode === "am") {
			args.push(...getSignArgs(repo));
		}
		args.push("--", filePath);
		const error = await this.runGitCommand(
			args,
			repo,
			undefined,
			mode === "am" ? { LC_ALL: "C" } : undefined
		);
		if (error !== null && amStatePath !== null && /(?:^|\n)Patch failed at /m.test(error)) {
			try {
				if (await gitStateExists(path.join(amStatePath, "applying"))) {
					const abortError = await this.runGitCommand(["am", "--abort"], repo);
					return (
						error +
						(abortError === null
							? "\n\n" + vscode.l10n.t("The patch operation was rolled back.")
							: "\n\n" +
								vscode.l10n.t("Unable to roll back the patch operation: ") +
								abortError)
					);
				}
			} catch (stateError) {
				return (
					error +
					"\n\n" +
					vscode.l10n.t(
						"Unable to determine whether the patch operation can be rolled back: "
					) +
					String(stateError)
				);
			}
		}
		return error;
	}

	/**
	 * Get the best common ancestor (merge base) of commits.
	 * @param repo The path of the repository.
	 * @param commitHashes The commit hashes.
	 * @returns The hash of the merge base, or an error message.
	 */
	public getMergeBase(
		repo: string,
		commitHashes: ReadonlyArray<string>
	): Promise<{ mergeBase: string | null; error: ErrorInfo }> {
		if (commitHashes.length < 2 || commitHashes.some(hash => !COMMIT_HASH_REGEXP.test(hash))) {
			return Promise.resolve({
				mergeBase: null,
				error: vscode.l10n.t("At least two valid commits are required."),
			});
		}
		return this.spawnGit(["merge-base", ...commitHashes], repo, stdout => stdout.trim()).then(
			mergeBase =>
				mergeBase !== ""
					? { mergeBase: mergeBase, error: null }
					: {
							mergeBase: null,
							error: vscode.l10n.t("The commits don't have a common ancestor."),
						},
			(error: string) => ({
				mergeBase: null,
				error:
					error !== ""
						? error
						: vscode.l10n.t("The commits don't have a common ancestor."),
			})
		);
	}

	/**
	 * Get the subjects of the commits reachable from `toHash`, but not from `fromHash` (`git log fromHash..toHash`), oldest first.
	 * @param repo The path of the repository.
	 * @param fromHash The older commit hash (excluded).
	 * @param toHash The newer commit hash (included).
	 * @returns The subjects (one per line), or an error message.
	 */
	public getCommitSubjectsBetween(
		repo: string,
		fromHash: string,
		toHash: string
	): Promise<{ subjects: string | null; error: ErrorInfo }> {
		if (!COMMIT_HASH_REGEXP.test(fromHash) || !COMMIT_HASH_REGEXP.test(toHash)) {
			return Promise.resolve({
				subjects: null,
				error: vscode.l10n.t("Invalid commit hash."),
			});
		}
		return this.spawnGit(
			[
				"-c",
				"log.showSignature=false",
				"log",
				"--format=%s",
				"--reverse",
				fromHash + ".." + toHash,
				"--",
			],
			repo,
			stdout => stdout.replace(/\s+$/, "")
		).then(
			subjects => ({ subjects: subjects, error: null }),
			(error: string) => ({ subjects: null, error: error })
		);
	}

	/**
	 * Get the entries of the reflog of HEAD.
	 * @param repo The path of the repository.
	 * @param maxEntries The maximum number of entries to return.
	 * @returns The reflog entries (newest first), dated when each entry was recorded rather than when its commit was made.
	 */
	public getReflog(
		repo: string,
		maxEntries: number
	): Promise<{ hash: string; selector: string; message: string; date: number }[]> {
		return this.spawnGit(
			[
				"-c",
				"log.showSignature=false",
				"reflog",
				"show",
				"--date=unix",
				"--format=%H%x00%gd%x00%gs",
				"-n",
				maxEntries.toString(),
				"HEAD",
				"--",
			],
			repo,
			stdout => {
				return stdout
					.split(EOL_REGEX)
					.filter(line => line !== "")
					.map((line, index) => {
						// With --date, %gd is the time of the entry (e.g. HEAD@{1587559258}) instead of its position, which is the selector
						const fields = line.split("\0"),
							recordedAt = /@\{(\d+)\}$/.exec(fields[1] || "");
						return {
							hash: fields[0],
							selector: "HEAD@{" + index + "}",
							message: fields[2] || "",
							date: recordedAt !== null ? parseInt(recordedAt[1]) : 0,
						};
					});
			}
		);
	}

	/**
	 * Get the backup references created before dangerous actions.
	 * @param repo The path of the repository.
	 * @returns The backups (newest first).
	 */
	public getBackups(repo: string): Promise<{ ref: string; hash: string; subject: string }[]> {
		return this.spawnGit(
			[
				"for-each-ref",
				"--sort=-refname",
				"--format=%(refname)%00%(objectname)%00%(subject)",
				BACKUP_REF_PREFIX,
			],
			repo,
			stdout => {
				return stdout
					.split(EOL_REGEX)
					.filter(line => line !== "")
					.map(line => {
						const fields = line.split("\0");
						return { ref: fields[0], hash: fields[1] || "", subject: fields[2] || "" };
					});
			}
		);
	}

	/**
	 * Delete backup references.
	 * @param repo The path of the repository.
	 * @param refs The backup references to delete.
	 * @returns The ErrorInfo from the executed commands.
	 */
	public async deleteBackups(repo: string, refs: ReadonlyArray<string>): Promise<ErrorInfo> {
		for (const ref of refs) {
			if (!ref.startsWith(BACKUP_REF_PREFIX)) {
				return vscode.l10n.t('Invalid backup reference "') + ref + '".';
			}
			const error = await this.runGitCommand(["update-ref", "-d", ref], repo);
			if (error !== null) {
				return error;
			}
		}
		return null;
	}

	/**
	 * Reset the current branch to a backup reference, keeping uncommitted changes (`git reset --keep` refuses to reset if they would be lost).
	 * @param repo The path of the repository.
	 * @param ref The backup reference.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async restoreBackup(repo: string, ref: string): Promise<ErrorInfo> {
		if (!ref.startsWith(BACKUP_REF_PREFIX)) {
			return vscode.l10n.t('Invalid backup reference "') + ref + '".';
		}
		if (getConfig().backupBeforeDangerousActions)
			await this.backupBeforeDangerousAction(repo, "HEAD", "restore");
		return this.runGitCommand(["reset", "--keep", ref], repo);
	}

	/**
	 * Get the web URL of a commit, based on the remote tracked by the current branch (falling back to "origin", then the first remote).
	 * @param repo The path of the repository.
	 * @param commitHash The commit hash.
	 * @returns The URL, or an error message.
	 */
	public async getCommitWebUrl(
		repo: string,
		commitHash: string
	): Promise<{ url: string | null; error: ErrorInfo }> {
		const remotes = await this.spawnGit(["remote"], repo, stdout =>
			stdout.split(EOL_REGEX).filter(remote => remote !== "")
		).catch(() => <string[]>[]);
		if (remotes.length === 0) {
			return { url: null, error: vscode.l10n.t("The repository has no remotes.") };
		}
		const upstreamRemote = await this.spawnGit(
			["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
			repo,
			stdout => stdout.trim()
		).catch(() => "");
		const remote =
			remotes.find(remote => upstreamRemote.startsWith(remote + "/")) ||
			(remotes.includes("origin") ? "origin" : remotes[0]);
		const remoteUrl = await this.getRemoteUrl(repo, remote);
		const url = remoteUrl !== null ? getCommitWebUrl(remoteUrl, commitHash) : null;
		return url !== null
			? { url: url, error: null }
			: {
					url: null,
					error:
						vscode.l10n.t(
							'Unable to construct a web URL from the URL of the remote "'
						) +
						remote +
						'"' +
						(remoteUrl !== null ? ": " + remoteUrl : "") +
						".",
				};
	}

	/**
	 * Get the URL of a repositories remote.
	 * @param repo The path of the repository.
	 * @param remote The name of the remote.
	 * @returns The URL, or NULL if an error occurred.
	 */
	public getRemoteUrl(repo: string, remote: string): Promise<string | null> {
		return this.spawnGit(["config", "--get", "remote." + remote + ".url"], repo, stdout => {
			return stdout.split(EOL_REGEX)[0];
		}).then(
			url => url,
			() => null
		);
	}

	/**
	 * Check to see if a file has been renamed between a commit and the working tree, and return the new file path.
	 * @param repo The path of the repository.
	 * @param commitHash The commit hash where `oldFilePath` is known to have existed.
	 * @param oldFilePath The file path that may have been renamed.
	 * @returns The new renamed file path, or NULL if either: the file wasn't renamed or the Git command failed to execute.
	 */
	public getNewPathOfRenamedFile(repo: string, commitHash: string, oldFilePath: string) {
		return this.getDiffNameStatus(repo, commitHash, "", "R")
			.then(renamed => {
				const renamedRecordForFile = renamed.find(
					record => record.oldFilePath === oldFilePath
				);
				return renamedRecordForFile ? renamedRecordForFile.newFilePath : null;
			})
			.catch(() => null);
	}

	/**
	 * Get all of the branches, remote branches and tags of a repository (used by the Go to Branch/Tag command).
	 * @param repo The path of the repository.
	 * @returns The references data.
	 */
	public getRefList(repo: string) {
		return this.getRefs(repo, true, false, []);
	}

	/**
	 * Get the details of a tag.
	 * @param repo The path of the repository.
	 * @param tagName The name of the tag.
	 * @returns The tag details.
	 */
	public getTagDetails(repo: string, tagName: string): Promise<GitTagDetailsData> {
		if (
			this.gitExecutable !== null &&
			!doesVersionMeetRequirement(
				this.gitExecutable.version,
				GitVersionRequirement.TagDetails
			)
		) {
			return Promise.resolve({
				details: null,
				error: constructIncompatibleGitVersionMessage(
					this.gitExecutable,
					GitVersionRequirement.TagDetails,
					vscode.l10n.t("retrieving Tag Details")
				),
			});
		}

		const ref = "refs/tags/" + tagName;
		return this.spawnGit(
			[
				"for-each-ref",
				ref,
				"--format=" +
					[
						"%(objectname)",
						"%(taggername)",
						"%(taggeremail)",
						"%(taggerdate:unix)",
						"%(contents:signature)",
						"%(contents)",
					].join(GIT_LOG_SEPARATOR),
			],
			repo,
			stdout => {
				const data = stdout.split(GIT_LOG_SEPARATOR);
				if (data.length < 6)
					throw new Error(vscode.l10n.t("The selected tag no longer exists."));
				return {
					hash: data[0],
					taggerName: data[1],
					taggerEmail: data[2].substring(
						data[2].startsWith("<") ? 1 : 0,
						data[2].length - (data[2].endsWith(">") ? 1 : 0)
					),
					taggerDate: parseInt(data[3]),
					message: removeTrailingBlankLines(
						data.slice(5).join(GIT_LOG_SEPARATOR).replace(data[4], "").split(EOL_REGEX)
					).join("\n"),
					signed: data[4] !== "",
				};
			}
		)
			.then(async tag => ({
				details: {
					hash: tag.hash,
					taggerName: tag.taggerName,
					taggerEmail: tag.taggerEmail,
					taggerDate: tag.taggerDate,
					message: tag.message,
					signature: tag.signed ? await this.getTagSignature(repo, ref) : null,
				},
				error: null,
			}))
			.catch(errorMessage => ({ details: null, error: errorMessage }));
	}

	/**
	 * Get the submodules of a repository.
	 * @param repo The path of the repository.
	 * @returns An array of the paths of the submodules.
	 */
	public getSubmodules(repo: string) {
		return new Promise<string[]>(resolve => {
			fs.readFile(path.join(repo, ".gitmodules"), { encoding: "utf8" }, async (err, data) => {
				let submodules: string[] = [];
				if (!err) {
					let lines = data.split(EOL_REGEX),
						inSubmoduleSection = false,
						match;
					const section = /^\s*\[.*\]\s*$/,
						submodule = /^\s*\[submodule "([^"]+)"\]\s*$/,
						pathProp = /^\s*path\s+=\s+(.*)$/;

					for (let i = 0; i < lines.length; i++) {
						if (lines[i].match(section) !== null) {
							inSubmoduleSection = lines[i].match(submodule) !== null;
							continue;
						}

						if (inSubmoduleSection && (match = lines[i].match(pathProp)) !== null) {
							let root = await this.repoRoot(
								getPathFromUri(
									vscode.Uri.file(path.join(repo, getPathFromStr(match[1])))
								)
							);
							if (root !== null && !submodules.includes(root)) {
								submodules.push(root);
							}
						}
					}
				}
				resolve(submodules);
			});
		});
	}

	/* Repository Info Methods */

	/**
	 * Check if there are any staged changes in the repository.
	 * @param repo The path of the repository.
	 * @returns TRUE => Staged Changes, FALSE => No Staged Changes.
	 */
	private areStagedChanges(repo: string) {
		return this.spawnGit(
			["diff", "--cached", "--name-only", "-z", "--"],
			repo,
			stdout => stdout !== ""
		);
	}

	/**
	 * Get the root of the repository containing the specified path.
	 * @param pathOfPotentialRepo The path that is potentially a repository (or is contained within a repository).
	 * @returns STRING => The root of the repository, NULL => `pathOfPotentialRepo` is not in a repository.
	 */
	public repoRoot(pathOfPotentialRepo: string): Promise<string | null>;
	public repoRoot(
		pathOfPotentialRepo: string,
		distinguishFailure: true
	): Promise<string | null | undefined>;
	public repoRoot(
		pathOfPotentialRepo: string,
		distinguishFailure = false
	): Promise<string | null | undefined> {
		return this.spawnGit(
			["rev-parse", "--show-toplevel"],
			pathOfPotentialRepo,
			stdout =>
				getPathFromUri(
					vscode.Uri.file(path.normalize(convertCygwinPath(stdout.replace(/\r?\n$/, ""))))
				),
			distinguishFailure ? { LC_ALL: "C" } : undefined
		)
			.then(async pathReturnedByGit => {
				if (process.platform === "win32") {
					// On Windows Mapped Network Drives with Git >= 2.25.0, `git rev-parse --show-toplevel` returns the UNC Path for the Mapped Network Drive, instead of the Drive Letter.
					// Attempt to replace the UNC Path with the Drive Letter.
					let driveLetterPathMatch: RegExpMatchArray | null;
					if (
						(driveLetterPathMatch =
							pathOfPotentialRepo.match(DRIVE_LETTER_PATH_REGEX)) &&
						!pathReturnedByGit.match(DRIVE_LETTER_PATH_REGEX)
					) {
						const realPathForDriveLetter = pathWithTrailingSlash(
							await realpath(driveLetterPathMatch[0], true)
						);
						if (
							realPathForDriveLetter !== driveLetterPathMatch[0] &&
							pathReturnedByGit.startsWith(realPathForDriveLetter)
						) {
							pathReturnedByGit =
								driveLetterPathMatch[0] +
								pathReturnedByGit.substring(realPathForDriveLetter.length);
						}
					}
				}
				let path = pathOfPotentialRepo;
				let first = path.indexOf("/");
				while (true) {
					if (pathReturnedByGit === path || pathReturnedByGit === (await realpath(path)))
						return path;
					let next = path.lastIndexOf("/");
					if (first !== next && next > -1) {
						path = path.substring(0, next);
					} else {
						return pathReturnedByGit;
					}
				}
			})
			.catch(async (error: string) => {
				if (!distinguishFailure) return null;
				if (
					String(error).startsWith(
						"fatal: not a git repository (or any of the parent directories):"
					)
				)
					return null;
				try {
					if (!(await gitStateExists(pathOfPotentialRepo))) return null;
				} catch {}
				return undefined;
			});
	}

	/* Git Action Methods - Remotes */

	/**
	 * Add a new remote to a repository.
	 * @param repo The path of the repository.
	 * @param name The name of the remote.
	 * @param url The URL of the remote.
	 * @param pushUrl The Push URL of the remote.
	 * @param fetch Fetch the remote after it is added.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async addRemote(
		repo: string,
		name: string,
		url: string,
		pushUrl: string | null,
		fetch: boolean
	) {
		let status = await this.runGitCommand(["remote", "add", name, url], repo);
		if (status !== null) return status;

		if (pushUrl !== null) {
			status = await this.runGitCommand(["remote", "set-url", name, "--push", pushUrl], repo);
			if (status !== null) return status;
		}

		return fetch ? this.fetch(repo, name, null, null) : null;
	}

	/**
	 * Delete an existing remote from a repository.
	 * @param repo The path of the repository.
	 * @param name The name of the remote.
	 * @returns The ErrorInfo from the executed command.
	 */
	public deleteRemote(repo: string, name: string) {
		return this.runGitCommand(["remote", "remove", name], repo);
	}

	/**
	 * Edit an existing remote of a repository.
	 * @param repo The path of the repository.
	 * @param nameOld The old name of the remote.
	 * @param nameNew The new name of the remote.
	 * @param urlOld The old URL of the remote.
	 * @param urlNew The new URL of the remote.
	 * @param pushUrlOld The old Push URL of the remote.
	 * @param pushUrlNew The new Push URL of the remote.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async editRemote(
		repo: string,
		nameOld: string,
		nameNew: string,
		urlOld: string | null,
		urlNew: string | null,
		pushUrlOld: string | null,
		pushUrlNew: string | null
	) {
		if (nameOld !== nameNew) {
			let status = await this.runGitCommand(["remote", "rename", nameOld, nameNew], repo);
			if (status !== null) return status;
		}

		if (urlOld !== urlNew) {
			let args = ["remote", "set-url", nameNew];
			if (urlNew === null) args.push("--delete", urlOld!);
			else if (urlOld === null) args.push("--add", urlNew);
			else args.push(urlNew, urlOld);

			let status = await this.runGitCommand(args, repo);
			if (status !== null) return status;
		}

		if (pushUrlOld !== pushUrlNew) {
			let args = ["remote", "set-url", "--push", nameNew];
			if (pushUrlNew === null) args.push("--delete", pushUrlOld!);
			else if (pushUrlOld === null) args.push("--add", pushUrlNew);
			else args.push(pushUrlNew, pushUrlOld);

			let status = await this.runGitCommand(args, repo);
			if (status !== null) return status;
		}

		return null;
	}

	/**
	 * Prune an existing remote of a repository.
	 * @param repo The path of the repository.
	 * @param name The name of the remote.
	 * @returns The ErrorInfo from the executed command.
	 */
	public pruneRemote(repo: string, name: string) {
		return this.runGitCommand(["remote", "prune", name], repo);
	}

	/* Git Action Methods - Tags */

	/**
	 * Add a new tag to a commit.
	 * @param repo The path of the repository.
	 * @param tagName The name of the tag.
	 * @param commitHash The hash of the commit the tag should be added to.
	 * @param type Is the tag annotated or lightweight.
	 * @param message The message of the tag (if it is an annotated tag).
	 * @param force Force add the tag, replacing an existing tag with the same name (if it exists).
	 * @returns The ErrorInfo from the executed command.
	 */
	public addTag(
		repo: string,
		tagName: string,
		commitHash: string,
		type: TagType,
		message: string,
		force: boolean
	) {
		const args = ["tag"];
		if (force) {
			args.push("-f");
		}
		if (type === TagType.Lightweight) {
			args.push(tagName);
		} else {
			// Annotated tags are signed according to `tag.gpgSign`, unless it's overridden in `easy-graph.builtin`
			const sign = getConfig(repo).builtin["tag.gpgSign"];
			args.push(
				sign === true ? "-s" : "-a",
				...(sign === false ? ["--no-sign"] : []),
				tagName,
				"-m",
				message
			);
		}
		args.push(commitHash);
		return this.runGitCommand(args, repo);
	}

	/**
	 * Delete an existing tag from a repository.
	 * @param repo The path of the repository.
	 * @param tagName The name of the tag.
	 * @param deleteOnRemote The name of the remote to delete the tag on, or NULL.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async deleteTag(repo: string, tagName: string, deleteOnRemote: string | null) {
		if (deleteOnRemote !== null) {
			// Fully qualified, so that a branch with the same name isn't deleted instead
			let status = await this.runGitCommand(
				["push", deleteOnRemote, "--delete", "refs/tags/" + tagName],
				repo
			);
			if (status !== null) return status;
		}
		return this.runGitCommand(["tag", "-d", tagName], repo);
	}

	/* Git Action Methods - Remote Sync */

	/**
	 * Fetch from the repositories remote(s).
	 * @param repo The path of the repository.
	 * @param remote The remote to fetch, or NULL (fetch all remotes).
	 * @param prune Is pruning enabled, or NULL to follow `fetch.prune` (overridden in `easy-graph.builtin`, or the Git config).
	 * @param pruneTags Should tags be pruned, or NULL to follow `fetch.pruneTags`.
	 * @param noTags Don't fetch tags (`--no-tags`), else `fetch.tags` in `easy-graph.builtin` chooses, or the remote's `tagOpt`.
	 * @returns The ErrorInfo from the executed command.
	 */
	public fetch(
		repo: string,
		remote: string | null,
		prune: boolean | null,
		pruneTags: boolean | null,
		noTags: boolean = false
	) {
		const builtin = getConfig(repo).builtin;
		const args = ["fetch", remote === null ? "--all" : remote];
		prune = prune ?? builtin["fetch.prune"];
		pruneTags = pruneTags ?? builtin["fetch.pruneTags"];
		const tags = noTags ? false : builtin["fetch.tags"];

		if (tags !== null) {
			args.push(tags ? "--tags" : "--no-tags");
		}
		if (prune !== null) {
			args.push(prune ? "--prune" : "--no-prune");
		}
		if (pruneTags === true) {
			if (prune === false) {
				return Promise.resolve(
					vscode.l10n.t(
						"In order to Prune Tags, pruning must also be enabled when fetching from "
					) +
						(remote !== null ? vscode.l10n.t("a remote") : "remote(s)") +
						"."
				);
			} else if (
				this.gitExecutable !== null &&
				!doesVersionMeetRequirement(
					this.gitExecutable.version,
					GitVersionRequirement.FetchAndPruneTags
				)
			) {
				return Promise.resolve(
					constructIncompatibleGitVersionMessage(
						this.gitExecutable,
						GitVersionRequirement.FetchAndPruneTags,
						vscode.l10n.t("pruning tags when fetching")
					)
				);
			}
			args.push("--prune-tags");
		} else if (pruneTags === false) {
			args.push("--no-prune-tags");
		}

		return this.runGitCommand(args, repo);
	}

	/**
	 * Push a branch to a remote.
	 * @param repo The path of the repository.
	 * @param branchName The name of the branch to push.
	 * @param remote The remote to push the branch to.
	 * @param setUpstream Set the branches upstream.
	 * @param mode The mode of the push.
	 * @param skipHooks Skip the `pre-push` hook (`--no-verify`).
	 * @returns The ErrorInfo from the executed command.
	 */
	public pushBranch(
		repo: string,
		branchName: string,
		remote: string,
		setUpstream: boolean,
		mode: GitPushBranchMode,
		skipHooks: boolean
	) {
		const args = ["push"];
		if (skipHooks) args.push("--no-verify");
		args.push(remote, branchName);
		if (setUpstream) args.push("--set-upstream");
		if (mode !== GitPushBranchMode.Normal) args.push("--" + mode);

		// Back up the state of the branch on the remote (as last fetched) that a force push will overwrite
		return mode !== GitPushBranchMode.Normal
			? this.withBackup(repo, "refs/remotes/" + remote + "/" + branchName, "force-push", () =>
					this.runGitCommand(args, repo)
				)
			: this.runGitCommand(args, repo);
	}

	/**
	 * Push a branch to multiple remotes.
	 * @param repo The path of the repository.
	 * @param branchName The name of the branch to push.
	 * @param remotes The remotes to push the branch to.
	 * @param setUpstream Set the branches upstream.
	 * @param mode The mode of the push.
	 * @param skipHooks Skip the `pre-push` hook (`--no-verify`).
	 * @returns The ErrorInfo's from the executed commands.
	 */
	public async pushBranchToMultipleRemotes(
		repo: string,
		branchName: string,
		remotes: string[],
		setUpstream: boolean,
		mode: GitPushBranchMode,
		skipHooks: boolean
	): Promise<ErrorInfo[]> {
		if (remotes.length === 0) {
			return [
				vscode.l10n.t("No remote(s) were specified to push the branch ") +
					branchName +
					vscode.l10n.t(" to."),
			];
		}

		const results: ErrorInfo[] = [];
		for (let i = 0; i < remotes.length; i++) {
			const result = await this.pushBranch(
				repo,
				branchName,
				remotes[i],
				setUpstream,
				mode,
				skipHooks
			);
			results.push(result);
			if (result !== null) break;
		}
		return results;
	}

	/**
	 * Push a commit (and its ancestors) to a branch on a remote, i.e. `git push <remote> <commit>:refs/heads/<branch>`.
	 * @param repo The path of the repository.
	 * @param commitHash The hash of the commit to push.
	 * @param remote The remote to push to.
	 * @param branchName The name of the branch on the remote.
	 * @param noVerify Is `--no-verify` enabled.
	 * @param force Is `--force-with-lease` enabled.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async pushToCommit(
		repo: string,
		commitHash: string,
		remote: string,
		branchName: string,
		noVerify: boolean,
		force: boolean
	): Promise<ErrorInfo> {
		if (!COMMIT_HASH_REGEXP.test(commitHash)) {
			return vscode.l10n.t("Invalid commit hash.");
		}
		if (remote.startsWith("-") || branchName === "" || branchName.startsWith("-")) {
			return vscode.l10n.t("Invalid remote or branch name.");
		}
		if (force) {
			if (getConfig().backupBeforeDangerousActions)
				await this.backupBeforeDangerousAction(
					repo,
					"refs/remotes/" + remote + "/" + branchName,
					"force-push"
				);
		}
		const args = ["push"];
		if (force) args.push("--force-with-lease");
		if (noVerify) args.push("--no-verify");
		args.push(remote, commitHash + ":refs/heads/" + branchName);
		return this.runGitCommand(args, repo);
	}

	/**
	 * Push a tag to remote(s).
	 * @param repo The path of the repository.
	 * @param tagName The name of the tag to push.
	 * @param remotes The remote(s) to push the tag to.
	 * @param commitHash The commit hash the tag is on.
	 * @param skipRemoteCheck Skip checking that the tag is on each of the `remotes`.
	 * @returns The ErrorInfo's from the executed commands.
	 */
	public async pushTag(
		repo: string,
		tagName: string,
		remotes: string[],
		commitHash: string,
		skipRemoteCheck: boolean,
		force: boolean = false
	): Promise<ErrorInfo[]> {
		if (remotes.length === 0) {
			return [
				vscode.l10n.t("No remote(s) were specified to push the tag ") +
					tagName +
					vscode.l10n.t(" to."),
			];
		}

		if (!skipRemoteCheck) {
			const remotesContainingCommit = await this.getRemotesContainingCommit(
				repo,
				commitHash,
				remotes
			).catch(() => remotes);
			const remotesNotContainingCommit = remotes.filter(
				remote => !remotesContainingCommit.includes(remote)
			);
			if (remotesNotContainingCommit.length > 0) {
				return [
					ErrorInfoExtensionPrefix.PushTagCommitNotOnRemote +
						JSON.stringify(remotesNotContainingCommit),
				];
			}
		}

		const results: ErrorInfo[] = [];
		for (let i = 0; i < remotes.length; i++) {
			// Fully qualified, so that a branch with the same name isn't pushed instead
			const result = await this.runGitCommand(
				["push", ...(force ? ["--force"] : []), remotes[i], "refs/tags/" + tagName],
				repo
			);
			results.push(result);
			if (result !== null) break;
		}
		return results;
	}

	/* Git Action Methods - Branches */

	/**
	 * Checkout a branch in a repository.
	 * @param repo The path of the repository.
	 * @param branchName The name of the branch to checkout.
	 * @param remoteBranch The name of the remote branch to check out (if not NULL).
	 * @returns The ErrorInfo from the executed command.
	 */
	public checkoutBranch(repo: string, branchName: string, remoteBranch: string | null) {
		let args = ["checkout"];
		if (remoteBranch === null) args.push(branchName);
		else args.push("-b", branchName, remoteBranch);

		return this.runGitCommand(args, repo);
	}

	/**
	 * Create a branch at a commit.
	 * @param repo The path of the repository.
	 * @param branchName The name of the branch.
	 * @param commitHash The hash of the commit the branch should be created at.
	 * @param checkout Check out the branch after it is created.
	 * @param force Force create the branch, replacing an existing branch with the same name (if it exists).
	 * @returns The ErrorInfo's from the executed command(s).
	 */
	public async createBranch(
		repo: string,
		branchName: string,
		commitHash: string,
		checkout: boolean,
		force: boolean
	) {
		if (force) {
			if (getConfig().backupBeforeDangerousActions)
				await this.backupBeforeDangerousAction(
					repo,
					"refs/heads/" + branchName,
					"replace-branch"
				);
		}
		const args = [];
		if (checkout && !force) {
			args.push("checkout", "-b");
		} else {
			args.push("branch");
			if (force) {
				args.push("-f");
			}
		}
		args.push(branchName, commitHash);

		const statuses = [await this.runGitCommand(args, repo)];
		if (statuses[0] === null && checkout && force) {
			statuses.push(await this.checkoutBranch(repo, branchName, null));
		}
		return statuses;
	}

	/**
	 * Delete a branch in a repository.
	 * @param repo The path of the repository.
	 * @param branchName The name of the branch.
	 * @param force Should force the branch to be deleted (even if not merged).
	 * @returns The ErrorInfo from the executed command.
	 */
	public deleteBranch(repo: string, branchName: string, force: boolean) {
		return this.withBackup(repo, "refs/heads/" + branchName, "delete", () =>
			this.runGitCommand(["branch", force ? "-D" : "-d", branchName], repo)
		);
	}

	/**
	 * Delete a remote branch in a repository.
	 * @param repo The path of the repository.
	 * @param branchName The name of the branch.
	 * @param remote The name of the remote to delete the branch on.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async deleteRemoteBranch(repo: string, branchName: string, remote: string) {
		let remoteStatus = await this.runGitCommand(
			["push", remote, "--delete", "refs/heads/" + branchName],
			repo
		);
		if (
			remoteStatus !== null &&
			new RegExp("remote ref does not exist", "i").test(remoteStatus)
		) {
			let trackingBranchStatus = await this.runGitCommand(
				["branch", "-d", "-r", remote + "/" + branchName],
				repo
			);
			return trackingBranchStatus === null
				? null
				: "Branch does not exist on the remote, deleting the remote tracking branch " +
						remote +
						"/" +
						branchName +
						".\n" +
						trackingBranchStatus;
		}
		return remoteStatus;
	}

	/**
	 * Fetch a remote branch into a local branch. Without `force` the local branch is only fast-forwarded, with `force` it is moved to
	 * the remote branch (dropping the local commits that aren't on it). This also works for the checked out branch, which `git fetch`
	 * refuses to update (see `updateCheckedOutBranch`).
	 * @param repo The path of the repository.
	 * @param remote The name of the remote containing the remote branch (`.` for the local repository).
	 * @param remoteBranch The name of the remote branch (or its full ref, e.g. `refs/heads/main`).
	 * @param localBranch The name of the local branch.
	 * @param force Force fetch the remote branch.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async fetchIntoLocalBranch(
		repo: string,
		remote: string,
		remoteBranch: string,
		localBranch: string,
		force: boolean
	) {
		// Fails when HEAD is detached, then no branch is checked out
		const headBranch = await this.spawnGit(
			["symbolic-ref", "--short", "-q", "HEAD"],
			repo,
			stdout => stdout.trim()
		).catch(() => null);
		const update =
			headBranch === localBranch
				? () => this.updateCheckedOutBranch(repo, remote, remoteBranch, force)
				: () =>
						this.runGitCommand(
							force
								? ["fetch", "-f", remote, remoteBranch + ":" + localBranch]
								: ["fetch", remote, remoteBranch + ":" + localBranch],
							repo
						);
		return force
			? this.withBackup(repo, "refs/heads/" + localBranch, "force-fetch", update)
			: update();
	}

	/**
	 * Update the checked out branch from a remote branch, with the same result as `fetchIntoLocalBranch` has on any other branch.
	 * Without `force`, `git pull --ff-only` (which also ignores `pull.rebase`) never creates a merge commit or rebases the local commits.
	 * With `force`, the branch is reset to the fetched commit with `--keep`, which unlike `--hard` refuses to discard uncommitted changes.
	 * `FETCH_HEAD` is used rather than the remote-tracking branch, as `git fetch` only updates the latter when it is covered by the
	 * remote's fetch refspec (it never is for the `.` remote).
	 * @param repo The path of the repository.
	 * @param remote The name of the remote containing the remote branch.
	 * @param remoteBranch The name of the remote branch.
	 * @param force Reset the branch to the remote branch, instead of fast-forwarding it.
	 * @returns The ErrorInfo from the executed command.
	 */
	private async updateCheckedOutBranch(
		repo: string,
		remote: string,
		remoteBranch: string,
		force: boolean
	): Promise<ErrorInfo> {
		if (!force) {
			return this.runGitCommand(
				["pull", "--no-rebase", "--ff-only", remote, remoteBranch],
				repo
			);
		}
		const fetchError = await this.runGitCommand(["fetch", remote, remoteBranch], repo);
		return fetchError !== null
			? fetchError
			: this.runGitCommand(["reset", "--keep", "FETCH_HEAD"], repo);
	}

	/**
	 * Pull a remote branch into the current branch.
	 * @param repo The path of the repository.
	 * @param branchName The name of the remote branch.
	 * @param remote The name of the remote containing the remote branch.
	 * @param createNewCommit Is `--no-ff` enabled if a merge is required.
	 * @param squash Is `--squash` enabled if a merge is required.
	 * @param skipHooks Skip the `pre-merge-commit` and `commit-msg` hooks of the merge commit, or the `pre-commit` and `commit-msg` hooks
	 * of the squash commit (`--no-verify`).
	 * @returns The ErrorInfo from the executed command.
	 */
	public async pullBranch(
		repo: string,
		branchName: string,
		remote: string,
		createNewCommit: boolean,
		squash: boolean,
		skipHooks: boolean
	) {
		const args = ["pull", remote, branchName],
			config = getConfig();
		if (squash) {
			args.push("--squash");
		} else if (createNewCommit) {
			args.push("--no-ff");
		}
		args.push(...getSignArgs(repo));
		// `git pull --squash` doesn't commit, the hooks run when the squashed changes are committed below
		if (skipHooks && !squash) {
			args.push("--no-verify");
		}
		if (squash) {
			const error = await this.checkSquashIndex(repo);
			if (error !== null) return error;
		}
		return this.runGitCommand(args, repo).then(pullStatus => {
			return pullStatus === null && squash
				? this.commitSquashIfStagedChangesExist(
						repo,
						"FETCH_HEAD",
						MergeActionOn.Branch,
						config.squashPullMessageFormat,
						getCommitOptions(repo, skipHooks),
						remote + "/" + branchName
					)
				: pullStatus;
		});
	}

	/**
	 * Rename a branch in a repository.
	 * @param repo The path of the repository.
	 * @param oldName The old name of the branch.
	 * @param newName The new name of the branch.
	 * @returns The ErrorInfo from the executed command.
	 */
	public renameBranch(repo: string, oldName: string, newName: string) {
		return this.runGitCommand(["branch", "-m", oldName, newName], repo);
	}

	/* Git Action Methods - Branches & Commits */

	/**
	 * Merge a branch or commit into the current branch.
	 * @param repo The path of the repository.
	 * @param obj The object to be merged into the current branch.
	 * @param actionOn Is the merge on a branch, remote-tracking branch or commit.
	 * @param createNewCommit Is `--no-ff` enabled.
	 * @param allowUnrelatedHistories Is `--allow-unrelated-histories` enabled.
	 * @param squash Is `--squash` enabled.
	 * @param noCommit Is `--no-commit` enabled.
	 * @param skipHooks Skip the `pre-merge-commit` and `commit-msg` hooks of the merge commit, or the `pre-commit` and `commit-msg` hooks
	 * of the squash commit (`--no-verify`).
	 * @returns The ErrorInfo from the executed command.
	 */
	public async merge(
		repo: string,
		obj: string,
		actionOn: MergeActionOn,
		createNewCommit: boolean,
		allowUnrelatedHistories: boolean,
		squash: boolean,
		noCommit: boolean,
		skipHooks: boolean
	) {
		const target =
			actionOn === MergeActionOn.Branch && !obj.startsWith("refs/heads/")
				? "refs/heads/" + obj
				: actionOn === MergeActionOn.RemoteTrackingBranch &&
					  !obj.startsWith("refs/remotes/")
					? "refs/remotes/" + obj
					: obj;
		const args = ["merge", target],
			config = getConfig();
		if (squash) {
			args.push("--squash");
		} else if (createNewCommit) {
			args.push("--no-ff");
		}
		if (noCommit) {
			args.push("--no-commit");
		} else if (skipHooks && !squash) {
			// A squash merge doesn't commit, the hooks run when the squashed changes are committed below
			args.push("--no-verify");
		}
		args.push(...getSignArgs(repo));
		if (allowUnrelatedHistories) {
			args.push("--allow-unrelated-histories");
		}
		if (squash && !noCommit) {
			const error = await this.checkSquashIndex(repo);
			if (error !== null) return error;
		}
		return this.runGitCommand(args, repo).then(mergeStatus => {
			return mergeStatus === null && squash && !noCommit
				? this.commitSquashIfStagedChangesExist(
						repo,
						target,
						actionOn,
						config.squashMergeMessageFormat,
						getCommitOptions(repo, skipHooks),
						target.replace(/^refs\/(?:heads|remotes)\//, "")
					)
				: mergeStatus;
		});
	}

	/**
	 * Rebase the current branch on a branch or commit.
	 * @param repo The path of the repository.
	 * @param obj The object the current branch will be rebased onto.
	 * @param actionOn Is the rebase on a branch or commit.
	 * @param ignoreDate Is `--ignore-date` enabled.
	 * @param interactive Should the rebase be performed interactively.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async rebase(
		repo: string,
		obj: string,
		actionOn: RebaseActionOn,
		ignoreDate: boolean,
		interactive: boolean,
		signoff: boolean = false,
		updateRefs: boolean = false,
		ignoreWhitespace: boolean = false,
		autosquash: boolean = false,
		nativeRebaseTarget?: RebaseTodoTarget
	): Promise<ErrorInfo> {
		const targetRef = rebaseTargetRef(obj, actionOn);
		if (
			nativeRebaseTarget !== undefined &&
			(!interactive ||
				!FULL_COMMIT_HASH_REGEXP.test(nativeRebaseTarget.head) ||
				!FULL_COMMIT_HASH_REGEXP.test(nativeRebaseTarget.onto))
		) {
			return vscode.l10n.t(
				"The merge-topology preview is invalid. Open it again before rebasing."
			);
		}
		const backup = getConfig().backupBeforeDangerousActions;
		if (backup && nativeRebaseTarget === undefined)
			await this.backupBeforeDangerousAction(repo, "HEAD", "rebase");
		if (interactive) {
			// The command is typed into a terminal, so only a commit hash is included in it. Branch names can contain
			// characters that the terminal's shell would interpret (e.g. "$(...)", ";"), allowing command injection.
			const target =
				actionOn === RebaseActionOn.Branch
					? await this.resolveCommit(repo, targetRef)
					: FULL_COMMIT_HASH_REGEXP.test(obj)
						? obj
						: null;
			if (target === null) {
				return vscode.l10n.t('Unable to resolve "') + obj + vscode.l10n.t('" to a commit.');
			}
			if (nativeRebaseTarget !== undefined) {
				const inProgressError = await this.getOperationInProgressError(repo).catch(String);
				if (inProgressError !== null) return inProgressError;
				if (
					target !== nativeRebaseTarget.onto ||
					(await this.resolveCommit(repo, "HEAD")) !== nativeRebaseTarget.head
				) {
					return vscode.l10n.t(
						"HEAD or the rebase target changed. Open the preview again before rebasing."
					);
				}
				if (backup)
					await this.backupBeforeDangerousAction(repo, nativeRebaseTarget.head, "rebase");
			}
			return this.openGitTerminal(
				repo,
				"rebase --interactive " +
					(nativeRebaseTarget !== undefined ? "--rebase-merges " : "") +
					(signoff ? "--signoff " : "") +
					(updateRefs ? "--update-refs " : "") +
					(autosquash ? "--autosquash " : "") +
					getSignArgs(repo)
						.map(arg => arg + " ")
						.join("") +
					target,
				'Rebase on "' + (actionOn === RebaseActionOn.Branch ? obj : abbrevCommit(obj)) + '"'
			);
		} else {
			const args = ["rebase", targetRef];
			if (ignoreDate) {
				args.push("--ignore-date");
			}
			if (updateRefs) {
				args.push("--update-refs");
			}
			if (ignoreWhitespace) {
				args.push("--ignore-whitespace");
			}
			if (signoff) {
				args.push("--signoff");
			}
			args.push(...getSignArgs(repo));
			if (autosquash) {
				// Autosquash requires an interactive rebase, accept the generated todo list and the combined messages of squash! commits as is
				args.splice(1, 0, "--interactive", "--autosquash");
				return this.runGitCommandWithEnv(args, repo, {
					GIT_SEQUENCE_EDITOR: "true",
					GIT_EDITOR: "true",
				});
			}
			return this.runGitCommand(args, repo);
		}
	}

	/**
	 * Rebase the commits after `upstream` (up to HEAD) onto `newBase`, i.e. `git rebase --onto <newBase> <upstream>`.
	 * @param repo The path of the repository.
	 * @param newBase The branch or commit to rebase the commits onto.
	 * @param upstream The commit after which the commits are rebased (it isn't rebased itself).
	 * @returns The ErrorInfo from the executed command.
	 */
	public async rebaseOnto(repo: string, newBase: string, upstream: string): Promise<ErrorInfo> {
		const newBaseHash = await this.resolveCommit(repo, newBase),
			upstreamHash = await this.resolveCommit(repo, upstream);
		if (newBaseHash === null || upstreamHash === null) {
			return (
				vscode.l10n.t('Unable to resolve "') +
				(newBaseHash === null ? newBase : upstream) +
				vscode.l10n.t('" to a commit.')
			);
		}
		if (getConfig().backupBeforeDangerousActions)
			await this.backupBeforeDangerousAction(repo, "HEAD", "rebase-onto");
		const args = ["rebase"];
		args.push(...getSignArgs(repo));
		args.push("--onto", newBaseHash, upstreamHash);
		return this.runGitCommand(args, repo);
	}

	/**
	 * Create a fixup (or squash) commit of the staged changes for a commit, to be combined with it by an autosquash rebase.
	 * @param repo The path of the repository.
	 * @param commitHash The hash of the commit to fix up.
	 * @param squash Create a squash commit (the commit message is also combined) instead of a fixup commit.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async createFixupCommit(
		repo: string,
		commitHash: string,
		squash: boolean
	): Promise<ErrorInfo> {
		const hasStagedChanges = await this.spawnGit(
			["diff", "--cached", "--quiet"],
			repo,
			() => false
		).catch(() => true);
		if (!hasStagedChanges) {
			return vscode.l10n.t(
				"There are no staged changes. Stage the changes that should be combined with the commit first."
			);
		}
		const args = ["commit", (squash ? "--squash=" : "--fixup=") + commitHash];
		if (squash) {
			args.push("--no-edit");
		}
		args.push(...getSignArgs(repo));
		return this.runGitCommand(args, repo);
	}

	/**
	 * Get the list of commits that would be included in an interactive rebase.
	 * @param repo The path of the repository.
	 * @param obj The object the current branch will be rebased onto.
	 * @param actionOn Is the rebase on a branch or commit.
	 * @returns The list of commits and any error info.
	 */
	public async getRebaseTodoList(
		repo: string,
		obj: string,
		actionOn: RebaseActionOn
	): Promise<{
		items: RebaseTodoItem[] | null;
		preview?: RebaseTodoPreview;
		nativeRebaseTarget?: RebaseTodoTarget;
		error: ErrorInfo;
	}> {
		try {
			const inProgressError = await this.getOperationInProgressError(repo);
			if (inProgressError !== null) return { items: null, error: inProgressError };
			const hasLocalChanges = await this.spawnGit(
				["status", "--porcelain", "--untracked-files=no"],
				repo,
				stdout => stdout.trim() !== ""
			);
			if (hasLocalChanges) {
				return {
					items: null,
					error: vscode.l10n.t(
						"The repository has uncommitted changes. Please commit or stash them before rebasing."
					),
				};
			}
			const [head, onto] = await Promise.all([
				this.resolveCommit(repo, "HEAD"),
				this.resolveCommit(repo, rebaseTargetRef(obj, actionOn)),
			]);
			if (head === null || onto === null)
				return {
					items: null,
					error: vscode.l10n.t("Unable to resolve HEAD or the rebase target."),
				};
			if (await this.hasRebaseMergeCommits(repo, { head, onto })) {
				return { items: null, nativeRebaseTarget: { head, onto }, error: null };
			}
			const items = await this.spawnGit(
				[
					"-c",
					"log.showSignature=false",
					"log",
					"--format=%H%x00%s",
					"--reverse",
					"--no-merges",
					"--cherry-pick",
					"--right-only",
					onto + "..." + head,
					"--",
				],
				repo,
				stdout =>
					stdout
						.split(RECORD_EOL_REGEX)
						.filter(line => line !== "")
						.map(line => {
							const [hash, subject] = line.split("\0");
							return { hash: hash, subject: subject };
						})
			);
			return {
				items: items,
				preview: { head: head, onto: onto, commits: items.map(item => item.hash) },
				error: null,
			};
		} catch (error) {
			return { items: null, error: String(error) };
		}
	}

	private hasRebaseMergeCommits(
		repo: string,
		{ head, onto }: RebaseTodoTarget
	): Promise<boolean> {
		return this.spawnGit(
			["rev-list", "--max-count=1", "--min-parents=2", onto + ".." + head, "--"],
			repo,
			stdout => stdout.trim() !== ""
		);
	}

	/**
	 * Perform an interactive rebase with a user-edited todo list.
	 */
	public async rebaseInteractiveWithTodo(
		repo: string,
		obj: string,
		actionOn: RebaseActionOn,
		entries: ReadonlyArray<RebaseTodoEntry>,
		signoff: boolean,
		updateRefs: boolean = false,
		preview?: RebaseTodoPreview
	): Promise<ErrorInfo> {
		if (this.gitExecutable === null) return UNABLE_TO_FIND_GIT_MSG;

		const allowedActions = new Set(["pick", "reword", "edit", "squash", "fixup", "drop"]);
		if (
			preview === undefined ||
			!FULL_COMMIT_HASH_REGEXP.test(preview.head) ||
			!FULL_COMMIT_HASH_REGEXP.test(preview.onto) ||
			entries.length === 0 ||
			entries.length !== preview.commits.length ||
			preview.commits.some(hash => !FULL_COMMIT_HASH_REGEXP.test(hash)) ||
			entries.some(
				entry =>
					!allowedActions.has(entry.action) || !FULL_COMMIT_HASH_REGEXP.test(entry.hash)
			)
		) {
			return vscode.l10n.t(
				"The rebase preview is missing or invalid. Open it again before rebasing."
			);
		}
		const selected = new Set(entries.map(entry => entry.hash));
		if (
			selected.size !== entries.length ||
			new Set(preview.commits).size !== preview.commits.length ||
			preview.commits.some(hash => !selected.has(hash))
		) {
			return vscode.l10n.t("The edited list does not match the rebase preview.");
		}
		const [head, onto] = await Promise.all([
			this.resolveCommit(repo, "HEAD"),
			this.resolveCommit(repo, rebaseTargetRef(obj, actionOn)),
		]);
		if (head !== preview.head || onto !== preview.onto) {
			return vscode.l10n.t(
				"HEAD or the rebase target changed. Open the preview again before rebasing."
			);
		}
		const inProgressError = await this.getOperationInProgressError(repo).catch(String);
		if (inProgressError !== null) return inProgressError;

		try {
			if (await this.hasRebaseMergeCommits(repo, preview)) {
				return vscode.l10n.t(
					"This range contains merge commits. Open a new rebase preview to continue in Git’s terminal editor."
				);
			}
		} catch (error) {
			return String(error);
		}

		const sequenceEditor = checkedRebaseTodoEditor(this.gitExecutable.path, preview, entries);
		if (sequenceEditor.length > 30000) {
			return vscode.l10n.t(
				"The rebase todo is too large for the graph editor. Use Git’s interactive rebase in the terminal."
			);
		}
		if (getConfig().backupBeforeDangerousActions)
			await this.backupBeforeDangerousAction(repo, head, "rebase");
		// 已校验为线性范围, Git 的 rebase.rebaseMerges 配置会额外生成图谱编辑器无法处理的 label/reset。
		const args = [
			"-c",
			"rebase.rebaseMerges=false",
			"-c",
			"rebase.abbreviateCommands=false",
			"-c",
			"core.abbrev=" + head.length,
			"rebase",
			"-i",
			"--no-autosquash",
		];
		if (signoff) args.push("--signoff");
		if (updateRefs) args.push("--update-refs");
		args.push(...getSignArgs(repo), onto);

		if (entries.some(entry => entry.action === "reword" || entry.action === "squash")) {
			return this.openGitTerminal(
				repo,
				args.join(" "),
				'Rebase on "' + (obj === onto ? abbrevCommit(obj) : obj) + '"',
				{ GIT_SEQUENCE_EDITOR: sequenceEditor }
			);
		}
		return this.runGitCommandWithEnv(args, repo, { GIT_SEQUENCE_EDITOR: sequenceEditor });
	}

	/**
	 * Get the operation (rebase, merge, cherry-pick or revert) that is in progress in a repository.
	 * @param repo The path of the repository.
	 * @returns The operation, or NULL if no operation is in progress.
	 */
	public async getOperationInProgress(repo: string): Promise<GitOperation | null> {
		// Resolve the paths via Git, as `.git` is a file in worktrees and submodules
		const names = [
			"rebase-merge",
			"rebase-apply",
			"MERGE_HEAD",
			"CHERRY_PICK_HEAD",
			"REVERT_HEAD",
		];
		const paths = await this.spawnGit(
			["rev-parse", ...names.flatMap(name => ["--git-path", name])],
			repo,
			stdout => stdout.split(EOL_REGEX).filter(line => line !== "")
		);
		const exists = paths.map(gitPath => fs.existsSync(path.resolve(repo, gitPath)));
		if (exists[1] && !exists[0] && fs.existsSync(path.resolve(repo, paths[1], "applying"))) {
			// rebase-apply is also used by `git am`, which isn't supported
			return null;
		}
		return exists[0] || exists[1]
			? "rebase"
			: exists[2]
				? "merge"
				: exists[3]
					? "cherry-pick"
					: exists[4]
						? "revert"
						: null;
	}

	/**
	 * Continue, skip or abort the operation (rebase, merge, cherry-pick or revert) that is in progress in a repository.
	 * @param repo The path of the repository.
	 * @param operation The operation in progress.
	 * @param action The action to perform.
	 * @returns The ErrorInfo from the executed command.
	 */
	public operationAction(
		repo: string,
		operation: GitOperation,
		action: GitOperationAction
	): Promise<ErrorInfo> {
		if (action === "skip" && operation === "merge") {
			return Promise.resolve(vscode.l10n.t("A merge can't be skipped."));
		}
		// Continuing can create commits, keep the prepared commit messages instead of waiting for an editor (that can't be shown)
		return this.runGitCommandWithEnv([operation, "--" + action], repo, { GIT_EDITOR: "true" });
	}

	/**
	 * Get an error message if a rebase, merge, cherry-pick or revert is in progress in a repository.
	 * @param repo The path of the repository.
	 * @returns The error message, or NULL if no operation is in progress.
	 */
	private async getOperationInProgressError(repo: string): Promise<ErrorInfo> {
		const operation = await this.getOperationInProgress(repo);
		return operation !== null
			? vscode.l10n.t("A {0}", operation) +
					vscode.l10n.t(" is in progress. Please complete or abort it first (git ") +
					operation +
					" --continue / --abort)."
			: null;
	}

	/**
	 * Resolve a revision to the full hash of a commit.
	 * @param repo The path of the repository.
	 * @param rev The revision (e.g. branch name or commit hash).
	 * @returns The commit hash, or NULL if it couldn't be resolved.
	 */
	public resolveCommit(repo: string, rev: string): Promise<string | null> {
		if (rev.startsWith("-")) return Promise.resolve(null);
		// `git log` rather than `rev-parse <rev>^{commit}`, as '^' is an escape character when Git is run via a Windows batch file (e.g. git.bat)
		return this.spawnGit(
			["-c", "log.showSignature=false", "log", "-1", "--format=%H", rev, "--"],
			repo,
			stdout => stdout.trim()
		).then(
			hash => (/^[0-9a-f]{40,64}$/.test(hash) ? hash : null),
			() => null
		);
	}

	/* Git Action Methods - Branches & Tags */

	/**
	 * Create an archive of a repository at a specific reference, and save to disk.
	 * @param repo The path of the repository.
	 * @param ref The reference of the revision to archive.
	 * @param outputFilePath The file path that the archive should be saved to.
	 * @param type The type of archive.
	 * @returns The ErrorInfo from the executed command.
	 */
	public archive(repo: string, ref: string, outputFilePath: string, type: "tar" | "zip") {
		return this.runGitCommand(["archive", "--format=" + type, "-o", outputFilePath, ref], repo);
	}

	/* Git Action Methods - Commits */

	/**
	 * Checkout a commit in a repository.
	 * @param repo The path of the repository.
	 * @param commitHash The hash of the commit to check out.
	 * @returns The ErrorInfo from the executed command.
	 */
	public checkoutCommit(repo: string, commitHash: string) {
		return this.runGitCommand(["checkout", commitHash], repo);
	}

	/**
	 * Cherrypick a commit in a repository.
	 * @param repo The path of the repository.
	 * @param commitHash The hash of the commit to be cherry picked.
	 * @param parentIndex The parent index if the commit is a merge.
	 * @param recordOrigin Is `-x` enabled.
	 * @param noCommit Is `--no-commit` enabled.
	 * @param keepEmpty Create the commit even when it has no changes, either because the commit is empty, or because its changes are
	 * already on the current branch. Ignored with `noCommit`, as nothing is committed.
	 * @returns The ErrorInfo from the executed command.
	 */
	public cherrypickCommit(
		repo: string,
		commitHash: string,
		parentIndex: number,
		recordOrigin: boolean,
		noCommit: boolean,
		keepEmpty: boolean = false
	) {
		// `--empty=keep` replaces `--keep-redundant-commits` in Git >= 2.45, the latter is still accepted and also works with older Git
		const args = noCommit
			? ["cherry-pick", "--no-commit"]
			: keepEmpty
				? ["cherry-pick", "--allow-empty", "--keep-redundant-commits"]
				: ["cherry-pick"];
		if (recordOrigin) {
			args.push("-x");
		}
		args.push(...getSignArgs(repo));
		if (parentIndex > 0) {
			args.push("-m", parentIndex.toString());
		}
		args.push(commitHash);
		return this.runGitCommand(args, repo);
	}

	/**
	 * Cherry pick (oldest first) or revert (newest first) multiple commits onto the current branch, in a single Git command.
	 * @param repo The path of the repository.
	 * @param revert Revert the commits instead of cherry picking them.
	 * @param commitHashes The hashes of the commits, ordered newest to oldest.
	 * @param keepEmpty When cherry picking, create the commits that have no changes instead of stopping at them (see `cherrypickCommit`).
	 * @returns The ErrorInfo from the executed command.
	 */
	public applyCommits(
		repo: string,
		revert: boolean,
		commitHashes: ReadonlyArray<string>,
		keepEmpty: boolean = false
	) {
		const args = revert
			? ["revert", "--no-edit"]
			: keepEmpty
				? ["cherry-pick", "--allow-empty", "--keep-redundant-commits"]
				: ["cherry-pick"];
		args.push(...getSignArgs(repo));
		args.push(...(revert ? commitHashes : commitHashes.slice().reverse()));
		return this.runGitCommand(args, repo);
	}

	/**
	 * Drop a commit in a repository.
	 * @param repo The path of the repository.
	 * @param commitHash The hash of the commit to drop.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async dropCommit(
		repo: string,
		commitHash: string,
		backup: boolean = true
	): Promise<ErrorInfo> {
		if (!FULL_COMMIT_HASH_REGEXP.test(commitHash)) return vscode.l10n.t("Invalid commit hash.");
		const range = await this.getLinearHistoryContaining(repo, [commitHash]);
		if (typeof range === "string") return range;
		const inProgressError = await this.getOperationInProgressError(repo).catch(String);
		if (inProgressError !== null) return inProgressError;

		const drop = async () => {
			if ((await this.resolveCommit(repo, "HEAD")) !== range.head)
				return vscode.l10n.t(
					"HEAD changed. Refresh the graph and select the commit again."
				);
			const args = ["rebase"];
			args.push(...getSignArgs(repo));
			args.push("--onto", range.base, commitHash);
			return this.runGitCommand(args, repo);
		};
		return backup ? this.withBackup(repo, "HEAD", "drop", drop) : drop();
	}

	/**
	 * Drop several commits of the current branch at once, with a single interactive rebase that starts at the parent of the
	 * oldest of them, so that a conflict can't leave the repository with only some of the commits dropped.
	 * @param repo The path of the repository.
	 * @param commits The hashes of the commits to drop (in any order).
	 * @returns The ErrorInfo from the executed command.
	 */
	public async dropCommits(repo: string, commits: ReadonlyArray<string>): Promise<ErrorInfo> {
		if (commits.length === 0) {
			return vscode.l10n.t("No commits selected for dropping.");
		} else if (commits.some(hash => !FULL_COMMIT_HASH_REGEXP.test(hash))) {
			return vscode.l10n.t("Invalid commit hash.");
		} else if (commits.length === 1) {
			return this.dropCommit(repo, commits[0]);
		}

		const range = await this.getLinearHistoryContaining(repo, commits);
		if (typeof range === "string") {
			return range;
		}
		const inProgressError = await this.getOperationInProgressError(repo).catch(
			(error: string) => error
		);
		if (inProgressError !== null) {
			return inProgressError;
		}

		const args = ["rebase", "-i"];
		args.push(...getSignArgs(repo));
		args.push(range.base);
		return this.withBackup(repo, "HEAD", "drop", async () => {
			if ((await this.resolveCommit(repo, "HEAD")) !== range.head)
				return vscode.l10n.t(
					"HEAD changed. Refresh the graph and select the commits again."
				);
			return this.runGitCommandWithEnv(args, repo, {
				GIT_SEQUENCE_EDITOR: rebaseTodoActionEditor("drop", commits),
				GIT_EDITOR: "true",
			});
		});
	}

	/**
	 * Squash HEAD and its closest ancestors into a single commit.
	 * @param repo The path of the repository.
	 * @param commits The hashes of the commits to squash: HEAD, followed by its consecutive first-parent ancestors (newest to oldest).
	 * @param commitMessage The message of the squashed commit.
	 * @param noVerify If enabled, pass `--no-verify` when creating the squashed commit (skip commit hooks).
	 * @returns The ErrorInfo from the executed command.
	 */
	public async squashCommits(
		repo: string,
		commits: ReadonlyArray<string>,
		commitMessage: string,
		noVerify: boolean
	): Promise<ErrorInfo> {
		if (commits.length < 2) {
			return vscode.l10n.t("At least 2 commits are required for squashing.");
		}

		// Everything after the parent of the oldest commit ends up in the squashed commit, so the commits must form an unbroken chain from HEAD
		const head = await this.resolveCommit(repo, "HEAD");
		if (head === null || head !== commits[0]) {
			return vscode.l10n.t(
				"The newest selected commit must be the commit checked out (HEAD)."
			);
		}
		let base: string | null = null;
		for (let i = 0; i < commits.length; i++) {
			const parents = await this.getCommitParents(repo, commits[i]);
			if (parents === null || parents.length !== 1) {
				return (
					vscode.l10n.t("Commit ") +
					abbrevCommit(commits[i]) +
					vscode.l10n.t(" is a merge commit or a root commit, and can't be squashed.")
				);
			} else if (i < commits.length - 1 && parents[0] !== commits[i + 1]) {
				return vscode.l10n.t(
					"The selected commits must be consecutive (each commit must be the parent of the next)."
				);
			}
			base = parents[0];
		}
		const inProgressError = await this.getOperationInProgressError(repo).catch(
			(error: string) => error
		);
		if (inProgressError !== null) {
			return inProgressError;
		}
		const indexIsClean = await this.spawnGit(
			["diff", "--cached", "--quiet"],
			repo,
			() => true
		).catch(() => false);
		if (!indexIsClean) {
			return vscode.l10n.t(
				"The repository has staged changes, which would be included in the squashed commit. Please commit or unstage them first."
			);
		}

		if (getConfig().backupBeforeDangerousActions)
			await this.backupBeforeDangerousAction(repo, "HEAD", "squash");

		// Moving the branch back to the base keeps the combined changes of the commits staged, ready to be committed again
		const resetError = await this.runGitCommand(["reset", "--soft", base!], repo);
		if (resetError !== null) {
			return resetError;
		}
		const args = ["commit", "--cleanup=whitespace", "-m", commitMessage];
		args.push(...getSignArgs(repo));
		if (noVerify) {
			args.push("--no-verify");
		}
		const commitError = await this.runGitCommand(args, repo);
		if (commitError !== null) {
			// The commit wasn't created (e.g. rejected by a hook), point the branch back at the original commits so that nothing is lost
			await this.runGitCommand(["reset", "--soft", head], repo);
		}
		return commitError;
	}

	/**
	 * Get the parents of a commit.
	 * @param repo The path of the repository.
	 * @param rev The commit (hash or revision).
	 * @returns The hashes of the parents, or NULL if the commit couldn't be found.
	 */
	public getCommitParents(repo: string, rev: string): Promise<string[] | null> {
		if (rev.startsWith("-")) return Promise.resolve(null);
		return this.spawnGit(["rev-list", "--parents", "-n", "1", rev, "--"], repo, stdout => {
			const [hash, ...parents] = stdout.trim().split(" ");
			return FULL_COMMIT_HASH_REGEXP.test(hash) ? parents : null;
		}).catch(() => null);
	}

	/**
	 * Check that commits are on the history of HEAD, with no merge commits from the oldest of them up to HEAD (an interactive rebase
	 * of that range would otherwise flatten the merges).
	 * @param repo The path of the repository.
	 * @param commits The full hashes of the commits.
	 * @returns The commit to rebase onto (the parent of the oldest commit), or an error message.
	 */
	private async getLinearHistoryContaining(
		repo: string,
		commits: ReadonlyArray<string>
	): Promise<{ base: string; head: string } | string> {
		const head = await this.resolveCommit(repo, "HEAD");
		if (head === null) return vscode.l10n.t("Unable to resolve HEAD.");
		// On a linear history, the common ancestor of all of the commits is the oldest of them
		const oldest =
			commits.length === 1
				? commits[0]
				: await this.spawnGit(["merge-base", "--octopus", ...commits], repo, stdout =>
						stdout.trim()
					).catch(() => null);
		if (oldest === null || !commits.includes(oldest)) {
			return vscode.l10n.t(
				"The selected commits must all be on the current branch, without merge commits between them."
			);
		}
		const oldestParents = await this.getCommitParents(repo, oldest);
		if (oldestParents === null || oldestParents.length !== 1) {
			return (
				vscode.l10n.t("Commit ") +
				abbrevCommit(oldest) +
				vscode.l10n.t(
					" is a merge commit or a root commit, and can't be dropped with other commits."
				)
			);
		}

		const history = await this.spawnGit(
			["rev-list", "--parents", head, "--not", oldestParents[0], "--"],
			repo,
			stdout =>
				stdout
					.split(EOL_REGEX)
					.filter(line => line !== "")
					.map(line => line.split(" "))
		).catch(() => null);
		if (history === null) {
			return vscode.l10n.t("Unable to load the history of HEAD.");
		} else if (history.some(entry => entry.length !== 2)) {
			return vscode.l10n.t(
				"The selected commits must all be on the current branch, without merge commits between them."
			);
		}
		const hashes = new Set(history.map(entry => entry[0]));
		const missing = commits.find(hash => !hashes.has(hash));
		if (typeof missing !== "undefined") {
			return (
				vscode.l10n.t("Commit ") +
				abbrevCommit(missing) +
				vscode.l10n.t(" is not on the current branch.")
			);
		}
		return { base: oldestParents[0], head: head };
	}

	/**
	 * Reset the current branch to a specified commit.
	 * @param repo The path of the repository.
	 * @param commit The hash of the commit that the current branch should be reset to.
	 * @param resetMode The mode of the reset.
	 * @returns The ErrorInfo from the executed command.
	 */
	public resetToCommit(repo: string, commit: string, resetMode: GitResetMode) {
		const reset = () => this.runGitCommand(["reset", "--" + resetMode, commit], repo);
		return commit !== "HEAD" ? this.withBackup(repo, "HEAD", "reset", reset) : reset();
	}

	/**
	 * Revert a commit in a repository.
	 * @param repo The path of the repository.
	 * @param commitHash The hash of the commit to revert.
	 * @param parentIndex The parent index if the commit is a merge.
	 * @returns The ErrorInfo from the executed command.
	 */
	public revertCommit(
		repo: string,
		commitHash: string,
		parentIndex: number,
		noCommit: boolean = false
	) {
		const args = ["revert", noCommit ? "--no-commit" : "--no-edit"];
		args.push(...getSignArgs(repo));
		if (parentIndex > 0) {
			args.push("-m", parentIndex.toString());
		}
		args.push(commitHash);
		return this.runGitCommand(args, repo);
	}

	/**
	 * Undo the last commit, keeping its changes staged (a soft reset of the current branch to the first parent of HEAD).
	 * @param repo The path of the repository.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async undoLastCommit(repo: string): Promise<ErrorInfo> {
		const parents = await this.getCommitParents(repo, "HEAD");
		if (parents === null) {
			return vscode.l10n.t("Unable to find the commit checked out (HEAD).");
		} else if (parents.length === 0) {
			return vscode.l10n.t(
				"The last commit is the root commit of the repository, and can't be reset."
			);
		}
		return this.withBackup(repo, "HEAD", "undo-commit", () =>
			this.runGitCommand(["reset", "--soft", parents[0]], repo)
		);
	}

	/**
	 * Replace the message of a commit on the current branch. HEAD is amended, an older commit is reworded with an interactive rebase.
	 * @param repo The path of the repository.
	 * @param commitHash The hash of the commit.
	 * @param message The new message.
	 * @param noVerify If enabled, skip the commit hooks (e.g. pre-commit and commit-msg).
	 * @returns The ErrorInfo from the executed command.
	 */
	public async editCommitMessage(
		repo: string,
		commitHash: string,
		message: string,
		noVerify: boolean
	): Promise<ErrorInfo> {
		if (!FULL_COMMIT_HASH_REGEXP.test(commitHash)) {
			return vscode.l10n.t("Invalid commit hash.");
		}
		const head = await this.resolveCommit(repo, "HEAD");
		if (head === null) {
			return vscode.l10n.t("Unable to find the commit checked out (HEAD).");
		} else if (head !== commitHash) {
			return this.rewordAncestorOfHead(repo, commitHash, message, noVerify);
		}

		// --only leaves any staged changes out of the amended commit, and --allow-empty also allows commits that don't change any files
		const args = [
			"commit",
			"--amend",
			"--only",
			"--allow-empty",
			"--cleanup=whitespace",
			"-m",
			message,
		];
		args.push(...getSignArgs(repo));
		if (noVerify) args.push("--no-verify");
		return this.withBackup(repo, "HEAD", "edit-message", () => this.runGitCommand(args, repo));
	}

	/**
	 * Replace the message of an ancestor of HEAD, by rebasing the commits after its parent (keeping merge commits) with it reworded.
	 * @param repo The path of the repository.
	 * @param commitHash The full hash of the commit.
	 * @param message The new message.
	 * @param noVerify If enabled, skip the commit hooks that run while rewording (e.g. commit-msg).
	 * @returns The ErrorInfo from the executed command.
	 */
	private async rewordAncestorOfHead(
		repo: string,
		commitHash: string,
		message: string,
		noVerify: boolean
	): Promise<ErrorInfo> {
		const parents = await this.getCommitParents(repo, commitHash);
		if (parents === null || parents.length !== 1) {
			return vscode.l10n.t(
				"The message of a merge commit or a root commit can only be edited when it is HEAD."
			);
		}
		const onCurrentBranch = await this.spawnGit(
			["merge-base", "--is-ancestor", commitHash, "HEAD"],
			repo,
			() => true
		).catch(() => false);
		if (!onCurrentBranch) {
			return vscode.l10n.t("The commit is not on the current branch.");
		}
		const inProgressError = await this.getOperationInProgressError(repo).catch(
			(error: string) => error
		);
		if (inProgressError !== null) {
			return inProgressError;
		}
		const status = await this.spawnGit(
			["status", "--porcelain", "--untracked-files=no"],
			repo,
			stdout => stdout.trim()
		).catch(() => null);
		if (status === null) {
			return vscode.l10n.t("Unable to check the repository for uncommitted changes.");
		} else if (status !== "") {
			return vscode.l10n.t(
				"The repository has uncommitted changes. Please commit or stash them before editing the message of an older commit."
			);
		}

		const args = ["-c", "commit.cleanup=whitespace"];
		// Rebase has no option to skip the commit hooks (e.g. commit-msg) that run when rewording, so point Git at an empty hooks directory instead
		const emptyHooksDir = noVerify
			? fs.mkdtempSync(path.join(os.tmpdir(), "easy-graph-hooks-"))
			: null;
		if (emptyHooksDir !== null) {
			args.push("-c", "core.hooksPath=" + emptyHooksDir);
		}
		args.push("rebase", "-i", "--rebase-merges");
		args.push(...getSignArgs(repo));
		args.push(parents[0]);

		// The message is copied from a file by the editor command, so that its text never becomes part of a shell command
		const messageFile = writeTempFile("COMMIT_EDITMSG", message + "\n");
		const error = await this.withBackup(repo, "HEAD", "edit-message", () =>
			this.runGitCommandWithEnv(args, repo, {
				GIT_SEQUENCE_EDITOR: rebaseTodoActionEditor("reword", [commitHash]),
				GIT_EDITOR: "cp " + shellQuote(getPathFromStr(messageFile)),
			})
		);
		removeTempFile(messageFile);
		if (emptyHooksDir !== null) {
			try {
				fs.rmdirSync(emptyHooksDir);
			} catch {}
		}
		return error;
	}

	/**
	 * Add, replace or remove the notes (`git notes`, of the default notes ref) of a commit.
	 * @param repo The path of the repository.
	 * @param commitHash The commit hash.
	 * @param notes The new notes, an empty string removes the notes.
	 * @returns The ErrorInfo from the executed command.
	 */
	public setCommitNotes(repo: string, commitHash: string, notes: string): Promise<ErrorInfo> {
		if (notes.trim() === "") {
			return this.runGitCommand(["notes", "remove", "--ignore-missing", commitHash], repo);
		}
		if (this.gitExecutable === null) {
			return Promise.resolve(UNABLE_TO_FIND_GIT_MSG);
		}

		// The notes are passed via stdin, so that they are never interpolated into a command
		const args = ["notes", "add", "-f", "-F", "-", commitHash];
		const child = cp.spawn(this.gitExecutable.path, args, {
			cwd: repo,
			env: getGitProcessEnvironment({ ...this.askpassEnv }),
			timeout: 120000,
		});
		const result = resolveSpawnOutput(child).then(
			([status, stdout, stderr]) => {
				return status.code !== 0 ? getErrorMessage(status.error, stdout, stderr) : null;
			},
			errorMessage => errorMessage
		);
		if (child.stdin) {
			child.stdin.on("error", () => {});
			child.stdin.end(notes);
		}
		this.logger.logCmd("git", args);
		return result;
	}

	/* Git Action Methods - Config */

	/**
	 * Set a configuration value for a repository.
	 * @param repo The path of the repository.
	 * @param key The Git Config Key to be set.
	 * @param value The value to be set.
	 * @param location The location where the configuration value should be set.
	 * @returns The ErrorInfo from the executed command.
	 */
	public setConfigValue(
		repo: string,
		key: GitConfigKey,
		value: string,
		location: GitConfigLocation
	) {
		return this.runGitCommand(["config", "--" + location, key, value], repo);
	}

	/**
	 * Unset a configuration value for a repository.
	 * @param repo The path of the repository.
	 * @param key The Git Config Key to be unset.
	 * @param location The location where the configuration value should be unset.
	 * @returns The ErrorInfo from the executed command.
	 */
	public unsetConfigValue(repo: string, key: GitConfigKey, location: GitConfigLocation) {
		return this.runGitCommand(["config", "--" + location, "--unset-all", key], repo);
	}

	/* Git Action Methods - Uncommitted */

	/**
	 * Clean the untracked files in a repository.
	 * @param repo The path of the repository.
	 * @param directories Is `-d` enabled.
	 * @returns The ErrorInfo from the executed command.
	 */
	public cleanUntrackedFiles(repo: string, directories: boolean) {
		return this.runGitCommand(["clean", "-f" + (directories ? "d" : "")], repo);
	}

	/* Git Action Methods - File */

	/**
	 * Reset a file to the specified revision.
	 * @param repo The path of the repository.
	 * @param commitHash The commit to reset the file to.
	 * @param filePath The file to reset.
	 * @returns The ErrorInfo from the executed command.
	 */
	public resetFileToRevision(repo: string, commitHash: string, filePath: string) {
		return this.runGitCommand(
			["--literal-pathspecs", "checkout", commitHash, "--", filePath],
			repo
		);
	}

	/* Git Action Methods - Stash */

	/**
	 * Apply a stash in a repository.
	 * @param repo The path of the repository.
	 * @param selector The selector of the stash.
	 * @param reinstateIndex Is `--index` enabled.
	 * @returns The ErrorInfo from the executed command.
	 */
	public applyStash(repo: string, stashHash: string, reinstateIndex: boolean) {
		if (!FULL_COMMIT_HASH_REGEXP.test(stashHash))
			return Promise.resolve(vscode.l10n.t("Invalid stash hash."));
		let args = ["stash", "apply"];
		if (reinstateIndex) args.push("--index");
		args.push(stashHash);

		return this.runGitCommand(args, repo);
	}

	/**
	 * Create a branch from a stash.
	 * @param repo The path of the repository.
	 * @param selector The selector of the stash.
	 * @param branchName The name of the branch to be created.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async branchFromStash(
		repo: string,
		selector: string,
		branchName: string,
		stashHash: string
	) {
		const error = await this.checkStashSelection(repo, selector, stashHash);
		return error ?? this.runGitCommand(["stash", "branch", branchName, selector], repo);
	}

	/**
	 * Drop a stash in a repository.
	 * @param repo The path of the repository.
	 * @param selector The selector of the stash.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async dropStash(repo: string, selector: string, stashHash: string) {
		const error = await this.checkStashSelection(repo, selector, stashHash);
		return (
			error ??
			this.runGitCommand(["stash", "drop", selector], repo, stdout =>
				this.logDroppedStash(selector, stdout)
			)
		);
	}

	private async checkStashSelection(
		repo: string,
		selector: string,
		stashHash: string
	): Promise<ErrorInfo> {
		if (
			FULL_COMMIT_HASH_REGEXP.test(stashHash) &&
			(selector === stashHash || /^refs\/stash@\{[0-9]+\}$/.test(selector)) &&
			(await this.resolveCommit(repo, selector)) === stashHash
		)
			return null;
		return vscode.l10n.t(
			"The stash has changed. Refresh the graph and confirm your selection again."
		);
	}

	/**
	 * Log the hash of a stash that was dropped (or popped), so that it can be recovered if needed.
	 * @param selector The selector of the stash.
	 * @param stdout The output of `git stash drop` / `git stash pop`, which contains "Dropped <selector> (<hash>)".
	 */
	private logDroppedStash(selector: string, stdout: string) {
		const match = stdout.match(/Dropped .+ \(([0-9a-f]{7,64})\)/);
		if (match !== null) {
			this.logger.log(
				"Dropped stash " +
					selector +
					" (" +
					match[1] +
					'). It can be recovered with "git stash apply ' +
					match[1] +
					'".'
			);
		}
	}

	/**
	 * Pop a stash in a repository.
	 * @param repo The path of the repository.
	 * @param selector The selector of the stash.
	 * @param reinstateIndex Is `--index` enabled.
	 * @returns The ErrorInfo from the executed command.
	 */
	public async popStash(
		repo: string,
		selector: string,
		reinstateIndex: boolean,
		stashHash: string
	) {
		const error = await this.checkStashSelection(repo, selector, stashHash);
		if (error !== null) return error;
		let args = ["stash", "pop"];
		if (reinstateIndex) args.push("--index");
		args.push(selector);

		return this.runGitCommand(args, repo, stdout => this.logDroppedStash(selector, stdout));
	}

	/**
	 * Push the uncommitted changes to a stash.
	 * @param repo The path of the repository.
	 * @param message The message of the stash.
	 * @param includeUntracked Is `--include-untracked` enabled.
	 * @returns The ErrorInfo from the executed command.
	 */
	public pushStash(repo: string, message: string, includeUntracked: boolean): Promise<ErrorInfo> {
		if (this.gitExecutable === null) {
			return Promise.resolve(UNABLE_TO_FIND_GIT_MSG);
		} else if (
			!doesVersionMeetRequirement(this.gitExecutable.version, GitVersionRequirement.PushStash)
		) {
			return Promise.resolve(
				constructIncompatibleGitVersionMessage(
					this.gitExecutable,
					GitVersionRequirement.PushStash
				)
			);
		}

		let args = ["stash", "push"];
		if (includeUntracked) args.push("--include-untracked");
		if (message !== "") args.push("--message", message);
		return this.runGitCommand(args, repo);
	}

	/* Public Utils */

	/**
	 * Opens an external directory diff for the specified commits.
	 * @param repo The path of the repository.
	 * @param fromHash The commit hash the diff is from.
	 * @param toHash The commit hash the diff is to.
	 * @param isGui Is the external diff tool GUI based.
	 * @returns The ErrorInfo from the executed command.
	 */
	public openExternalDirDiff(repo: string, fromHash: string, toHash: string, isGui: boolean) {
		return new Promise<ErrorInfo>(resolve => {
			if (this.gitExecutable === null) {
				resolve(UNABLE_TO_FIND_GIT_MSG);
			} else {
				const args = ["difftool", "--dir-diff"];
				if (isGui) {
					args.push("-g");
				}
				args.push(...getConfig().externalDiffToolArgs);
				if (fromHash === toHash) {
					if (toHash === UNCOMMITTED) {
						args.push("HEAD");
					} else {
						args.push(toHash + "~1.." + toHash);
					}
				} else {
					if (toHash === UNCOMMITTED) {
						args.push(fromHash);
					} else {
						args.push(fromHash + ".." + toHash);
					}
				}
				if (isGui) {
					this.logger.log(
						"External diff tool is being opened (" + args[args.length - 1] + ")"
					);
					this.runGitCommand(args, repo).then(errorInfo => {
						this.logger.log(
							"External diff tool has exited (" + args[args.length - 1] + ")"
						);
						if (errorInfo !== null) {
							const errorMessage = errorInfo.replace(EOL_REGEX, " ");
							this.logger.logError(errorMessage);
							showErrorMessage(errorMessage);
						}
					});
				} else {
					openGitTerminal(
						repo,
						this.gitExecutable.path,
						args.join(" "),
						vscode.l10n.t("Open External Directory Diff")
					);
				}
				setTimeout(() => resolve(null), 1500);
			}
		});
	}

	/**
	 * Opens the external diff tool for a single file.
	 * @param repo The path of the repository.
	 * @param fromHash The commit hash the diff is from.
	 * @param toHash The commit hash the diff is to.
	 * @param oldFilePath The path of the file in the `fromHash` revision.
	 * @param newFilePath The path of the file in the `toHash` revision.
	 * @param isGui Is the external diff tool GUI based.
	 * @returns The ErrorInfo from the executed command.
	 */
	public openExternalFileDiff(
		repo: string,
		fromHash: string,
		toHash: string,
		oldFilePath: string,
		newFilePath: string,
		isGui: boolean
	): Promise<ErrorInfo> {
		if (this.gitExecutable === null) {
			return Promise.resolve(UNABLE_TO_FIND_GIT_MSG);
		}
		const args = ["difftool", "--no-prompt"];
		if (isGui) {
			args.push("-g");
		}
		args.push(...getConfig().externalDiffToolArgs);
		if (fromHash === toHash) {
			args.push(...(toHash === UNCOMMITTED ? ["HEAD"] : [toHash + "~1", toHash]));
		} else {
			args.push(...(toHash === UNCOMMITTED ? [fromHash] : [fromHash, toHash]));
		}
		args.push(
			"--",
			...(oldFilePath !== newFilePath ? [oldFilePath, newFilePath] : [newFilePath])
		);

		if (isGui) {
			// Spawned directly (not via a shell), so the file paths can't be interpreted by a shell
			this.logger.log("External diff tool is being opened (" + newFilePath + ")");
			this.runGitCommand(args, repo).then(errorInfo => {
				this.logger.log("External diff tool has exited (" + newFilePath + ")");
				if (errorInfo !== null) {
					const errorMessage = errorInfo.replace(EOL_REGEX, " ");
					this.logger.logError(errorMessage);
					showErrorMessage(errorMessage);
				}
			});
			return Promise.resolve(null);
		}
		if (args.some(arg => arg.includes("'") || arg.includes("\n"))) {
			return Promise.resolve(
				vscode.l10n.t(
					"The file path contains characters that can't be passed to the external diff tool in a terminal."
				)
			);
		}
		// The command is typed into a terminal, so each argument is quoted to prevent the terminal's shell from interpreting it
		return this.openGitTerminal(
			repo,
			args.map(arg => (/^[A-Za-z0-9_./:=^~-]+$/.test(arg) ? arg : "'" + arg + "'")).join(" "),
			vscode.l10n.t("Open External Diff")
		);
	}

	/**
	 * Open a new terminal, set up the Git executable, and optionally run a command.
	 * @param repo The path of the repository.
	 * @param command The command to run.
	 * @param name The name for the terminal.
	 * @returns The ErrorInfo from opening the terminal.
	 */
	public openGitTerminal(
		repo: string,
		command: string | null,
		name: string,
		env?: { [name: string]: string }
	) {
		return new Promise<ErrorInfo>(resolve => {
			if (this.gitExecutable === null) {
				resolve(UNABLE_TO_FIND_GIT_MSG);
			} else {
				openGitTerminal(repo, this.gitExecutable.path, command, name, env);
				setTimeout(() => resolve(null), 1000);
			}
		});
	}

	/* Private Data Providers */

	/**
	 * Get the branches in a repository.
	 * @param repo The path of the repository.
	 * @param showRemoteBranches Are remote branches shown.
	 * @param hideRemotes An array of hidden remotes.
	 * @returns The branch data.
	 */
	private async getBranches(
		repo: string,
		showRemoteBranches: boolean,
		hideRemotes: ReadonlyArray<string>
	) {
		let args = ["branch"];
		if (showRemoteBranches) args.push("-a");
		args.push("--no-color");

		const specs =
			showRemoteBranches && hideRemotes.length > 0
				? await this.getRemoteFetchSpecs(repo)
				: new Map();
		const showRemoteHeads = getConfig().showRemoteHeads;

		return this.spawnGit(args, repo, stdout => {
			let branchData: GitBranchData = { branches: [], head: null, error: null };
			let lines = stdout.split(EOL_REGEX);
			for (let i = 0; i < lines.length - 1; i++) {
				let name = lines[i].substring(2).split(" -> ")[0];
				if (
					INVALID_BRANCH_REGEXP.test(name) ||
					(name.startsWith("remotes/") &&
						isHiddenRemoteRef("refs/" + name, specs, hideRemotes)) ||
					(!showRemoteHeads && REMOTE_HEAD_BRANCH_REGEXP.test(name))
				) {
					continue;
				}

				if (lines[i][0] === "*") {
					branchData.head = name;
					branchData.branches.unshift(name);
				} else {
					branchData.branches.push(name);
				}
			}
			return branchData;
		});
	}

	/**
	 * Get the base commit details for the Commit Details View.
	 * @param repo The path of the repository.
	 * @param commitHash The hash of the commit open in the Commit Details View.
	 * @returns The base commit details.
	 */
	private getCommitDetailsBase(repo: string, commitHash: string) {
		return this.spawnGit(
			[
				"-c",
				"log.showSignature=false",
				"show",
				"--quiet",
				commitHash,
				"--format=" + this.getGitFormats(repo).commitDetails,
			],
			repo,
			(stdout): DeepWriteable<GitCommitDetails> => {
				const commitInfo = stdout.split(GIT_LOG_SEPARATOR);
				return {
					hash: commitInfo[0],
					parents: commitInfo[1] !== "" ? commitInfo[1].split(" ") : [],
					author: commitInfo[2],
					authorEmail: commitInfo[3],
					authorDate: parseInt(commitInfo[4]),
					committer: commitInfo[5],
					committerEmail: commitInfo[6],
					committerDate: parseInt(commitInfo[7]),
					signature: ["G", "U", "X", "Y", "R", "E", "B"].includes(commitInfo[8])
						? {
								key: commitInfo[10].trim(),
								signer: commitInfo[9].trim(),
								status: <GitSignatureStatus>commitInfo[8],
							}
						: null,
					body: removeTrailingBlankLines(
						commitInfo.slice(11).join(GIT_LOG_SEPARATOR).split(EOL_REGEX)
					).join("\n"),
					fileChanges: [],
				};
			}
		);
	}

	/**
	 * Get the configuration list of a repository.
	 * @param repo The path of the repository.
	 * @param location The location of the configuration to be listed.
	 * @returns A set of key-value pairs of Git configuration records.
	 */
	private getConfigList(repo: string, location?: GitConfigLocation): Promise<GitConfigSet> {
		const args = ["--no-pager", "config", "--list", "-z", "--includes"];
		if (location) {
			args.push("--" + location);
		}

		return this.spawnGit(args, repo, stdout => {
			const configs: GitConfigSet = {},
				keyValuePairs = stdout.split("\0");
			const numPairs = keyValuePairs.length - 1;
			let comps, key;
			for (let i = 0; i < numPairs; i++) {
				comps = keyValuePairs[i].split(EOL_REGEX);
				key = comps.shift()!;
				configs[key] = comps.join("\n");
			}
			return configs;
		}).catch(errorMessage => {
			if (typeof errorMessage === "string") {
				const message = errorMessage.toLowerCase();
				if (
					message.startsWith("fatal: unable to read config file") &&
					message.endsWith("no such file or directory")
				) {
					// If the Git command failed due to the configuration file not existing, return an empty list instead of throwing the exception
					return {};
				}
			} else {
				errorMessage = vscode.l10n.t(
					"An unexpected error occurred while spawning the Git child process."
				);
			}
			throw errorMessage;
		});
	}

	/**
	 * Get the diff `--name-status` records.
	 * @param repo The path of the repository.
	 * @param fromHash The revision the diff is from.
	 * @param toHash The revision the diff is to.
	 * @param filter The types of file changes to retrieve (defaults to `AMDRT`).
	 * @returns An array of `--name-status` records.
	 */
	private getDiffNameStatus(
		repo: string,
		fromHash: string,
		toHash: string,
		filter: string = DIFF_FILTER
	) {
		return this.execDiff(repo, fromHash, toHash, "--name-status", filter).then(
			parseDiffNameStatus
		);
	}

	/**
	 * Get the diff `--numstat` records.
	 * @param repo The path of the repository.
	 * @param fromHash The revision the diff is from.
	 * @param toHash The revision the diff is to.
	 * @param filter The types of file changes to retrieve (defaults to `AMDRT`).
	 * @returns An array of `--numstat` records.
	 */
	private getDiffNumStat(
		repo: string,
		fromHash: string,
		toHash: string,
		filter: string = DIFF_FILTER
	) {
		return this.execDiff(repo, fromHash, toHash, "--numstat", filter).then(parseDiffNumStat);
	}

	/**
	 * Get the diff of the staged changes (HEAD to the index) or the unstaged changes (the index to the working tree).
	 * @param repo The path of the repository.
	 * @param staged TRUE => The staged changes, FALSE => The unstaged changes.
	 * @param arg Sets the data reported from the diff.
	 * @returns The diff output.
	 */
	private getIndexDiff(repo: string, staged: boolean, arg: "--numstat" | "--name-status") {
		const args = ["diff", arg, "--find-renames", "--diff-filter=" + DIFF_FILTER, "-z"];
		if (staged) args.push("--cached", "HEAD");
		return this.spawnGit(args, repo, stdout => stdout.split("\0"));
	}

	/**
	 * Get the raw commits in a repository.
	 * @param repo The path of the repository.
	 * @param branches The list of branch heads to display, or NULL (show all).
	 * @param num The maximum number of commits to return.
	 * @param includeTags Include commits only referenced by tags.
	 * @param scope The sources of the commits loaded when showing all branches.
	 * @param onlyFollowFirstParent Only follow the first parent of commits.
	 * @param order The order for commits to be returned.
	 * @param remotes An array of the known remotes.
	 * @param hideRemotes An array of hidden remotes.
	 * @param stashes An array of all stashes in the repository.
	 * @returns An array of commits.
	 */
	/**
	 * Build the common branch/remote/tag arguments for git log commands.
	 */
	private buildLogBranchArgs(
		repo: string,
		branches: ReadonlyArray<string> | null,
		authors: ReadonlyArray<string> | null,
		includeTags: boolean,
		scope: ReadonlyArray<RepoScope>,
		onlyFollowFirstParent: boolean,
		remotes: ReadonlyArray<string>,
		hideRemotes: ReadonlyArray<string>,
		stashes: ReadonlyArray<GitStash>,
		simplifyByDecoration: boolean,
		messageFilter: string | null = null,
		filter: InternalLogFilter = {}
	): string[] {
		const args: string[] = [];
		if (messageFilter !== null && messageFilter !== "") {
			// Filter by commit message in Git, so that commits that aren't loaded yet are also found. The text is matched literally (as a
			// basic regular expression with its special characters escaped), ignoring case.
			args.push(
				"--regexp-ignore-case",
				"--grep=" + messageFilter.replace(/[\\.[\]*^$]/g, "\\$&")
			);
		}
		// Custom git log arguments: options are appended, and revisions (e.g. a range "v1.0..v2.0") replace the selected branches
		const customLogArgs =
			typeof filter.customLogArgs === "string"
				? parseCustomLogArgs(filter.customLogArgs)
				: [];
		const customRevisions = customLogArgs.filter(arg => !arg.startsWith("-"));
		args.push(...customLogArgs.filter(arg => arg.startsWith("-")));
		if (simplifyByDecoration) {
			// Tags only count as decorations when they're part of the loaded history: with "Show All" when the commits only
			// referenced by tags are included, when a tag is selected, or when custom revisions (e.g. a tag range) are used.
			const tagsAreLoaded =
				includeTags ||
				customRevisions.length > 0 ||
				(branches !== null && branches.some(branch => branch.startsWith("refs/tags/")));
			args.push(...getSimplifyByDecorationArgs(tagsAreLoaded));
		}
		if (onlyFollowFirstParent) {
			args.push("--first-parent");
		}
		if (authors !== null && authors.length > 0) {
			args.push(
				this.useMailmap(repo) ? "--use-mailmap" : "--no-use-mailmap",
				"--basic-regexp"
			);
			for (const author of authors) {
				const byEmail = author.startsWith("\0");
				const identity = (byEmail ? author.slice(1) : author).replace(
					/[\\.[\]*^$]/g,
					"\\$&"
				);
				args.push("--author=" + (byEmail ? "<" + identity + ">$" : "^" + identity + " <"));
			}
		}
		if (customRevisions.length > 0) {
			args.push(...customRevisions);
		} else if (branches !== null) {
			for (let i = 0; i < branches.length; i++) {
				args.push(branches[i]);
			}
		} else {
			// Show All: the revisions of the selected scope. HEAD is always included, so that the checked out commit can't go missing.
			const includeLocal = scope.includes("local"),
				includeRemotes = scope.includes("remote");
			// Exclusions are relative to refs/heads/ & refs/remotes/, Git clears them after each --branches / --remotes / --glob
			const excludeHeads: string[] = [],
				excludeRemotes: string[] = [];
			getConfig().excludeBranchGlobPatterns.forEach(pattern => {
				if (pattern.startsWith("remotes/")) {
					excludeRemotes.push(pattern.substring(8));
				} else {
					excludeHeads.push(pattern);
					excludeRemotes.push("*/" + pattern);
				}
			});
			// Branches hidden via the context menu only exclude the specific local or remote-tracking branch
			(filter.excludeBranches || []).forEach(branch => {
				if (branch.startsWith("remotes/")) {
					excludeRemotes.push(branch.substring(8));
				} else {
					excludeHeads.push(branch);
				}
			});
			if (includeLocal) {
				excludeHeads.forEach(pattern => args.push("--exclude=" + pattern));
				args.push("--branches");
				if (includeTags) args.push("--tags");
			}
			if (scope.includes("reflog")) args.push("--reflog");
			if (includeRemotes) {
				const remoteRefs = filter.remoteRefs;
				if (Array.isArray(remoteRefs)) {
					// Only the remote-tracking branches that have a local branch
					remoteRefs
						.filter(ref => !excludeRemotes.includes(ref.substring(13)))
						.forEach(ref => args.push(ref));
				} else {
					excludeRemotes.forEach(pattern => args.push("--exclude=" + pattern));
					(filter.hiddenRemoteRefs ?? []).forEach(ref =>
						args.push("--exclude=" + ref.substring(13))
					);
					args.push("--remotes");
				}
			}
			if (includeLocal) {
				// Add the unique list of base hashes of stashes, so that commits only referenced by stashes are displayed
				const stashBaseHashes = stashes.map(stash => stash.baseHash);
				stashBaseHashes
					.filter((hash, index) => stashBaseHashes.indexOf(hash) === index)
					.forEach(hash => args.push(hash));
			}
			if (scope.includes("dangling") && typeof filter.dangling !== "undefined") {
				// The tips of the dangling commits (git log loads their unreachable ancestors), and the base commits of the dropped stashes
				args.push(...filter.dangling.revisions.filter(hash => !args.includes(hash)));
			}

			args.push("HEAD");
			if (!includeLocal && !includeRemotes) {
				// Neither local nor remote branches are selected: only show the commits that no branch or tag references (e.g. the
				// commits only mentioned by reflogs), rather than the entire history that they're based on.
				args.push("--not", "--branches", "--remotes", "--tags");
			}
		}
		return args;
	}

	private getLog(
		repo: string,
		branches: ReadonlyArray<string> | null,
		authors: ReadonlyArray<string> | null,
		num: number,
		includeTags: boolean,
		scope: ReadonlyArray<RepoScope>,
		onlyFollowFirstParent: boolean,
		order: CommitOrdering,
		remotes: ReadonlyArray<string>,
		hideRemotes: ReadonlyArray<string>,
		stashes: ReadonlyArray<GitStash>,
		simplifyByDecoration: boolean,
		pathFilter: string | readonly string[] | null,
		messageFilter: string | null,
		filter: InternalLogFilter = {},
		sinceDate?: number,
		beforeDate?: number,
		startCommit?: string
	) {
		const args = [
			"-c",
			"log.showSignature=false",
			"log",
			"--max-count=" + num,
			"--format=" + this.getGitFormats(repo).log,
			"--" + order + "-order",
		];
		if (sinceDate !== undefined) {
			args.push("--after=" + sinceDate);
		}
		if (beforeDate !== undefined) {
			args.push("--before=" + beforeDate);
		}
		if (startCommit) {
			args.push(startCommit);
		} else {
			args.push(
				...this.buildLogBranchArgs(
					repo,
					branches,
					authors,
					includeTags,
					scope,
					onlyFollowFirstParent,
					remotes,
					hideRemotes,
					stashes,
					simplifyByDecoration,
					messageFilter,
					filter
				)
			);
		}
		if (pathFilter !== null && pathFilter.length > 0) {
			args.push("--full-history", "--simplify-merges", "--");
			args.push(...this.parsePathFilter(pathFilter));
		} else {
			args.push("--");
		}

		return this.spawnGit(args, repo, parseCommitRecords);
	}

	/**
	 * Get matching commit hashes for a path filter.
	 * @returns Ordered matches (date DESC) and a Set for quick lookup.
	 */
	private getMatchingHashes(
		repo: string,
		branches: ReadonlyArray<string> | null,
		authors: ReadonlyArray<string> | null,
		num: number,
		includeTags: boolean,
		scope: ReadonlyArray<RepoScope>,
		onlyFollowFirstParent: boolean,
		order: CommitOrdering,
		remotes: ReadonlyArray<string>,
		hideRemotes: ReadonlyArray<string>,
		stashes: ReadonlyArray<GitStash>,
		simplifyByDecoration: boolean,
		pathFilter: string | readonly string[],
		messageFilter: string | null,
		filter: InternalLogFilter = {}
	): Promise<{ matches: { hash: string; date: number }[]; hashes: Set<string> }> {
		const args = [
			"-c",
			"log.showSignature=false",
			"log",
			"--max-count=" + num,
			"--format=%H%x00%ct",
			"--" + order + "-order",
		];
		args.push(
			...this.buildLogBranchArgs(
				repo,
				branches,
				authors,
				includeTags,
				scope,
				onlyFollowFirstParent,
				remotes,
				hideRemotes,
				stashes,
				simplifyByDecoration,
				messageFilter,
				filter
			)
		);
		// --full-history keeps the commits on side branches that changed the path, even if the merge discarded the change, so that the
		// commits matching the path are consistent with the topology loaded by getLog (which uses --full-history --simplify-merges).
		args.push("--full-history", "--");
		args.push(...this.parsePathFilter(pathFilter));

		return this.spawnGit(args, repo, stdout => {
			const matches: { hash: string; date: number }[] = [];
			const hashes = new Set<string>();
			const lines = stdout.split(EOL_REGEX);
			for (let i = 0; i < lines.length - 1; i++) {
				const parts = lines[i].split("\x00");
				if (parts.length !== 2) continue;
				matches.push({ hash: parts[0], date: parseInt(parts[1]) });
				hashes.add(parts[0]);
			}
			return { matches, hashes };
		});
	}

	/**
	 * Parse a comma-separated path filter string into an array of trimmed, non-empty paths.
	 */
	private parsePathFilter(filter: string | readonly string[]): string[] {
		return typeof filter === "string"
			? filter
					.split(",")
					.map(p => p.trim())
					.filter(p => p !== "")
			: filter.map(filePath => ":(top,literal)" + filePath);
	}

	/**
	 * Get a single commit record by hash.
	 * @param repo The path of the repository.
	 * @param hash The commit hash to retrieve.
	 * @returns The commit record, or null if not found.
	 */
	private getCommitRecord(repo: string, hash: string): Promise<GitCommitRecord | null> {
		return this.spawnGit(
			[
				"-c",
				"log.showSignature=false",
				"log",
				"--max-count=1",
				"--format=" + this.getGitFormats(repo).log,
				hash,
			],
			repo,
			stdout => {
				const line = stdout.split(EOL_REGEX)[0];
				if (!line) return null;
				const parts = line.split(GIT_LOG_SEPARATOR);
				if (parts.length !== 6) return null;
				return {
					hash: parts[0],
					parents: parts[1] !== "" ? parts[1].split(" ") : [],
					author: parts[2],
					email: parts[3],
					date: parseInt(parts[4]),
					message: parts[5],
				};
			}
		);
	}

	/**
	 * Find the nearest ancestor of a given commit that exists in the commitLookup.
	 * Used to annotate orphaned refs (whose commits are not in the filtered result) to their closest ancestor.
	 * @param repo The path of the repository.
	 * @param hash The commit hash to find an ancestor for.
	 * @param commitLookup A lookup of commit hashes to their index in the commit list.
	 * @returns The hash of the nearest ancestor in commitLookup, or null if none found.
	 */
	private findNearestAncestorInSet(
		repo: string,
		hash: string,
		commitLookup: { [hash: string]: number }
	): Promise<string | null> {
		return this.spawnGit(["rev-list", "--max-count=1000", hash], repo, stdout => {
			const lines = stdout.split(EOL_REGEX);
			for (let i = 0; i < lines.length; i++) {
				if (lines[i] !== "" && typeof commitLookup[lines[i]] === "number") {
					return lines[i];
				}
			}
			return null;
		});
	}

	/**
	 * Get the references in a repository.
	 * @param repo The path of the repository.
	 * @param showRemoteBranches Are remote branches shown.
	 * @param showRemoteHeads Are remote heads shown.
	 * @param hiddenRefs The fully qualified remote-tracking references to hide.
	 * @returns The references data.
	 */
	private getRefs(
		repo: string,
		showRemoteBranches: boolean,
		showRemoteHeads: boolean,
		hiddenRefs: ReadonlyArray<string>
	) {
		let args = ["show-ref"];
		if (!showRemoteBranches) args.push("--heads", "--tags");
		args.push("-d", "--head");

		return this.spawnGit(args, repo, stdout => {
			let refData: GitRefData = { head: null, heads: [], tags: [], remotes: [] };
			let lines = stdout.split(EOL_REGEX);
			for (let i = 0; i < lines.length - 1; i++) {
				let line = lines[i].split(" ");
				if (line.length < 2) continue;

				let hash = line.shift()!;
				let ref = line.join(" ");

				if (ref.startsWith("refs/heads/")) {
					refData.heads.push({ hash: hash, name: ref.substring(11) });
				} else if (ref.startsWith("refs/tags/")) {
					let annotated = ref.endsWith("^{}");
					refData.tags.push({
						hash: hash,
						name: annotated ? ref.substring(10, ref.length - 3) : ref.substring(10),
						annotated: annotated,
					});
				} else if (ref.startsWith("refs/remotes/")) {
					if (!hiddenRefs.includes(ref) && (showRemoteHeads || !ref.endsWith("/HEAD"))) {
						refData.remotes.push({ hash: hash, name: ref.substring(13) });
					}
				} else if (ref === "HEAD") {
					refData.head = hash;
				}
			}
			return refData;
		});
	}

	/**
	 * Get all of the remotes that contain the specified commit hash.
	 * @param repo The path of the repository.
	 * @param commitHash The commit hash to test.
	 * @param knownRemotes The list of known remotes to check for.
	 * @returns A promise resolving to a list of remote names.
	 */
	private getRemotesContainingCommit(repo: string, commitHash: string, knownRemotes: string[]) {
		return this.spawnGit(
			["branch", "-r", "--no-color", "--contains=" + commitHash],
			repo,
			stdout => {
				// Get the names of all known remote branches that contain commitHash
				const branchNames = stdout
					.split(EOL_REGEX)
					.filter(line => line.length > 2)
					.map(line => line.substring(2).split(" -> ")[0])
					.filter(branchName => !INVALID_BRANCH_REGEXP.test(branchName));

				// Get all the remotes that are the prefix of at least one remote branch name
				return knownRemotes.filter(knownRemote => {
					const knownRemotePrefix = knownRemote + "/";
					return branchNames.some(branchName => branchName.startsWith(knownRemotePrefix));
				});
			}
		);
	}

	/**
	 * Get the stashes in a repository.
	 * @param repo The path of the repository.
	 * @returns An array of stashes.
	 */
	private getStashes(repo: string) {
		return this.spawnGit(
			["reflog", "--format=" + this.getGitFormats(repo).stash, "refs/stash", "--"],
			repo,
			stdout => {
				let lines = stdout.split(RECORD_EOL_REGEX);
				let stashes: GitStash[] = [];
				for (let i = 0; i < lines.length - 1; i++) {
					let line = lines[i].split(GIT_LOG_SEPARATOR);
					if (line.length !== 7 || line[1] === "") continue;
					let parentHashes = line[1].split(" ");
					stashes.push({
						hash: line[0],
						baseHash: parentHashes[0],
						untrackedFilesHash: parentHashes.length === 3 ? parentHashes[2] : null,
						selector: line[2],
						author: line[3],
						email: line[4],
						date: parseInt(line[5]),
						message: line[6],
					});
				}
				return stashes;
			}
		).catch(() => <GitStash[]>[]);
	}

	/**
	 * Get the names of the remotes of a repository.
	 * @param repo The path of the repository.
	 * @returns An array of remote names.
	 */
	private getRemotes(repo: string) {
		return this.spawnGit(["remote"], repo, stdout => {
			let lines = stdout.split(EOL_REGEX);
			lines.pop();
			return lines;
		});
	}

	private getRemoteFetchSpecs(repo: string): Promise<RemoteFetchSpecs> {
		return this.spawnGit(
			["config", "-z", "--get-regexp", "^remote\\..*\\.fetch$"],
			repo,
			stdout => {
				const specs: RemoteFetchSpecs = new Map();
				for (const record of stdout.split("\0")) {
					const newline = record.indexOf("\n");
					if (newline < 0) continue;
					const remote = record.slice(7, newline - 6);
					const values = specs.get(remote) ?? [];
					values.push(record.slice(newline + 1));
					specs.set(remote, values);
				}
				return specs;
			}
		).catch(() => new Map());
	}

	private getHiddenRemoteRefs(
		repo: string,
		specs: RemoteFetchSpecs,
		hideRemotes: readonly string[]
	): Promise<string[]> {
		return this.spawnGit(
			["for-each-ref", "--format=%(refname)", "refs/remotes/"],
			repo,
			stdout =>
				stdout.split(EOL_REGEX).filter(ref => isHiddenRemoteRef(ref, specs, hideRemotes))
		).catch(() => []);
	}

	public async checkRemoteTrackingBranch(
		repo: string,
		ref: string | undefined,
		remote: string,
		branch: string
	): Promise<ErrorInfo> {
		if (ref === undefined) return null;
		const source = getRemoteBranchSource(ref, await this.getRemoteFetchSpecs(repo));
		return source?.remote === remote && source.branch === branch
			? null
			: vscode.l10n.t(
					"The remote branch mapping changed or is ambiguous. Refresh the graph and select the branch again."
				);
	}

	/**
	 * Get the signature of a signed tag.
	 * @param repo The path of the repository.
	 * @param ref The reference identifying the tag.
	 * @returns A Promise resolving to the signature.
	 */
	private getTagSignature(repo: string, ref: string): Promise<GitSignature> {
		return this._spawnGit(
			["verify-tag", "--raw", ref],
			repo,
			(stdout, stderr) => stderr || stdout.toString(),
			true
		)
			.then(output => {
				const records = output
					.split(EOL_REGEX)
					.filter(line => line.startsWith("[GNUPG:] "))
					.map(line => line.split(" "));

				let signature: Writeable<GitSignature> | null = null,
					trustLevel: string | null = null,
					parsingDetails: GpgStatusCodeParsingDetails | undefined;
				for (let i = 0; i < records.length; i++) {
					parsingDetails = GPG_STATUS_CODE_PARSING_DETAILS[records[i][1]];
					if (parsingDetails) {
						if (signature !== null) {
							throw new Error(
								vscode.l10n.t(
									"Multiple Signatures Exist: As Git currently doesn't support them, nor does Easy Graph (for consistency)."
								)
							);
						} else {
							signature = {
								status: parsingDetails.status,
								key: records[i][2],
								signer: parsingDetails.uid ? records[i].slice(3).join(" ") : "", // When parsingDetails.uid === TRUE, the signer is the rest of the record (so join the remaining arguments)
							};
						}
					} else if (records[i][1].startsWith("TRUST_")) {
						trustLevel = records[i][1];
					}
				}

				if (
					signature !== null &&
					signature.status === GitSignatureStatus.GoodAndValid &&
					(trustLevel === "TRUST_UNDEFINED" || trustLevel === "TRUST_NEVER")
				) {
					signature.status = GitSignatureStatus.GoodWithUnknownValidity;
				}

				if (signature !== null) {
					return signature;
				} else {
					throw new Error(vscode.l10n.t("No Signature could be parsed."));
				}
			})
			.catch(() => ({ status: GitSignatureStatus.CannotBeChecked, key: "", signer: "" }));
	}

	/**
	 * Get the number of uncommitted changes in a repository.
	 * @param repo The path of the repository.
	 * @returns The number of uncommitted changes.
	 */
	private getUncommittedChanges(repo: string) {
		return this.spawnGit(
			["status", ...getUntrackedFilesArgs(repo), "--porcelain"],
			repo,
			stdout => {
				const lines = stdout.split(EOL_REGEX);
				return {
					count: lines.length > 1 ? lines.length - 1 : 0,
					untrackedDirs: lines
						.filter(line => line.startsWith("?? ") && line.endsWith("/"))
						.map(line => line.substring(3)),
				};
			}
		).then(async result => {
			// Nested worktrees are reported as untracked directories, but aren't changes of this repository
			const nestedWorktrees = await this.getNestedWorktrees(repo, result.untrackedDirs);
			return result.count - nestedWorktrees.length;
		});
	}

	/**
	 * Get which of the untracked directories of a repository are worktrees nested inside it.
	 * @param repo The path of the repository.
	 * @param untrackedDirs The untracked directories reported by `git status` (relative paths ending with "/").
	 * @returns The untracked directories that are nested worktrees.
	 */
	private getNestedWorktrees(
		repo: string,
		untrackedDirs: ReadonlyArray<string>
	): Promise<string[]> {
		if (untrackedDirs.length === 0) return Promise.resolve([]);
		return this.spawnGit(["worktree", "list", "--porcelain"], repo, stdout => {
			const repoFolder = pathWithTrailingSlash(repo),
				worktrees: string[] = [];
			stdout.split(EOL_REGEX).forEach(line => {
				if (!line.startsWith("worktree ")) return;
				const worktree = getPathFromStr(line.substring(9));
				if (worktree.startsWith(repoFolder))
					worktrees.push(worktree.substring(repoFolder.length) + "/");
			});
			return untrackedDirs.filter(dir => worktrees.includes(dir));
		}).catch(() => []);
	}

	/**
	 * Get the Git directories of a repository (the repository's own Git directory, and the common Git directory shared by worktrees). For submodules and worktrees these are outside of the repository.
	 * @param repo The path of the repository.
	 * @returns The absolute paths of the Git directories.
	 */
	public getGitDirs(repo: string): Promise<string[]> {
		return this.spawnGit(["rev-parse", "--git-dir", "--git-common-dir"], repo, stdout => {
			const dirs: string[] = [];
			stdout.split(EOL_REGEX).forEach(line => {
				if (line.trim() === "") return;
				const dir = getPathFromStr(path.resolve(repo, line.trim()));
				if (!dirs.includes(dir)) dirs.push(dir);
			});
			return dirs;
		}).catch(() => []);
	}

	public getIndexPath(repo: string): Promise<string> {
		return this.spawnGit(["rev-parse", "--git-path", "index"], repo, stdout =>
			path.resolve(repo, stdout.replace(/\r?\n$/, ""))
		);
	}

	/**
	 * Get the untracked and deleted files that are not staged or committed.
	 * @param repo The path of the repository.
	 * @returns The untracked and deleted files.
	 */
	private getStatus(repo: string) {
		return this.spawnGit(
			["status", "-s", ...getUntrackedFilesArgs(repo), "--porcelain", "-z"],
			repo,
			stdout => {
				let output = stdout.split("\0"),
					i = 0;
				let status: GitStatusFiles = { deleted: [], untracked: [] };
				let path = "",
					c1 = "",
					c2 = "";
				while (i < output.length && output[i] !== "") {
					if (output[i].length < 4) break;
					path = output[i].substring(3);
					c1 = output[i].substring(0, 1);
					c2 = output[i].substring(1, 2);
					if (c1 === "D" || c2 === "D") status.deleted.push(path);
					else if (c1 === "?" || c2 === "?") status.untracked.push(path);

					if (c1 === "R" || c2 === "R" || c1 === "C" || c2 === "C") {
						// Renames or copies
						i += 2;
					} else {
						i += 1;
					}
				}
				return status;
			}
		).then(async status => {
			// Nested worktrees are reported as untracked directories, but aren't changes of this repository
			const nestedWorktrees = await this.getNestedWorktrees(
				repo,
				status.untracked.filter(file => file.endsWith("/"))
			);
			if (nestedWorktrees.length > 0) {
				status.untracked = status.untracked.filter(file => !nestedWorktrees.includes(file));
			}
			return status;
		});
	}

	/* Private Utils */

	/**
	 * Run an action, after creating a backup of a revision if enabled (see `backupBeforeDangerousAction`). When backups are disabled,
	 * the action is run immediately.
	 * @param repo The path of the repository.
	 * @param rev The revision to back up.
	 * @param action The name of the action.
	 * @param run A callback that runs the action.
	 * @returns The result of the action.
	 */
	private withBackup<T>(
		repo: string,
		rev: string,
		action: string,
		run: () => Promise<T>
	): Promise<T> {
		return getConfig().backupBeforeDangerousActions
			? this.backupBeforeDangerousAction(repo, rev, action).then(run)
			: run();
	}

	/**
	 * Create a backup reference (`refs/easy-graph/backup/<timestamp>-<action>-<name>`) of a revision before a dangerous action
	 * (e.g. reset, rebase, drop, squash, force push or delete), if enabled by the `easy-graph.repository.backupBeforeDangerousActions`
	 * Extension Setting. Failures are only logged, they don't prevent the action.
	 * @param repo The path of the repository.
	 * @param rev The revision to back up (e.g. `HEAD`, or the name of the branch that will be changed).
	 * @param action The name of the action.
	 */
	private async backupBeforeDangerousAction(repo: string, rev: string, action: string) {
		if (!getConfig().backupBeforeDangerousActions) return;
		const hash = await this.resolveCommit(repo, rev);
		if (hash === null) return;

		let name = rev.replace(/^refs\/(heads|remotes)\//, "");
		if (rev === "HEAD") {
			name =
				(await this.spawnGit(["symbolic-ref", "--short", "-q", "HEAD"], repo, stdout =>
					stdout.trim()
				).catch(() => "")) || "HEAD";
		}
		const ref =
			BACKUP_REF_PREFIX +
			getRefTimestamp(new Date()) +
			"-" +
			action +
			(toRefNameComponent(name) !== "" ? "-" + toRefNameComponent(name) : "");
		const error = await this.runGitCommand(["update-ref", ref, hash], repo);
		if (error === null) {
			this.logger.log(
				"Created the backup " +
					ref +
					" (" +
					hash +
					") of " +
					name +
					' before the action "' +
					action +
					'".'
			);
		} else {
			this.logger.logError("Unable to create the backup " + ref + ": " + error);
		}
	}

	/**
	 * Check if there are staged changes that resulted from a squash merge, and if so, commit them.
	 * @param repo The path of the repository.
	 * @param obj The object being squash merged into the current branch.
	 * @param actionOn Is the merge on a branch, remote-tracking branch or commit.
	 * @param squashMessageFormat The format to be used in the commit message of the squash.
	 * @param commitOptions The options of `git commit` (see `getCommitOptions`).
	 * @returns The ErrorInfo from the executed command.
	 */
	private async checkSquashIndex(repo: string): Promise<ErrorInfo> {
		try {
			return (await this.areStagedChanges(repo))
				? vscode.l10n.t(
						"The index already contains changes. Commit or unstage them before squashing."
					)
				: null;
		} catch (error) {
			return String(error);
		}
	}

	private commitSquashIfStagedChangesExist(
		repo: string,
		obj: string,
		actionOn: MergeActionOn,
		squashMessageFormat: SquashMessageFormat,
		commitOptions: ReadonlyArray<string>,
		displayName: string
	): Promise<ErrorInfo> {
		return this.areStagedChanges(repo)
			.then(changes => {
				if (changes) {
					const args = ["commit", ...commitOptions];
					if (squashMessageFormat === SquashMessageFormat.Default) {
						args.push(
							"-m",
							"Merge " + actionOn.toLowerCase() + " '" + displayName + "'"
						);
					} else if (
						squashMessageFormat === SquashMessageFormat.BranchAndCommitSubjects
					) {
						// A squash merge doesn't move HEAD, so HEAD..obj are the commits that were squashed
						return this.spawnGit(
							[
								"-c",
								"log.showSignature=false",
								"log",
								"--format=* %s",
								"HEAD.." + obj,
								"--",
							],
							repo,
							stdout => stdout.trim()
						)
							.catch(() => "")
							.then(subjects => {
								args.push(
									"-m",
									"Merge " +
										actionOn.toLowerCase() +
										" '" +
										displayName +
										"'" +
										(subjects !== "" ? "\n\n" + subjects : "")
								);
								return this.runGitCommand(args, repo);
							});
					} else {
						args.push("--no-edit");
					}
					return this.runGitCommand(args, repo);
				} else {
					return null;
				}
			})
			.catch(String);
	}

	/**
	 * Get the diff between two revisions.
	 * @param repo The path of the repository.
	 * @param fromHash The revision the diff is from.
	 * @param toHash The revision the diff is to.
	 * @param arg Sets the data reported from the diff.
	 * @param filter The types of file changes to retrieve.
	 * @returns The diff output.
	 */
	private execDiff(
		repo: string,
		fromHash: string,
		toHash: string,
		arg: "--numstat" | "--name-status",
		filter: string
	) {
		let args: string[];
		if (fromHash === toHash) {
			args = [
				"diff-tree",
				arg,
				"-r",
				"--root",
				"--find-renames",
				"--diff-filter=" + filter,
				"-z",
				fromHash,
			];
		} else {
			args = ["diff", arg, "--find-renames", "--diff-filter=" + filter, "-z", fromHash];
			if (toHash !== "") args.push(toHash);
		}

		return this.spawnGit(args, repo, stdout => {
			let lines = stdout.split("\0");
			if (fromHash === toHash) lines.shift();
			return lines;
		});
	}

	/**
	 * Run a Git command (typically for a Git Graph View action).
	 * @param args The arguments to pass to Git.
	 * @param repo The repository to run the command in.
	 * @returns The returned ErrorInfo (suitable for being sent to the Git Graph View).
	 */
	private runGitCommand(
		args: string[],
		repo: string,
		onSuccess?: (stdout: string) => void,
		env?: NodeJS.ProcessEnv
	): Promise<ErrorInfo> {
		return this._spawnGit(
			args,
			repo,
			(stdout, stderr) => {
				const output = stdout.toString();
				this.logGitCommandOutput(output + stderr);
				if (onSuccess) onSuccess(output);
				return null;
			},
			false,
			undefined,
			env
		).catch((errorMessage: string) => {
			this.logGitCommandOutput(errorMessage);
			return addCredentialHelperHint(String(errorMessage));
		});
	}

	/**
	 * Write the output of a Git command (e.g. messages from hooks) to the Output Channel, if enabled by the `easy-graph.logGitCommandOutput` Extension Setting.
	 * @param output The output of the Git command.
	 */
	private logGitCommandOutput(output: string) {
		const trimmedOutput = output.trim();
		if (trimmedOutput !== "" && getConfig().logGitCommandOutput) {
			this.logger.log(redactRemoteUrls(trimmedOutput));
		}
	}

	/**
	 * Run a Git command (typically a mutation) with additional environment variables.
	 * @param args The arguments to pass to Git.
	 * @param repo The repository to run the command in.
	 * @param env The additional environment variables.
	 * @returns The returned ErrorInfo (suitable for being sent to the Git Graph View).
	 */
	private runGitCommandWithEnv(
		args: string[],
		repo: string,
		env: { [name: string]: string }
	): Promise<ErrorInfo> {
		return this.runGitCommand(args, repo, undefined, env);
	}

	/**
	 * Spawn Git, with the return value resolved from `stdout` as a string.
	 * @param args The arguments to pass to Git.
	 * @param repo The repository to run the command in.
	 * @param resolveValue A callback invoked to resolve the data from `stdout`.
	 */
	private spawnGit<T>(
		args: string[],
		repo: string,
		resolveValue: { (stdout: string): T },
		env?: NodeJS.ProcessEnv
	) {
		return this._spawnGit(
			args,
			repo,
			stdout => resolveValue(stdout.toString()),
			false,
			undefined,
			env
		);
	}

	/**
	 * Spawn Git, with the return value resolved from `stdout` as a buffer.
	 * @param args The arguments to pass to Git.
	 * @param repo The repository to run the command in.
	 * @param resolveValue A callback invoked to resolve the data from `stdout` and `stderr`.
	 * @param ignoreExitCode Ignore the exit code returned by Git (default: `FALSE`).
	 * @param timeout The maximum time in milliseconds Git may run for, after which it's terminated and the command fails (default: 120000 ms).
	 */
	private async _spawnGit<T>(
		args: string[],
		repo: string,
		resolveValue: { (stdout: Buffer, stderr: string): T },
		ignoreExitCode = false,
		timeout = 120000,
		env?: NodeJS.ProcessEnv
	): Promise<T> {
		if (this.gitExecutable === null) throw UNABLE_TO_FIND_GIT_MSG;

		try {
			const output = resolveSpawnOutput(
				cp.spawn(this.gitExecutable.path, args, {
					cwd: repo,
					env: getGitProcessEnvironment({ ...this.askpassEnv, ...env }),
					timeout: timeout,
				})
			);
			this.logger.logCmd("git", args);
			const [status, stdout, stderr] = await output;
			if (status.code !== 0 && !ignoreExitCode)
				throw getErrorMessage(status.error, stdout, stderr);
			return resolveValue(stdout, stderr);
		} catch (error) {
			throw redactRemoteUrls(error instanceof Error ? error.message : String(error));
		}
	}
}

type RemoteFetchSpecs = Map<string, string[]>;

function matchRefspecPattern(pattern: string, ref: string): string | null {
	const star = pattern.indexOf("*");
	if (star === -1) return pattern === ref ? "" : null;
	const prefix = pattern.slice(0, star),
		suffix = pattern.slice(star + 1);
	return ref.length >= prefix.length + suffix.length &&
		ref.startsWith(prefix) &&
		ref.endsWith(suffix)
		? ref.slice(prefix.length, ref.length - suffix.length)
		: null;
}

export function getRemoteBranchSource(
	ref: string,
	specs?: RemoteFetchSpecs
): { remote: string; branch: string } | null {
	if (!ref.startsWith("refs/remotes/") || specs === undefined) return null;
	let match: { remote: string; source: string } | null = null;
	for (const [remote, values] of specs) {
		const excluded = values.filter(value => value.startsWith("^")).map(value => value.slice(1));
		for (const value of values) {
			if (value.startsWith("^")) continue;
			const [source, dest] = value.replace(/^\+/, "").split(":");
			if (!dest) continue;
			const wildcard = matchRefspecPattern(dest, ref);
			if (wildcard === null) continue;
			const sourceRef = source.replace("*", () => wildcard);
			if (excluded.some(pattern => matchRefspecPattern(pattern, sourceRef) !== null))
				continue;
			if (match !== null && (match.remote !== remote || match.source !== sourceRef))
				return null;
			match = { remote: remote, source: sourceRef };
		}
	}
	return match !== null && match.source.startsWith("refs/heads/")
		? { remote: match.remote, branch: match.source.slice(11) }
		: null;
}

function remoteTrackingLabel(name: string, source: ReturnType<typeof getRemoteBranchSource>) {
	if (source === null) return { name: name, remote: null };
	return name === source.remote + "/" + source.branch
		? { name: name, remote: source.remote }
		: { name: name, ...source };
}

function isHiddenRemoteRef(ref: string, specs: RemoteFetchSpecs, hideRemotes: readonly string[]) {
	const source = getRemoteBranchSource(ref, specs);
	return source !== null && hideRemotes.includes(source.remote);
}

async function gitStateExists(filePath: string): Promise<boolean> {
	try {
		await fs.promises.stat(filePath);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") return false;
		throw error;
	}
}

/**
 * Parse the output of a diff `--name-status` command.
 * @param output The diff output (split by NUL characters).
 * @returns An array of `--name-status` records.
 */
function parseDiffNameStatus(output: string[]) {
	let records: DiffNameStatusRecord[] = [],
		i = 0;
	while (i < output.length && output[i] !== "") {
		// A type change (e.g. a file replaced by a symbolic link) is displayed as a modification
		let type = <GitFileStatus>(output[i][0] === "T" ? GitFileStatus.Modified : output[i][0]);
		if (
			type === GitFileStatus.Added ||
			type === GitFileStatus.Deleted ||
			type === GitFileStatus.Modified
		) {
			// Add, Modify, or Delete
			let p = getPathFromStr(output[i + 1]);
			records.push({ type: type, oldFilePath: p, newFilePath: p });
			i += 2;
		} else if (type === GitFileStatus.Renamed) {
			// Rename
			records.push({
				type: type,
				oldFilePath: getPathFromStr(output[i + 1]),
				newFilePath: getPathFromStr(output[i + 2]),
			});
			i += 3;
		} else {
			break;
		}
	}
	return records;
}

/**
 * Parse the output of a diff `--numstat` command.
 * @param output The diff output (split by NUL characters).
 * @returns An array of `--numstat` records.
 */
function parseDiffNumStat(output: string[]) {
	const records: DiffNumStatRecord[] = [];
	for (let i = 0; i < output.length; i++) {
		const row = output[i];
		const firstTab = row.indexOf("\t"),
			secondTab = row.indexOf("\t", firstTab + 1);
		if (firstTab < 0 || secondTab < 0) continue;

		const added = row.slice(0, firstTab),
			deleted = row.slice(firstTab + 1, secondTab);
		let filePath = row.slice(secondTab + 1);
		if (filePath === "" && i + 2 < output.length) {
			filePath = output[i + 2];
			i += 2;
		}
		if (filePath !== "" && /^\d+$/.test(added) && /^\d+$/.test(deleted)) {
			records.push({
				filePath: getPathFromStr(filePath),
				additions: Number(added),
				deletions: Number(deleted),
			});
		}
	}
	return records;
}

/**
 * Generates the file changes from the diff output and status information.
 * @param nameStatusRecords The `--name-status` records.
 * @param numStatRecords The `--numstat` records.
 * @param status The deleted and untracked files.
 * @returns An array of file changes.
 */
function generateFileChanges(
	nameStatusRecords: DiffNameStatusRecord[],
	numStatRecords: DiffNumStatRecord[],
	status: GitStatusFiles | null
) {
	let fileChanges: Writeable<GitFileChange>[] = [],
		fileLookup: { [file: string]: number } = {},
		i = 0;

	for (i = 0; i < nameStatusRecords.length; i++) {
		fileLookup[nameStatusRecords[i].newFilePath] = fileChanges.length;
		fileChanges.push({
			oldFilePath: nameStatusRecords[i].oldFilePath,
			newFilePath: nameStatusRecords[i].newFilePath,
			type: nameStatusRecords[i].type,
			additions: null,
			deletions: null,
		});
	}

	if (status !== null) {
		let filePath;
		for (i = 0; i < status.deleted.length; i++) {
			filePath = getPathFromStr(status.deleted[i]);
			if (typeof fileLookup[filePath] === "number") {
				fileChanges[fileLookup[filePath]].type = GitFileStatus.Deleted;
			} else {
				fileChanges.push({
					oldFilePath: filePath,
					newFilePath: filePath,
					type: GitFileStatus.Deleted,
					additions: null,
					deletions: null,
				});
			}
		}
		for (i = 0; i < status.untracked.length; i++) {
			filePath = getPathFromStr(status.untracked[i]);
			fileChanges.push({
				oldFilePath: filePath,
				newFilePath: filePath,
				type: GitFileStatus.Untracked,
				additions: null,
				deletions: null,
			});
		}
	}

	for (i = 0; i < numStatRecords.length; i++) {
		if (typeof fileLookup[numStatRecords[i].filePath] === "number") {
			fileChanges[fileLookup[numStatRecords[i].filePath]].additions =
				numStatRecords[i].additions;
			fileChanges[fileLookup[numStatRecords[i].filePath]].deletions =
				numStatRecords[i].deletions;
		}
	}

	return fileChanges;
}

/**
 * Get the specified config value from a set of key-value config pairs.
 * @param configs A set key-value pairs of Git configuration records.
 * @param key The key of the desired config.
 * @returns The value for `key` if it exists, otherwise NULL.
 */
function getConfigValue(configs: GitConfigSet, key: string) {
	return typeof configs[key] !== "undefined" ? configs[key] : null;
}

/**
 * Produce a suitable error message from a spawned Git command that terminated with an erroneous status code.
 * @param error An error generated by JavaScript (optional).
 * @param stdoutBuffer A buffer containing the data outputted to `stdout`.
 * @param stderr A string containing the data outputted to `stderr`.
 * @returns A suitable error message.
 */
function getErrorMessage(error: Error | null, stdoutBuffer: Buffer, stderr: string) {
	let stdout = stdoutBuffer.toString(),
		lines: string[];
	if (stdout !== "" || stderr !== "") {
		lines = (stderr + stdout).trimEnd().split(EOL_REGEX);
	} else if (error) {
		lines = error.message.split(EOL_REGEX);
	} else {
		lines = [];
	}
	return redactRemoteUrls(lines.join("\n"));
}

/**
 * Remove trailing blank lines from an array of lines.
 * @param lines The array of lines.
 * @returns The same array.
 */
function removeTrailingBlankLines(lines: string[]) {
	while (lines.length > 0 && lines[lines.length - 1] === "") {
		lines.pop();
	}
	return lines;
}

/**
 * Get all the unique strings from an array of strings.
 * @param items The array of strings with duplicates.
 * @returns An array of unique strings.
 */
function unique(items: ReadonlyArray<string>) {
	const uniqueItems: { [item: string]: true } = {};
	items.forEach(item => (uniqueItems[item] = true));
	return Object.keys(uniqueItems);
}

/**
 * Get the `--untracked-files` argument of `git status`, when `status.showUntrackedFiles` is overridden in `easy-graph.builtin`.
 * @param repo The path of the repository.
 * @returns The arguments, none when it follows the Git config.
 */
function getUntrackedFilesArgs(repo: string) {
	const mode = getConfig(repo).builtin["status.showUntrackedFiles"];
	return mode === null ? [] : ["--untracked-files=" + mode];
}

/**
 * Parse a Git config boolean.
 * @param value The value of the Git config key, or undefined if it isn't set.
 * @returns The boolean, or NULL if it isn't set or isn't a boolean.
 */
function parseGitBoolean(value: string | undefined) {
	if (typeof value === "undefined") return null;
	const normalised = value.trim().toLowerCase();
	if (
		normalised === "" ||
		normalised === "true" ||
		normalised === "yes" ||
		normalised === "on" ||
		normalised === "1"
	)
		return true;
	if (normalised === "false" || normalised === "no" || normalised === "off" || normalised === "0")
		return false;
	return null;
}

/**
 * Parse the Git config `merge.ff` or `pull.ff`.
 * @param value The value of the Git config key, or undefined if it isn't set.
 * @returns TRUE, FALSE or 'only', or NULL if it isn't set or is invalid.
 */
function parseGitFastForward(value: string | undefined): boolean | "only" | null {
	return typeof value !== "undefined" && value.trim().toLowerCase() === "only"
		? "only"
		: parseGitBoolean(value);
}

/**
 * Get the arguments that sign or don't sign the commits created by a Git command, when `commit.gpgSign` is overridden in `easy-graph.builtin`.
 * @param repo The path of the repository.
 * @returns The arguments, none when signing follows the Git config.
 */
function getSignArgs(repo: string) {
	const sign = getConfig(repo).builtin["commit.gpgSign"];
	return sign === null ? [] : [sign ? "-S" : "--no-gpg-sign"];
}

/**
 * Get the options of a `git commit` created by Easy Graph on behalf of another command (e.g. the commit of a squash merge).
 * @param repo The path of the repository.
 * @param skipHooks Skip the `pre-commit` and `commit-msg` hooks (`--no-verify`).
 * @returns The options.
 */
function getCommitOptions(repo: string, skipHooks: boolean) {
	return getSignArgs(repo).concat(skipHooks ? ["--no-verify"] : []);
}

/**
 * Get the git log arguments that only keep the commits referenced by a branch, tag or other ref.
 * @param tagsAreLoaded Are the tags part of the loaded history. If not, tags are excluded from the decorations, otherwise a hidden
 * tag would keep a commit that has no visible reference.
 * @returns The git log arguments.
 */
function getSimplifyByDecorationArgs(tagsAreLoaded: boolean) {
	return tagsAreLoaded
		? ["--simplify-by-decoration"]
		: ["--simplify-by-decoration", "--decorate-refs-exclude=refs/tags/"];
}

/**
 * Split custom git log arguments into individual arguments, like a shell does (whitespace separated, with '' and "" quoting).
 * @param text The custom git log arguments.
 * @returns The arguments.
 */
export function parseCustomLogArgs(text: string) {
	const args: string[] = [];
	let current = "",
		inArg = false,
		quote: string | null = null;
	for (const char of text) {
		if (quote !== null) {
			if (char === quote) {
				quote = null;
			} else {
				current += char;
			}
		} else if (char === '"' || char === "'") {
			quote = char;
			inArg = true;
		} else if (/\s/.test(char)) {
			if (inArg) {
				args.push(current);
				current = "";
				inArg = false;
			}
		} else {
			current += char;
			inArg = true;
		}
	}
	if (inArg) args.push(current);
	return args;
}

/**
 * Validate custom git log arguments.
 * @param text The custom git log arguments.
 * @returns NULL => The arguments are valid, otherwise the error message.
 */
export function validateCustomLogArgs(text: string): ErrorInfo {
	const blocked = parseCustomLogArgs(text).filter(arg => {
		if (/^-\d+$/.test(arg)) return true; // e.g. "-10" (--max-count)
		const option = arg.startsWith("--") ? arg.split("=")[0] : arg.substring(0, 2);
		return BLOCKED_CUSTOM_LOG_ARGS.includes(option);
	});
	if (blocked.length && /^zh(?:-|$)/i.test(vscode.env.language)) {
		return (
			"不支持以下 git log 参数：" + blocked.join("、") + "。请在仓库设置的日志参数中移除。"
		);
	}
	return blocked.length > 0
		? "The custom git log argument" +
				(blocked.length > 1 ? "s" : "") +
				" " +
				blocked.map(arg => '"' + arg + '"').join(", ") +
				(blocked.length > 1 ? " are" : " is") +
				" not supported by Easy Graph. Remove " +
				(blocked.length > 1 ? "them" : "it") +
				" in the Repository Settings (Custom Log Arguments)."
		: null;
}

/**
 * Parse the commit records output by `git log` with the log format.
 * @param stdout The output of git log.
 * @returns The commit records.
 */
function parseCommitRecords(stdout: string) {
	const lines = stdout.split(RECORD_EOL_REGEX);
	const commits: GitCommitRecord[] = [];
	for (let i = 0; i < lines.length - 1; i++) {
		const line = lines[i].split(GIT_LOG_SEPARATOR);
		if (line.length !== 6) break;
		commits.push({
			hash: line[0],
			parents: line[1] !== "" ? line[1].split(" ") : [],
			author: line[2],
			email: line[3],
			date: parseInt(line[4]),
			message: line[5].replace(/\r/g, " "),
		});
	}
	return commits;
}

/**
 * Parse the dangling commits output by `git fsck` (lines of the form "dangling commit <hash>", other dangling objects are ignored).
 * @param stdout The output of git fsck.
 * @returns The hashes of the dangling commits.
 */
function parseDanglingCommits(stdout: string) {
	const hashes: string[] = [];
	stdout.split(EOL_REGEX).forEach(line => {
		const match = line.match(/^dangling commit ([0-9a-f]{40,64})$/);
		if (match !== null) hashes.push(match[1]);
	});
	return hashes;
}

/**
 * Does a commit look like it was created by `git stash`: a merge commit (of the base commit, the index commit, and optionally the
 * untracked files commit) with a stash subject.
 * @param commit The commit.
 * @returns TRUE => The commit is a stash.
 */
function isStashCommit(commit: GitCommitRecord) {
	return commit.parents.length >= 2 && STASH_SUBJECT_REGEXP.test(commit.message);
}

/**
 * Select the dangling commits to load, so that there are at most `limit` unreachable commits. The newest tips are selected first, a tip whose
 * unreachable ancestors would exceed the limit is skipped. Tips that are stashes (except those still in the stash list) are dropped stashes,
 * their base commit is loaded instead, and they're inserted like the other stashes.
 * @param danglingCommits The dangling commits of the repository.
 * @param stashes The stashes in the stash list of the repository.
 * @param limit The maximum number of unreachable commits.
 * @returns The selected dangling commits.
 */
export function selectDanglingCommits(
	danglingCommits: DanglingCommits,
	stashes: ReadonlyArray<GitStash>,
	limit: number
): DanglingCommitSelection {
	const unreachable = danglingCommits.unreachable,
		stashHashes = new Set(stashes.map(stash => stash.hash));
	const revisions: string[] = [],
		hashes = new Set<string>(),
		droppedStashes: GitStash[] = [];
	let numCommits = 0;
	danglingCommits.tips.forEach(tip => {
		if (stashHashes.has(tip.hash)) return;
		const isStash = isStashCommit(tip),
			revision = isStash ? tip.parents[0] : tip.hash;
		if (!isStash && typeof unreachable[revision] === "undefined") return;

		// The unreachable commits that the revision loads, which haven't been selected yet
		const commits: string[] = [],
			stack = [revision],
			visited = new Set<string>();
		while (stack.length > 0) {
			const hash = stack.pop()!;
			if (visited.has(hash) || hashes.has(hash) || typeof unreachable[hash] === "undefined")
				continue;
			visited.add(hash);
			commits.push(hash);
			stack.push(...unreachable[hash]);
		}
		if (numCommits + commits.length > limit) return;

		numCommits += commits.length;
		commits.forEach(hash => hashes.add(hash));
		revisions.push(revision);
		if (isStash) {
			hashes.add(tip.hash);
			droppedStashes.push({
				hash: tip.hash,
				baseHash: tip.parents[0],
				untrackedFilesHash: tip.parents.length === 3 ? tip.parents[2] : null,
				selector: tip.hash,
				author: tip.author,
				email: tip.email,
				date: tip.date,
				message: tip.message,
			});
		}
	});
	return {
		revisions: unique(revisions),
		hashes: hashes,
		numCommits: numCommits,
		stashes: droppedStashes,
	};
}

/**
 * Limit the commits loaded by git log to the maximum number of commits. The dangling commits don't count, they have a separate limit.
 * @param commits The commits.
 * @param maxCommits The maximum number of commits.
 * @param dangling The hashes of the dangling commits, or NULL if none were loaded.
 * @returns The commits within the limit, and whether more commits are available.
 */
function limitCommits<T extends GitCommitRecord>(
	commits: T[],
	maxCommits: number,
	dangling: ReadonlySet<string> | null
) {
	let numCommits = 0;
	for (let i = 0; i < commits.length; i++) {
		if (dangling !== null && dangling.has(commits[i].hash)) continue;
		numCommits++;
		if (numCommits > maxCommits)
			return { commits: commits.slice(0, i), moreCommitsAvailable: true };
	}
	return { commits: commits, moreCommitsAvailable: false };
}

/**
 * Remove the merge commits from a list of commits, rewriting the parents of the remaining commits so the graph stays connected.
 * @param commits The commits, in an order where children are listed before their parents (as output by git log).
 * @param keep The hashes of merge commits that should be kept (e.g. those referenced by branches or tags).
 * @returns The commits without merge commits.
 */
export function removeMergeCommits<T extends GitCommitRecord>(
	commits: ReadonlyArray<T>,
	keep: ReadonlySet<string>
): T[] {
	const replacements = new Map<string, string[]>(),
		result: T[] = [];
	for (let i = commits.length - 1; i >= 0; i--) {
		const commit = commits[i];
		const parents = unique(
			commit.parents.flatMap(parent => replacements.get(parent) ?? [parent])
		);
		if (commit.parents.length > 1 && !keep.has(commit.hash)) {
			replacements.set(commit.hash, parents);
		} else {
			result.push(
				parents.length === commit.parents.length &&
					parents.every((parent, j) => parent === commit.parents[j])
					? commit
					: { ...commit, parents: parents }
			);
		}
	}
	return result.reverse();
}

/**
 * Convert a Cygwin path (e.g. `/cygdrive/c/repo`, returned by a Cygwin Git) to a Windows path (e.g. `c:/repo`), so it can be compared
 * with the paths used by Visual Studio Code. Paths are only converted on Windows.
 * @param p The path returned by Git.
 * @returns The converted path.
 */
export function convertCygwinPath(p: string) {
	const match = process.platform === "win32" ? p.match(/^\/cygdrive\/([a-zA-Z])(\/.*)?$/) : null;
	return match !== null ? match[1].toLowerCase() + ":" + (match[2] || "/") : p;
}

/**
 * Append a hint about configuring a Git credential helper to an error message caused by an HTTPS authentication failure.
 * @param errorMessage The error message.
 * @returns The error message, with the hint if applicable.
 */
export function addCredentialHelperHint(errorMessage: string) {
	return HTTPS_AUTH_FAILURE_REGEXP.test(errorMessage)
		? errorMessage +
				"\n\n" +
				vscode.l10n.t(
					'Hint: Git was unable to authenticate with the remote. If it uses an HTTPS URL, configure a Git credential helper so that your credentials can be provided and stored (e.g. "git config --global credential.helper manager" for Git Credential Manager, "osxkeychain" on macOS, or "store"), or use an SSH URL for the remote.'
				)
		: errorMessage;
}

/**
 * Get a timestamp suitable for use in the name of a reference, e.g. `20240131-235959-123`.
 * @param date The date.
 * @returns The timestamp.
 */
function getRefTimestamp(date: Date) {
	const pad = (n: number, length: number = 2) => n.toString().padStart(length, "0");
	return (
		date.getFullYear() +
		pad(date.getMonth() + 1) +
		pad(date.getDate()) +
		"-" +
		pad(date.getHours()) +
		pad(date.getMinutes()) +
		pad(date.getSeconds()) +
		"-" +
		pad(date.getMilliseconds(), 3)
	);
}

/**
 * Convert a string into a component that is valid within the name of a reference.
 * @param value The string.
 * @returns The reference name component.
 */
function toRefNameComponent(value: string) {
	return value
		.replace(/[^A-Za-z0-9._-]+/g, "-")
		.replace(/\.{2,}/g, ".")
		.replace(/^[.-]+|[.-]+$/g, "")
		.replace(/\.lock$/, "");
}

/**
 * Quote a string as a single argument for the POSIX shell that Git uses to run editor commands (also on Windows).
 * @param value The string to quote.
 * @returns The quoted string.
 */
function rebaseTargetRef(obj: string, actionOn: RebaseActionOn): string {
	return actionOn === RebaseActionOn.Branch && !obj.startsWith("refs/heads/")
		? "refs/heads/" + obj
		: obj;
}

export function checkedRebaseTodoEditor(
	git: string,
	preview: RebaseTodoPreview,
	entries: readonly RebaseTodoEntry[]
): string {
	const expected = shellQuote(preview.commits.join(","));
	const edited = shellQuote(entries.map(({ action, hash }) => action + " " + hash).join(","));
	return (
		"f() ( tmp=\"$1.easy-graph\"; trap 'rm -f \"$tmp\"' 0; trap 'exit 1' HUP INT TERM;" +
		' if [ "$(' +
		shellQuote(getPathFromStr(git)) +
		' rev-parse --verify HEAD)" = ' +
		shellQuote(preview.head) +
		" ] && awk -v expected=" +
		expected +
		" -v edited=" +
		edited +
		" " +
		shellQuote(CHECKED_REBASE_TODO_AWK) +
		' "$1" > "$tmp" && mv "$tmp" "$1"; then exit 0; fi;' +
		' echo "Easy Graph: Git generated a different rebase todo or topology. Reopen the preview or use Git’s terminal editor." >&2; exit 1; ); f'
	);
}

function shellQuote(value: string) {
	return "'" + value.replace(/'/g, "'\\''") + "'";
}

/**
 * Write content to a new file in a private temporary directory.
 * @param fileName The name of the file.
 * @param content The content of the file.
 * @returns The path of the file.
 */
function writeTempFile(fileName: string, content: string) {
	const filePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "easy-graph-")), fileName);
	fs.writeFileSync(filePath, content);
	return filePath;
}

/**
 * Remove a file created by `writeTempFile`, along with its temporary directory.
 * @param filePath The path of the file.
 */
function removeTempFile(filePath: string) {
	try {
		fs.unlinkSync(filePath);
		fs.rmdirSync(path.dirname(filePath));
	} catch {}
}

/**
 * Build a `GIT_SEQUENCE_EDITOR` command that changes the action of specific commits in the todo list of an interactive rebase from
 * `pick` to another action. The todo list abbreviates hashes (to a length that depends on `core.abbrev`) and may abbreviate `pick` to
 * `p` (`rebase.abbreviateCommands`), so a line matches when its hash is a prefix of one of the full hashes. The editor fails (aborting
 * the rebase before it changes anything) unless every commit was found.
 * @param action The new action (e.g. `drop` or `reword`).
 * @param hashes The full hashes of the commits.
 * @returns The command.
 */
export function rebaseTodoActionEditor(action: "drop" | "reword", hashes: ReadonlyArray<string>) {
	const program = [
		'BEGIN { n = split(hashes, list, ",") }',
		'($1 == "pick" || $1 == "p") && length($2) >= 4 {',
		"for (i = 1; i <= n; i++) if (index(list[i], $2) == 1) { found[i] = 1; $0 = action substr($0, length($1) + 1); break }",
		"}",
		"{ print }",
		"END { for (i = 1; i <= n; i++) if (!(i in found)) exit 1 }",
	].join(" ");
	// The hashes are validated as hexadecimal, and the program contains no single quotes, so both can be passed to the shell as they are
	return (
		"f() { awk -v action=" +
		action +
		" -v hashes=" +
		hashes.filter(hash => FULL_COMMIT_HASH_REGEXP.test(hash)).join(",") +
		" '" +
		program +
		'\' "$1" > "$1.easy-graph" && mv "$1.easy-graph" "$1"; }; f'
	);
}

/* Types */

interface DiffNameStatusRecord {
	type: GitFileStatus;
	oldFilePath: string;
	newFilePath: string;
}

interface DiffNumStatRecord {
	filePath: string;
	additions: number;
	deletions: number;
}

interface GitBranchData {
	branches: string[];
	head: string | null;
	error: ErrorInfo;
}

interface GitCommitRecord {
	hash: string;
	parents: string[];
	author: string;
	email: string;
	date: number;
	message: string;
}

/**
 * The dangling commits of a repository (see DataSource.getDanglingCommits).
 */
export interface DanglingCommits {
	readonly tips: ReadonlyArray<GitCommitRecord>; // The commits that no other object references (those output by git fsck), newest first
	readonly unreachable: { readonly [hash: string]: ReadonlyArray<string> }; // The parents of each commit that isn't reachable from any reference or HEAD
}

/**
 * The dangling commits loaded with the Dangling scope (see selectDanglingCommits).
 */
interface DanglingCommitSelection {
	readonly revisions: ReadonlyArray<string>; // The revisions added to git log
	readonly hashes: ReadonlySet<string>; // The unreachable commits that the revisions load, and the dropped stashes
	readonly numCommits: number; // The number of unreachable commits that the revisions load
	readonly stashes: ReadonlyArray<GitStash>; // The dropped stashes
}

interface GitCommitData {
	commits: GitCommit[];
	head: string | null;
	tags: string[];
	moreCommitsAvailable: boolean;
	error: ErrorInfo;
	pathFilterActive: boolean;
}

export interface GitCommitDetailsData {
	commitDetails: GitCommitDetails | null;
	error: ErrorInfo;
}

interface GitCommitComparisonData {
	fileChanges: GitFileChange[];
	error: ErrorInfo;
}

type GitConfigSet = { [key: string]: string };

interface GitRef {
	hash: string;
	name: string;
}

interface GitRefTag extends GitRef {
	annotated: boolean;
}

interface GitRefData {
	head: string | null;
	heads: GitRef[];
	tags: GitRefTag[];
	remotes: GitRef[];
}

interface GitRepoInfo extends GitBranchData {
	remotes: string[];
	stashes: GitStash[];
	builtin: GitBuiltinState;
}

interface GitCommandFormats {
	readonly commitDetails: string;
	readonly log: string;
	readonly stash: string;
}

interface GitRepoConfigData {
	config: GitRepoConfig | null;
	error: ErrorInfo;
}

interface GitStatusFiles {
	deleted: string[];
	untracked: string[];
}

interface GitTagDetailsData {
	details: GitTagDetails | null;
	error: ErrorInfo;
}

interface GpgStatusCodeParsingDetails {
	readonly status: GitSignatureStatus;
	readonly uid: boolean;
}
