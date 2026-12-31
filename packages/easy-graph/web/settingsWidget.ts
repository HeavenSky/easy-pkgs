interface SettingsWidgetState {
	readonly currentRepo: string | null;
	readonly scrollTop: number;
}

/**
 * Implements the Git Graph View's Settings Widget.
 */
class SettingsWidget {
	private readonly view: GitGraphView;

	private currentRepo: string | null = null;
	private repo: Readonly<GG.GitRepoState> | null = null;
	private config: Readonly<GG.GitRepoConfig> | null = null;
	private loading: boolean = false;
	private scrollTop: number = 0;

	private readonly widgetElem: HTMLElement;
	private readonly contentsElem: HTMLElement;
	private readonly loadingElem: HTMLElement;

	/**
	 * Construct a new SettingsWidget instance.
	 * @param view The Git Graph View that the SettingsWidget is for.
	 * @returns The SettingsWidget instance.
	 */
	constructor(view: GitGraphView) {
		this.view = view;

		this.widgetElem = document.createElement("div");
		this.widgetElem.id = "settingsWidget";
		this.widgetElem.innerHTML = `<h2>${ui("Repository Settings", "仓库设置")}</h2><div id="settingsContent"></div><div id="settingsLoading"></div><div id="settingsClose"></div>`;
		document.body.appendChild(this.widgetElem);

		observeElemScroll(
			"settingsWidget",
			this.scrollTop,
			scrollTop => {
				this.scrollTop = scrollTop;
			},
			() => {
				if (this.currentRepo !== null) {
					this.view.saveState();
				}
			}
		);

		this.contentsElem = document.getElementById("settingsContent")!;
		this.loadingElem = document.getElementById("settingsLoading")!;

		const settingsClose = document.getElementById("settingsClose")!;
		settingsClose.innerHTML = SVG_ICONS.close;
		settingsClose.addEventListener("click", () => this.close());
	}

	/**
	 * Show the Settings Widget.
	 * @param currentRepo The repository that is currently loaded in the view.
	 * @param isInitialLoad Is this the initial load of the Setting Widget, or is it being shown when restoring a previous state.
	 * @param scrollTop The scrollTop the Settings Widget should initially be set to.
	 */
	public show(currentRepo: string, isInitialLoad: boolean = true, scrollTop: number = 0) {
		if (this.currentRepo !== null) return;
		this.currentRepo = currentRepo;
		this.scrollTop = scrollTop;
		alterClass(this.widgetElem, CLASS_TRANSITION, isInitialLoad);
		this.widgetElem.classList.add(CLASS_ACTIVE);
		this.view.saveState();
		this.refresh();
		if (isInitialLoad) {
			this.view.requestLoadConfig();
		}
	}

	/**
	 * Refresh the Settings Widget after an action affecting it's content has completed.
	 */
	public refresh() {
		if (this.currentRepo === null) return;
		this.repo = this.view.getRepoState(this.currentRepo);
		this.config = this.view.getRepoConfig();
		this.loading = this.view.isConfigLoading();
		this.render();
	}

	/**
	 * Close the Settings Widget, sliding it up out of view.
	 */
	public close() {
		if (this.currentRepo === null) return;
		this.currentRepo = null;
		this.repo = null;
		this.config = null;
		this.loading = false;
		this.widgetElem.classList.add(CLASS_TRANSITION);
		this.widgetElem.classList.remove(CLASS_ACTIVE);
		this.widgetElem.classList.remove(CLASS_LOADING);
		this.contentsElem.innerHTML = "";
		this.loadingElem.innerHTML = "";
		this.view.saveState();
	}

	/* State */

	/**
	 * Get the current state of the Settings Widget.
	 */
	public getState(): SettingsWidgetState {
		return { currentRepo: this.currentRepo, scrollTop: this.scrollTop };
	}

	/**
	 * Restore the Settings Widget to an existing state.
	 * @param state The previous Settings Widget state.
	 */
	public restoreState(state: SettingsWidgetState) {
		if (state.currentRepo === null) return;
		this.show(state.currentRepo, false, state.scrollTop);
	}

	/**
	 * Is the Settings Widget currently visible.
	 * @returns TRUE => The Settings Widget is visible, FALSE => The Settings Widget is not visible
	 */
	public isVisible() {
		return this.currentRepo !== null;
	}

	/* Render Methods */

	/**
	 * Render the Settings Widget.
	 */
	private render() {
		if (this.currentRepo !== null && this.repo !== null) {
			const escapedRepoName = escapeHtml(this.repo.name || getRepoName(this.currentRepo));

			const initialBranchesLocallyConfigured =
				this.repo.onRepoLoadShowCheckedOutBranch !== GG.BooleanOverride.Default ||
				this.repo.onRepoLoadShowSpecificBranches !== null;
			const initialBranches: string[] = [];
			if (getOnRepoLoadShowCheckedOutBranch(this.repo.onRepoLoadShowCheckedOutBranch)) {
				initialBranches.push(ui("Checked Out", "当前分支"));
			}
			const branchOptions = this.view.getBranchOptions();
			getOnRepoLoadShowSpecificBranches(this.repo.onRepoLoadShowSpecificBranches).forEach(
				branch => {
					const option = branchOptions.find(option => option.value === branch);
					if (option) {
						initialBranches.push(option.name);
					}
				}
			);
			const initialBranchesStr =
				initialBranches.length > 0
					? escapeHtml(formatCommaSeparatedList(initialBranches))
					: ui("Show All", "全部");
			const hiddenBranchesStr =
				this.repo.excludeBranches.length > 0
					? escapeHtml(
							formatCommaSeparatedList(
								this.repo.excludeBranches.map(branch =>
									branch.startsWith("remotes/") ? branch.substring(8) : branch
								)
							)
						)
					: ui("None", "无");
			const customLogArgsStr =
				this.repo.customLogArgs !== ""
					? escapeHtml(this.repo.customLogArgs)
					: ui("None", "无");

			let html =
				`<div class="settingsSection general"><h3>${ui("General", "常规")}</h3>` +
				"<table>" +
				`<tr class="lineAbove"><td class="left">${ui("Name:", "名称：")}</td><td class="leftWithEllipsis" title="` +
				escapedRepoName +
				(this.repo.name === null
					? ui(" (Default Name from the File System)", "（默认目录名）")
					: "") +
				'">' +
				escapedRepoName +
				`</td><td class="btns right"><div id="editRepoName" title="${ui("Edit Name", "编辑名称")}` +
				ELLIPSIS +
				'">' +
				SVG_ICONS.pencil +
				"</div>" +
				(this.repo.name !== null
					? ` <div id="deleteRepoName" title="${ui("Delete Name", "删除名称")}` +
						ELLIPSIS +
						'">' +
						SVG_ICONS.close +
						"</div>"
					: "") +
				"</td></tr>" +
				`<tr class="lineAbove lineBelow"><td class="left">${ui("Initial Branches:", "初始分支：")}</td><td class="leftWithEllipsis" title="` +
				initialBranchesStr +
				" (" +
				(initialBranchesLocallyConfigured ? ui("Local", "本地") : ui("Global", "全局")) +
				')">' +
				initialBranchesStr +
				`</td><td class="btns right"><div id="editInitialBranches" title="${ui("Edit Initial Branches", "编辑初始分支")}` +
				ELLIPSIS +
				'">' +
				SVG_ICONS.pencil +
				"</div>" +
				(initialBranchesLocallyConfigured
					? ` <div id="clearInitialBranches" title="${ui("Clear Initial Branches", "清空初始分支")}` +
						ELLIPSIS +
						'">' +
						SVG_ICONS.close +
						"</div>"
					: "") +
				"</td></tr>" +
				`<tr class="lineBelow"><td class="left">${ui("Hidden Branches:", "隐藏分支：")}</td><td class="leftWithEllipsis" title="${ui("Branches hidden when showing all branches (hide a branch from its context menu): ", "显示全部分支时隐藏以下分支，可通过分支右键菜单隐藏：")}` +
				hiddenBranchesStr +
				'">' +
				hiddenBranchesStr +
				'</td><td class="btns right">' +
				(this.repo.excludeBranches.length > 0
					? `<div id="editHiddenBranches" title="${ui("Show Hidden Branches", "显示隐藏分支")}` +
						ELLIPSIS +
						'">' +
						SVG_ICONS.pencil +
						`</div> <div id="clearHiddenBranches" title="${ui("Show All Hidden Branches", "显示所有隐藏分支")}">` +
						SVG_ICONS.close +
						"</div>"
					: "") +
				"</td></tr>" +
				`<tr class="lineBelow"><td class="left">${ui("Custom Log Arguments:", "日志参数：")}</td><td class="leftWithEllipsis" title="${ui("Additional arguments passed to git log when loading the commits: ", "加载提交时传给 git log 的附加参数：")}` +
				customLogArgsStr +
				'">' +
				customLogArgsStr +
				`</td><td class="btns right"><div id="editCustomLogArgs" title="${ui("Edit Custom Log Arguments", "编辑日志参数")}` +
				ELLIPSIS +
				'">' +
				SVG_ICONS.pencil +
				"</div>" +
				(this.repo.customLogArgs !== ""
					? ` <div id="clearCustomLogArgs" title="${ui("Clear Custom Log Arguments", "清空日志参数")}">` +
						SVG_ICONS.close +
						"</div>"
					: "") +
				"</td></tr>" +
				"</table>" +
				`<label id="settingsShowStashes"><input type="checkbox" id="settingsShowStashesCheckbox" tabindex="-1"><span class="customCheckbox"></span>${ui("Show Stashes", "显示贮藏")}</label><br/>` +
				`<label id="settingsShowTags"><input type="checkbox" id="settingsShowTagsCheckbox" tabindex="-1"><span class="customCheckbox"></span>${ui("Show Tags", "显示标签")}</label><br/>` +
				`<label id="settingsHideMergeCommits"><input type="checkbox" id="settingsHideMergeCommitsCheckbox" tabindex="-1"><span class="customCheckbox"></span>${ui("Hide merge commits", "隐藏合并提交")}</label><span class="settingsWidgetInfo" data-tooltip="${ui("Hide the merge commits that aren't referenced by a branch or tag, connecting their children directly to their parents.", "隐藏没有分支或标签指向的合并提交，将子提交直接连接到父提交。")}">` +
				SVG_ICONS.info +
				"</span>" +
				"</div>";

			let userNameSet = false,
				userEmailSet = false;
			if (this.config !== null) {
				html += `<div class="settingsSection centered"><h3>${ui("User Details", "用户信息")}</h3>`;
				const userName = this.config.user.name,
					userEmail = this.config.user.email;
				userNameSet = userName.local !== null || userName.global !== null;
				userEmailSet = userEmail.local !== null || userEmail.global !== null;
				if (userNameSet || userEmailSet) {
					const escapedUserName = escapeHtml(
						userName.local ?? userName.global ?? ui("Not Set", "未设置")
					);
					const escapedUserEmail = escapeHtml(
						userEmail.local ?? userEmail.global ?? ui("Not Set", "未设置")
					);
					html +=
						"<table>" +
						`<tr><td class="left">${ui("User Name:", "用户名：")}</td><td class="leftWithEllipsis" title="` +
						escapedUserName +
						(userNameSet
							? " (" +
								(userName.local !== null
									? ui("Local", "本地")
									: ui("Global", "全局")) +
								")"
							: "") +
						'">' +
						escapedUserName +
						"</td></tr>" +
						`<tr><td class="left">${ui("User Email:", "邮箱：")}</td><td class="leftWithEllipsis" title="` +
						escapedUserEmail +
						(userEmailSet
							? " (" +
								(userEmail.local !== null
									? ui("Local", "本地")
									: ui("Global", "全局")) +
								")"
							: "") +
						'">' +
						escapedUserEmail +
						"</td></tr>" +
						"</table>" +
						'<div class="settingsSectionButtons"><div id="editUserDetails" class="editBtn">' +
						SVG_ICONS.pencil +
						`${ui("Edit", "编辑")}</div><div id="removeUserDetails" class="removeBtn">` +
						SVG_ICONS.close +
						`${ui("Remove", "移除")}</div></div>`;
				} else {
					html +=
						`<span>${ui("User Details (such as name and email) are used by Git to record the Author and Committer of commit objects.", "Git 使用姓名和邮箱记录提交的作者和提交者。")}</span>` +
						'<div class="settingsSectionButtons"><div id="editUserDetails" class="addBtn">' +
						SVG_ICONS.plus +
						`${ui("Add User Details", "添加用户信息")}</div></div>`;
				}
				html += "</div>";

				html += `<div class="settingsSection"><h3>${ui("Remote Configuration", "远程配置")}</h3><table><tr><th>${ui("Remote", "远程")}</th><th>${ui("URL", "地址")}</th><th>${ui("Type", "类型")}</th><th>${ui("Action", "操作")}</th></tr>`;
				if (this.config.remotes.length > 0) {
					const hideRemotes = this.repo.hideRemotes;
					this.config.remotes.forEach((remote, i) => {
						const hidden = hideRemotes.includes(remote.name);
						const fetchUrl = escapeHtml(remote.url || ui("Not Set", "未设置")),
							pushUrl = escapeHtml(
								remote.pushUrl || remote.url || ui("Not Set", "未设置")
							);
						html +=
							'<tr class="lineAbove">' +
							'<td class="left" rowspan="2"><span class="hideRemoteBtn" data-index="' +
							i +
							`" title="${ui("Click to ", "点击")}` +
							(hidden ? ui("show", "显示") : ui("hide", "隐藏")) +
							`${ui(" branches of this remote.", "此远程的分支。")}">` +
							(hidden ? SVG_ICONS.eyeClosed : SVG_ICONS.eyeOpen) +
							"</span>" +
							escapeHtml(remote.name) +
							"</td>" +
							`<td class="leftWithEllipsis" title="${ui("Fetch URL: ", "获取地址：")}` +
							fetchUrl +
							'">' +
							fetchUrl +
							`</td><td>${ui("Fetch", "获取")}</td>` +
							'<td class="btns remoteBtns" rowspan="2" data-index="' +
							i +
							`"><div class="fetchRemote" title="${ui("Fetch from Remote", "从远程获取")}` +
							ELLIPSIS +
							'">' +
							SVG_ICONS.download +
							`</div> <div class="pruneRemote" title="${ui("Prune Remote", "清理远程跟踪引用")}` +
							ELLIPSIS +
							'">' +
							SVG_ICONS.branch +
							`</div><br><div class="editRemote" title="${ui("Edit Remote", "编辑远程")}` +
							ELLIPSIS +
							'">' +
							SVG_ICONS.pencil +
							`</div> <div class="deleteRemote" title="${ui("Delete Remote", "删除远程")}` +
							ELLIPSIS +
							'">' +
							SVG_ICONS.close +
							"</div></td>" +
							`</tr><tr><td class="leftWithEllipsis" title="${ui("Push URL: ", "推送地址：")}` +
							pushUrl +
							'">' +
							pushUrl +
							`</td><td>${ui("Push", "推送")}</td></tr>`;
					});
				} else {
					html += `<tr class="lineAbove"><td colspan="4">${ui("There are no remotes configured for this repository.", "此仓库尚未配置远程。")}</td></tr>`;
				}
				html +=
					'</table><div class="settingsSectionButtons lineAbove"><div id="settingsAddRemote" class="addBtn">' +
					SVG_ICONS.plus +
					`${ui("Add Remote", "添加远程")}</div></div></div>`;
			}

			html += `<div class="settingsSection centered"><h3>${ui("Issue Linking", "议题链接")}</h3>`;
			const issueLinkingRules = this.getIssueLinkingRules();
			if (issueLinkingRules.length > 0) {
				// Multiple Issue Linking rules are supported, each one can be edited or removed
				html +=
					"<table>" +
					issueLinkingRules
						.map((rule, i) => {
							const escapedIssue = escapeHtml(rule.issue),
								escapedUrl = escapeHtml(rule.url);
							return (
								"<tr" +
								(i > 0 ? ' class="lineAbove"' : "") +
								`><td class="left">${ui("Issue Regex:", "议题正则：")}</td><td class="leftWithEllipsis" title="` +
								escapedIssue +
								'">' +
								escapedIssue +
								'</td><td class="btns right" rowspan="2"><div class="editIssueLinkingRule" data-index="' +
								i +
								`" title="${ui("Edit Rule", "编辑规则")}` +
								ELLIPSIS +
								'">' +
								SVG_ICONS.pencil +
								'</div> <div class="removeIssueLinkingRule" data-index="' +
								i +
								`" title="${ui("Remove Rule", "移除规则")}` +
								ELLIPSIS +
								'">' +
								SVG_ICONS.close +
								"</div></td></tr>" +
								`<tr><td class="left">${ui("Issue URL:", "议题地址：")}</td><td class="leftWithEllipsis" title="` +
								escapedUrl +
								'">' +
								escapedUrl +
								"</td></tr>"
							);
						})
						.join("") +
					"</table>" +
					'<div class="settingsSectionButtons"><div id="editIssueLinking" class="addBtn">' +
					SVG_ICONS.plus +
					`${ui("Add Rule", "添加规则")}</div><div id="removeIssueLinking" class="removeBtn">` +
					SVG_ICONS.close +
					(issueLinkingRules.length > 1
						? ui("Remove All", "全部移除")
						: ui("Remove", "移除")) +
					"</div></div>";
			} else {
				html +=
					`<span>${ui("Issue Linking converts issue numbers in commit &amp; tag messages into hyperlinks, that open the issue in your issue tracking system. If a branch's name contains an issue number, the issue can be viewed via the branch's context menu.", "将提交说明和标签消息中的议题编号转为链接。分支名包含议题编号时，可通过右键菜单打开议题。")}</span>` +
					'<div class="settingsSectionButtons"><div id="editIssueLinking" class="addBtn">' +
					SVG_ICONS.plus +
					`${ui("Add Issue Linking", "添加议题链接")}</div></div>`;
			}
			html += "</div>";

			if (this.config !== null) {
				html += `<div class="settingsSection centered"><h3>${ui("Pull Request Creation", "创建拉取请求")}</h3>`;
				const pullRequestConfig = this.repo.pullRequestConfig;
				if (pullRequestConfig !== null) {
					const provider = escapeHtml(
						(pullRequestConfig.provider === GG.PullRequestProvider.Bitbucket
							? "Bitbucket"
							: pullRequestConfig.provider === GG.PullRequestProvider.Custom
								? pullRequestConfig.custom.name
								: pullRequestConfig.provider === GG.PullRequestProvider.GitHub
									? "GitHub"
									: "GitLab") +
							" (" +
							pullRequestConfig.hostRootUrl +
							")"
					);
					const source = escapeHtml(
						pullRequestConfig.sourceOwner +
							"/" +
							pullRequestConfig.sourceRepo +
							" (" +
							pullRequestConfig.sourceRemote +
							")"
					);
					const destination = escapeHtml(
						pullRequestConfig.destOwner +
							"/" +
							pullRequestConfig.destRepo +
							(pullRequestConfig.destRemote !== null
								? " (" + pullRequestConfig.destRemote + ")"
								: "")
					);
					const destinationBranch = escapeHtml(pullRequestConfig.destBranch);
					html +=
						`<table><tr><td class="left">${ui("Provider:", "平台：")}</td><td class="leftWithEllipsis" title="` +
						provider +
						'">' +
						provider +
						"</td></tr>" +
						`<tr><td class="left">${ui("Source Repo:", "源仓库：")}</td><td class="leftWithEllipsis" title="` +
						source +
						'">' +
						source +
						"</td></tr>" +
						`<tr><td class="left">${ui("Destination Repo:", "目标仓库：")}</td><td class="leftWithEllipsis" title="` +
						destination +
						'">' +
						destination +
						"</td></tr>" +
						`<tr><td class="left">${ui("Destination Branch:", "目标分支：")}</td><td class="leftWithEllipsis" title="` +
						destinationBranch +
						'">' +
						destinationBranch +
						"</td></tr></table>" +
						'<div class="settingsSectionButtons"><div id="editPullRequestIntegration" class="editBtn">' +
						SVG_ICONS.pencil +
						`${ui("Edit", "编辑")}</div><div id="removePullRequestIntegration" class="removeBtn">` +
						SVG_ICONS.close +
						`${ui("Remove", "移除")}</div></div>`;
				} else {
					html +=
						`<span>${ui("Pull Request Creation automates the opening and pre-filling of a Pull Request form, directly from a branch's context menu.", "从分支右键菜单打开并自动填写拉取请求表单。")}</span>` +
						'<div class="settingsSectionButtons"><div id="editPullRequestIntegration" class="addBtn">' +
						SVG_ICONS.plus +
						`${ui('Configure "Pull Request Creation" Integration', "配置拉取请求")}</div></div>`;
				}
				html += "</div>";
			}

			html +=
				`<div class="settingsSection"><h3>${ui("Easy Graph Configuration", "扩展配置")}</h3><div class="settingsSectionButtons">` +
				'<div id="openExtensionSettings">' +
				SVG_ICONS.gear +
				`${ui("Open Easy Graph Extension Settings", "打开 Easy Graph 设置")}</div><br/>` +
				'<div id="exportRepositoryConfig">' +
				SVG_ICONS.package +
				`${ui("Export Repository Configuration", "导出仓库配置")}</div>` +
				"</div></div>";

			this.contentsElem.innerHTML = html;

			document.getElementById("editRepoName")!.addEventListener("click", () => {
				if (this.currentRepo === null || this.repo === null) return;
				dialog.showForm(
					ui("Specify a Name for this Repository:", "设置仓库名称："),
					[
						{
							type: DialogInputType.Text,
							name: ui("Name", "名称"),
							default: this.repo.name || "",
							placeholder: getRepoName(this.currentRepo),
						},
					],
					ui("Save Name", "保存名称"),
					values => {
						if (this.currentRepo === null) return;
						this.view.saveRepoStateValue(
							this.currentRepo,
							"name",
							<string>values[0] || null
						);
						this.view.renderRepoDropdownOptions();
						this.render();
					},
					null
				);
			});

			if (this.repo.name !== null) {
				document.getElementById("deleteRepoName")!.addEventListener("click", () => {
					if (this.currentRepo === null || this.repo === null || this.repo.name === null)
						return;
					dialog.showConfirmation(
						`${ui("Are you sure you want to delete the manually configured name ", "确认删除自定义名称")}<b><i>` +
							escapeHtml(this.repo.name) +
							`</i></b>${ui(" for this repository, and use the default name from the File System ", "，改用默认目录名")}<b><i>` +
							escapeHtml(getRepoName(this.currentRepo)) +
							"</i></b>?",
						ui("Yes, delete", "确认删除"),
						() => {
							if (this.currentRepo === null) return;
							this.view.saveRepoStateValue(this.currentRepo, "name", null);
							this.view.renderRepoDropdownOptions();
							this.render();
						},
						null
					);
				});
			}

			document.getElementById("editInitialBranches")!.addEventListener("click", () => {
				if (this.repo === null) return;
				const showCheckedOutBranch = getOnRepoLoadShowCheckedOutBranch(
					this.repo.onRepoLoadShowCheckedOutBranch
				);
				const showSpecificBranches = getOnRepoLoadShowSpecificBranches(
					this.repo.onRepoLoadShowSpecificBranches
				);
				dialog.showForm(
					`<b>${ui("Configure Initial Branches", "初始分支")}</b><p style="margin:6px 0;">${ui("Configure the branches that are initially shown when this repository is loaded in the Easy Graph View.", "选择打开仓库时要显示的分支。")}</p><p style="font-size:12px; margin:6px 0 0 0;">${ui('Note: When "Checked Out Branch" is Disabled, and no "Specific Branches" are selected, all branches will be shown.', "未启用当前分支且未指定其他分支时，显示全部分支。")}</p>`,
					[
						{
							type: DialogInputType.Checkbox,
							name: ui("Checked Out Branch", "当前分支"),
							value: showCheckedOutBranch,
						},
						{
							type: DialogInputType.Select,
							name: ui("Specific Branches", "指定分支"),
							options: this.view.getBranchOptions(),
							defaults: showSpecificBranches,
							multiple: true,
						},
					],
					ui("Save Configuration", "保存配置"),
					values => {
						if (this.currentRepo === null) return;
						if (
							showCheckedOutBranch !== values[0] ||
							!arraysStrictlyEqualIgnoringOrder(
								showSpecificBranches,
								<string[]>values[1]
							)
						) {
							this.view.saveRepoStateValue(
								this.currentRepo,
								"onRepoLoadShowCheckedOutBranch",
								values[0] ? GG.BooleanOverride.Enabled : GG.BooleanOverride.Disabled
							);
							this.view.saveRepoStateValue(
								this.currentRepo,
								"onRepoLoadShowSpecificBranches",
								<string[]>values[1]
							);
							this.render();
						}
					},
					null,
					ui("Cancel", "取消"),
					null,
					false
				);
			});

			if (initialBranchesLocallyConfigured) {
				document.getElementById("clearInitialBranches")!.addEventListener("click", () => {
					dialog.showConfirmation(
						ui(
							"Are you sure you want to clear the branches that are initially shown when this repository is loaded in the Easy Graph View?",
							"确认清空此仓库的初始分支设置？"
						),
						ui("Yes, clear", "确认清空"),
						() => {
							if (this.currentRepo === null) return;
							this.view.saveRepoStateValue(
								this.currentRepo,
								"onRepoLoadShowCheckedOutBranch",
								GG.BooleanOverride.Default
							);
							this.view.saveRepoStateValue(
								this.currentRepo,
								"onRepoLoadShowSpecificBranches",
								null
							);
							this.render();
						},
						null
					);
				});
			}

			const showStashesElem = <HTMLInputElement>(
				document.getElementById("settingsShowStashesCheckbox")
			);
			showStashesElem.checked = getShowStashes(this.repo.showStashes);
			showStashesElem.addEventListener("change", () => {
				if (this.currentRepo === null) return;
				const elem = <HTMLInputElement | null>(
					document.getElementById("settingsShowStashesCheckbox")
				);
				if (elem === null) return;
				this.view.saveRepoStateValue(
					this.currentRepo,
					"showStashes",
					elem.checked ? GG.BooleanOverride.Enabled : GG.BooleanOverride.Disabled
				);
				this.view.refresh(true);
			});

			const showTagsElem = <HTMLInputElement>(
				document.getElementById("settingsShowTagsCheckbox")
			);
			showTagsElem.checked = getShowTags(this.repo.showTags);
			showTagsElem.addEventListener("change", () => {
				if (this.currentRepo === null) return;
				const elem = <HTMLInputElement | null>(
					document.getElementById("settingsShowTagsCheckbox")
				);
				if (elem === null) return;
				this.view.saveRepoStateValue(
					this.currentRepo,
					"showTags",
					elem.checked ? GG.BooleanOverride.Enabled : GG.BooleanOverride.Disabled
				);
				this.view.refresh(true);
			});

			const hideMergeCommitsElem = <HTMLInputElement>(
				document.getElementById("settingsHideMergeCommitsCheckbox")
			);
			hideMergeCommitsElem.checked = this.repo.hideMergeCommits;
			hideMergeCommitsElem.addEventListener("change", () => {
				if (this.currentRepo === null) return;
				const elem = <HTMLInputElement | null>(
					document.getElementById("settingsHideMergeCommitsCheckbox")
				);
				if (elem === null) return;
				this.view.saveRepoStateValue(this.currentRepo, "hideMergeCommits", elem.checked);
				this.view.refresh(true);
			});

			if (this.repo.excludeBranches.length > 0) {
				document.getElementById("editHiddenBranches")!.addEventListener("click", () => {
					if (this.repo === null) return;
					const hiddenBranches = this.repo.excludeBranches;
					dialog.showForm(
						`<b>${ui("Hidden Branches", "隐藏分支")}</b><p style="margin:6px 0;">${ui("These branches are hidden when showing all branches. Unselect the branches that should be shown again.", "显示全部分支时将隐藏勾选项。取消勾选即可重新显示。")}</p>`,
						[
							{
								type: DialogInputType.Select,
								name: ui("Hidden Branches", "隐藏分支"),
								options: hiddenBranches.map(branch => ({
									name: branch.startsWith("remotes/")
										? branch.substring(8)
										: branch,
									value: branch,
								})),
								defaults: hiddenBranches,
								multiple: true,
							},
						],
						ui("Save", "保存"),
						values => {
							if (this.currentRepo === null) return;
							this.view.saveRepoStateValue(
								this.currentRepo,
								"excludeBranches",
								<string[]>values[0]
							);
							this.render();
							this.view.refresh(true);
						},
						null
					);
				});
				document.getElementById("clearHiddenBranches")!.addEventListener("click", () => {
					if (this.currentRepo === null) return;
					this.view.saveRepoStateValue(this.currentRepo, "excludeBranches", []);
					this.render();
					this.view.refresh(true);
				});
			}

			document.getElementById("editCustomLogArgs")!.addEventListener("click", () => {
				if (this.repo === null) return;
				dialog.showForm(
					`<b>${ui("Custom Log Arguments", "日志参数")}</b><p style="margin:6px 0;">${ui("Additional arguments passed to ", "加载提交时传给 ")}<code>git log</code>${ui(" when loading the commits of this repository, e.g. ", " 的附加参数，例如 ")}<code>--since=2.weeks</code>${ui(" or ", " 或 ")}<code>--committer=Alice</code>.</p><p style="font-size:12px; margin:6px 0 0 0;">${ui("Revisions (e.g. the range ", "指定版本（例如 ")}<code>v1.0..v2.0</code>${ui(") replace the branches selected in the Branches dropdown. Arguments that change the output format (e.g. ", "）会替代所选分支。不支持改变输出格式的参数（例如 ")}<code>--format</code>, <code>--graph</code>, <code>-n</code>${ui(") aren't supported.", "）。")}</p>`,
					[
						{
							type: DialogInputType.Text,
							name: ui("Arguments", "参数"),
							default: this.repo.customLogArgs,
							placeholder: ui(
								"e.g. --since=2.weeks v1.0..v2.0",
								"例如 --since=2.weeks v1.0..v2.0"
							),
						},
					],
					ui("Save", "保存"),
					values => {
						if (this.currentRepo === null) return;
						this.view.saveRepoStateValue(
							this.currentRepo,
							"customLogArgs",
							(<string>values[0]).trim()
						);
						this.render();
						this.view.refresh(true);
					},
					null
				);
			});

			if (this.repo.customLogArgs !== "") {
				document.getElementById("clearCustomLogArgs")!.addEventListener("click", () => {
					if (this.currentRepo === null) return;
					this.view.saveRepoStateValue(this.currentRepo, "customLogArgs", "");
					this.render();
					this.view.refresh(true);
				});
			}

			if (this.config !== null) {
				document.getElementById("editUserDetails")!.addEventListener("click", () => {
					if (this.config === null) return;
					const userName = this.config.user.name,
						userEmail = this.config.user.email;
					dialog.showForm(
						ui(
							"Set the user name and email used by Git to record the Author and Committer of commit objects:",
							"设置 Git 用于记录作者和提交者的姓名和邮箱："
						),
						[
							{
								type: DialogInputType.Text,
								name: ui("User Name", "用户名"),
								default: userName.local ?? userName.global ?? "",
								placeholder: null,
							},
							{
								type: DialogInputType.Text,
								name: ui("User Email", "邮箱"),
								default: userEmail.local ?? userEmail.global ?? "",
								placeholder: null,
							},
							{
								type: DialogInputType.Checkbox,
								name: ui("Use Globally", "全局使用"),
								value: userName.local === null && userEmail.local === null,
								info: ui(
									'Use the "User Name" and "User Email" globally for all Git repositories (it can be overridden per repository).',
									"设为所有 Git 仓库的默认姓名和邮箱。可在单个仓库中覆盖。"
								),
							},
						],
						ui("Set User Details", "设置用户信息"),
						values => {
							if (this.currentRepo === null) return;
							const useGlobally = <boolean>values[2];
							runAction(
								{
									command: "editUserDetails",
									repo: this.currentRepo,
									name: <string>values[0],
									email: <string>values[1],
									location: useGlobally
										? GG.GitConfigLocation.Global
										: GG.GitConfigLocation.Local,
									deleteLocalName: useGlobally && userName.local !== null,
									deleteLocalEmail: useGlobally && userEmail.local !== null,
								},
								ui("Setting User Details", "正在设置用户信息")
							);
						},
						null
					);
				});

				if (userNameSet || userEmailSet) {
					document.getElementById("removeUserDetails")!.addEventListener("click", () => {
						if (this.config === null) return;
						const userName = this.config.user.name,
							userEmail = this.config.user.email;
						const isGlobal = userName.local === null && userEmail.local === null;
						dialog.showConfirmation(
							`${ui("Are you sure you want to remove the ", "确认移除")}<b>` +
								(isGlobal ? ui("globally", "全局") : ui("locally", "本地")) +
								`${ui(" configured", "配置的")}</b>${ui(" user name and email, which are used by Git to record the Author and Committer of commit objects?", " Git 用户名和邮箱？这会影响作者和提交者信息。")}`,
							ui("Yes, remove", "确认移除"),
							() => {
								if (this.currentRepo === null) return;
								runAction(
									{
										command: "deleteUserDetails",
										repo: this.currentRepo,
										name:
											(isGlobal ? userName.global : userName.local) !== null,
										email:
											(isGlobal ? userEmail.global : userEmail.local) !==
											null,
										location: isGlobal
											? GG.GitConfigLocation.Global
											: GG.GitConfigLocation.Local,
									},
									ui("Removing User Details", "正在移除用户信息")
								);
							},
							null
						);
					});
				}

				const pushUrlPlaceholder = ui(
					"Leave blank to use the Fetch URL",
					"留空则使用获取地址"
				);
				document.getElementById("settingsAddRemote")!.addEventListener("click", () => {
					dialog.showForm(
						ui("Add a new remote to this repository:", "添加远程："),
						[
							{
								type: DialogInputType.Text,
								name: ui("Name", "名称"),
								default: "",
								placeholder: null,
							},
							{
								type: DialogInputType.Text,
								name: ui("Fetch URL", "获取地址"),
								default: "",
								placeholder: null,
							},
							{
								type: DialogInputType.Text,
								name: ui("Push URL", "推送地址"),
								default: "",
								placeholder: pushUrlPlaceholder,
							},
							{
								type: DialogInputType.Checkbox,
								name: ui("Fetch Immediately", "立即获取"),
								value: true,
							},
						],
						ui("Add Remote", "添加远程"),
						values => {
							if (this.currentRepo === null) return;
							runAction(
								{
									command: "addRemote",
									repo: this.currentRepo,
									name: <string>values[0],
									url: <string>values[1],
									pushUrl: <string>values[2] !== "" ? <string>values[2] : null,
									fetch: <boolean>values[3],
								},
								ui("Adding Remote", "正在添加远程")
							);
						},
						{ type: TargetType.Repo }
					);
				});

				addListenerToClass("editRemote", "click", e => {
					const remote = this.getRemoteForBtnEvent(e);
					if (remote === null) return;
					dialog.showForm(
						`${ui("Edit the remote ", "编辑远程")}<b><i>` +
							escapeHtml(remote.name) +
							"</i></b>:",
						[
							{
								type: DialogInputType.Text,
								name: ui("Name", "名称"),
								default: remote.name,
								placeholder: null,
							},
							{
								type: DialogInputType.Text,
								name: ui("Fetch URL", "获取地址"),
								default: remote.url !== null ? remote.url : "",
								placeholder: null,
							},
							{
								type: DialogInputType.Text,
								name: ui("Push URL", "推送地址"),
								default: remote.pushUrl !== null ? remote.pushUrl : "",
								placeholder: pushUrlPlaceholder,
							},
						],
						ui("Save Changes", "保存修改"),
						values => {
							if (this.currentRepo === null) return;
							runAction(
								{
									command: "editRemote",
									repo: this.currentRepo,
									nameOld: remote.name,
									nameNew: <string>values[0],
									urlOld: remote.url,
									urlNew: <string>values[1] !== "" ? <string>values[1] : null,
									pushUrlOld: remote.pushUrl,
									pushUrlNew: <string>values[2] !== "" ? <string>values[2] : null,
								},
								ui("Saving Changes to Remote", "正在保存远程配置")
							);
						},
						{ type: TargetType.Repo }
					);
				});

				addListenerToClass("deleteRemote", "click", e => {
					const remote = this.getRemoteForBtnEvent(e);
					if (remote === null) return;
					dialog.showConfirmation(
						`${ui("Are you sure you want to delete the remote ", "确认删除远程")}<b><i>` +
							escapeHtml(remote.name) +
							"</i></b>?",
						ui("Yes, delete", "确认删除"),
						() => {
							if (this.currentRepo === null) return;
							runAction(
								{
									command: "deleteRemote",
									repo: this.currentRepo,
									name: remote.name,
								},
								ui("Deleting Remote", "正在删除远程")
							);
						},
						{ type: TargetType.Repo }
					);
				});

				addListenerToClass("fetchRemote", "click", e => {
					const remote = this.getRemoteForBtnEvent(e);
					if (remote === null) return;
					dialog.showForm(
						`${ui("Are you sure you want to fetch from the remote ", "确认从远程获取更新：")}<b><i>` +
							escapeHtml(remote.name) +
							"</i></b>?",
						[
							{
								type: DialogInputType.Checkbox,
								name: ui("Prune", "清理"),
								value: this.view.getGitBuiltin().fetchPrune,
								info: ui(
									"Before fetching, remove any remote-tracking references that no longer exist on the remote.",
									"获取前清理远程已不存在的跟踪引用。"
								),
							},
							{
								type: DialogInputType.Checkbox,
								name: ui("Prune Tags", "清理标签"),
								value: this.view.getGitBuiltin().fetchPruneTags,
								info: ui(
									'Before fetching, remove any local tags that no longer exist on the remote. Requires Git >= 2.17.0, and "Prune" to be enabled.',
									"获取前移除远程已不存在的本地标签。需启用“清理”且 Git 不低于 2.17.0。"
								),
							},
						],
						ui("Yes, fetch", "确认获取"),
						values => {
							if (this.currentRepo === null) return;
							runAction(
								{
									command: "fetch",
									repo: this.currentRepo,
									name: remote.name,
									prune: <boolean>values[0],
									pruneTags: <boolean>values[1],
								},
								ui("Fetching from Remote", "正在从远程获取")
							);
						},
						{ type: TargetType.Repo }
					);
				});

				addListenerToClass("pruneRemote", "click", e => {
					const remote = this.getRemoteForBtnEvent(e);
					if (remote === null) return;
					dialog.showConfirmation(
						`${ui("Are you sure you want to prune remote-tracking references that no longer exist on the remote ", "确认清理以下远程已不存在的跟踪引用：")}<b><i>` +
							escapeHtml(remote.name) +
							"</i></b>?",
						ui("Yes, prune", "确认清理"),
						() => {
							if (this.currentRepo === null) return;
							runAction(
								{
									command: "pruneRemote",
									repo: this.currentRepo,
									name: remote.name,
								},
								ui("Pruning Remote", "正在清理远程跟踪引用")
							);
						},
						{ type: TargetType.Repo }
					);
				});

				addListenerToClass("hideRemoteBtn", "click", e => {
					if (this.currentRepo === null || this.repo === null || this.config === null)
						return;
					const source = <HTMLElement>(<Element>e.target).closest(".hideRemoteBtn")!;
					const remote = this.config.remotes[parseInt(source.dataset.index!)].name;
					const hideRemote = !this.repo.hideRemotes.includes(remote);
					source.title =
						ui("Click to ", "点击") +
						(hideRemote ? ui("show", "显示") : ui("hide", "隐藏")) +
						ui(" branches of this remote.", "此远程的分支。");
					source.innerHTML = hideRemote ? SVG_ICONS.eyeClosed : SVG_ICONS.eyeOpen;
					if (hideRemote) {
						this.repo.hideRemotes.push(remote);
					} else {
						this.repo.hideRemotes.splice(this.repo.hideRemotes.indexOf(remote), 1);
					}
					this.view.saveRepoStateValue(
						this.currentRepo,
						"hideRemotes",
						this.repo.hideRemotes
					);
					this.view.refresh(true);
				});
			}

			document.getElementById("editIssueLinking")!.addEventListener("click", () => {
				if (this.repo === null) return;
				this.showIssueLinkingDialog(
					null,
					null,
					this.isIssueLinkingConfiguredGlobally(),
					null
				);
			});

			addListenerToClass("editIssueLinkingRule", "click", e => {
				if (this.repo === null) return;
				const index = parseInt(
					(<HTMLElement>(<Element>e.target).closest(".editIssueLinkingRule")!).dataset
						.index!
				);
				const rule = this.getIssueLinkingRules()[index];
				if (rule) {
					this.showIssueLinkingDialog(
						rule.issue,
						rule.url,
						this.isIssueLinkingConfiguredGlobally(),
						index
					);
				}
			});

			addListenerToClass("removeIssueLinkingRule", "click", e => {
				if (this.repo === null) return;
				const index = parseInt(
					(<HTMLElement>(<Element>e.target).closest(".removeIssueLinkingRule")!).dataset
						.index!
				);
				const rules = this.getIssueLinkingRules();
				if (index >= rules.length) return;
				const global = this.isIssueLinkingConfiguredGlobally();
				dialog.showConfirmation(
					`${ui("Are you sure you want to remove the Issue Linking rule ", "确认移除议题链接规则")}<b><i>` +
						escapeHtml(rules[index].issue) +
						"</i></b>" +
						(global
							? `${ui(" from the ", "（")}<b>${ui("globally configured", "全局配置的")}</b>${ui(" Issue Linking in Easy Graph", "议题链接）")}`
							: ui(" from this repository", "（当前仓库）")) +
						"?",
					ui("Yes, remove", "确认移除"),
					() => {
						rules.splice(index, 1);
						this.setIssueLinkingConfig(
							rules.length === 0 ? null : rules.length === 1 ? rules[0] : rules,
							global
						);
					},
					null
				);
			});

			if (this.repo.issueLinkingConfig !== null || globalState.issueLinkingConfig !== null) {
				document.getElementById("removeIssueLinking")!.addEventListener("click", () => {
					if (this.repo === null) return;
					const locallyConfigured = this.repo.issueLinkingConfig !== null;
					dialog.showConfirmation(
						ui("Are you sure you want to remove ", "确认移除") +
							(locallyConfigured
								? (globalState.issueLinkingConfig !== null
										? `${ui("the ", "")}<b>${ui("locally configured", "本地配置的")}</b> `
										: "") +
									ui("Issue Linking from this repository", "仓库议题链接")
								: `${ui("the ", "")}<b>${ui("globally configured", "全局配置的")}</b>${ui(" Issue Linking in Easy Graph", "议题链接")}`) +
							"?",
						ui("Yes, remove", "确认移除"),
						() => {
							this.setIssueLinkingConfig(null, !locallyConfigured);
						},
						null
					);
				});
			}

			if (this.config !== null) {
				document
					.getElementById("editPullRequestIntegration")!
					.addEventListener("click", () => {
						if (this.repo === null || this.config === null) return;

						if (this.config.remotes.length === 0) {
							dialog.showError(
								ui(
									'Unable to configure the "Pull Request Creation" Integration',
									"无法配置拉取请求"
								),
								ui(
									'The repository must have at least one remote to configure the "Pull Request Creation" Integration. There are no remotes in the current repository.',
									"请先为当前仓库添加至少一个远程。"
								),
								null,
								null
							);
							return;
						}

						let config: GG.DeepWriteable<GG.PullRequestConfig>;
						if (this.repo.pullRequestConfig === null) {
							let originIndex = this.config.remotes.findIndex(
								remote => remote.name === "origin"
							);
							let sourceRemoteUrl =
								this.config.remotes[originIndex > -1 ? originIndex : 0].url;
							let provider: GG.PullRequestProvider;
							if (sourceRemoteUrl !== null) {
								if (
									sourceRemoteUrl.match(/^(https?:\/\/|git@)[^/]*github/) !== null
								) {
									provider = GG.PullRequestProvider.GitHub;
								} else if (
									sourceRemoteUrl.match(/^(https?:\/\/|git@)[^/]*gitlab/) !== null
								) {
									provider = GG.PullRequestProvider.GitLab;
								} else {
									provider = GG.PullRequestProvider.Bitbucket;
								}
							} else {
								provider = GG.PullRequestProvider.Bitbucket;
							}
							config = {
								provider: provider,
								hostRootUrl: "",
								sourceRemote: "",
								sourceOwner: "",
								sourceRepo: "",
								destRemote: "",
								destOwner: "",
								destRepo: "",
								destProjectId: "",
								destBranch: "",
								custom: null,
							};
						} else {
							config = Object.assign({}, this.repo.pullRequestConfig);
						}
						this.showCreatePullRequestIntegrationDialog1(config);
					});

				if (this.repo.pullRequestConfig !== null) {
					document
						.getElementById("removePullRequestIntegration")!
						.addEventListener("click", () => {
							dialog.showConfirmation(
								ui(
									'Are you sure you want to remove the configured "Pull Request Creation" Integration?',
									"确认移除拉取请求配置？"
								),
								ui("Yes, remove", "确认移除"),
								() => {
									this.setPullRequestConfig(null);
								},
								null
							);
						});
				}
			}

			document.getElementById("openExtensionSettings")!.addEventListener("click", () => {
				sendMessage({ command: "openExtensionSettings" });
			});

			document.getElementById("exportRepositoryConfig")!.addEventListener("click", () => {
				dialog.showConfirmation(
					ui(
						"Exporting the Easy Graph Repository Configuration will generate a file that can be committed in this repository. It allows others working in this repository to use the same configuration.",
						"导出的配置文件可以提交到仓库，方便协作者使用相同的配置。"
					),
					ui("Yes, export", "确认导出"),
					() => {
						if (this.currentRepo === null) return;
						runAction(
							{ command: "exportRepoConfig", repo: this.currentRepo },
							ui("Exporting Repository Configuration", "正在导出仓库配置")
						);
					},
					null
				);
			});
		}

		alterClass(this.widgetElem, CLASS_LOADING, this.loading);
		this.loadingElem.innerHTML = this.loading
			? "<span>" + SVG_ICONS.loading + `${ui("Loading ...", "加载中…")}</span>`
			: "";
		this.widgetElem.scrollTop = this.scrollTop;
		this.loadingElem.style.top = this.scrollTop + this.widgetElem.clientHeight / 2 - 12 + "px";
	}

	/* Private Helper Methods */

	/**
	 * Save the issue linking configuration for this repository, and refresh the view so these changes are taken into affect.
	 * @param config The issue linking configuration to save.
	 * @param global Should this configuration be set globally for all repositories, or locally for this specific repository.
	 */
	private getIssueLinkingRules(): GG.IssueLinkingRule[] {
		if (this.repo === null) return [];
		return getIssueLinkingRules(
			this.repo.issueLinkingConfig ||
				<GG.IssueLinkingConfig | null>globalState.issueLinkingConfig
		);
	}

	/**
	 * Is the Issue Linking used by this repository the globally configured one.
	 */
	private isIssueLinkingConfiguredGlobally() {
		return (
			this.repo !== null &&
			this.repo.issueLinkingConfig === null &&
			globalState.issueLinkingConfig !== null
		);
	}

	private setIssueLinkingConfig(config: GG.IssueLinkingConfig | null, global: boolean) {
		if (this.currentRepo === null || this.repo === null) return;

		if (global) {
			if (this.repo.issueLinkingConfig !== null) {
				this.view.saveRepoStateValue(this.currentRepo, "issueLinkingConfig", null);
			}
			updateGlobalViewState("issueLinkingConfig", config);
		} else {
			this.view.saveRepoStateValue(this.currentRepo, "issueLinkingConfig", config);
		}

		this.view.refresh(true);
		this.render();
	}

	/**
	 * Save the pull request configuration for this repository.
	 * @param config The pull request configuration to save.
	 */
	private setPullRequestConfig(config: GG.PullRequestConfig | null) {
		if (this.currentRepo === null) return;
		this.view.saveRepoStateValue(this.currentRepo, "pullRequestConfig", config);
		this.render();
	}

	/**
	 * Show the dialog allowing the user to configure the issue linking for this repository.
	 * @param defaultIssueRegex The default regular expression used to match issue numbers.
	 * @param defaultIssueUrl The default URL for the issue number to be substituted into.
	 * @param defaultUseGlobally The default value for the checkbox determining whether the issue linking configuration should be used globally (for all repositories).
	 * @param editIndex The index of the issue linking rule being edited, or `NULL` when adding a new rule.
	 */
	private showIssueLinkingDialog(
		defaultIssueRegex: string | null,
		defaultIssueUrl: string | null,
		defaultUseGlobally: boolean,
		editIndex: number | null
	) {
		const isEdit = editIndex !== null;
		let html =
			"<b>" +
			(isEdit
				? ui("Edit Issue Linking for", "编辑议题链接")
				: ui("Add Issue Linking to", "添加议题链接")) +
			`${ui(" this Repository", "（当前仓库）")}</b>`;
		// The example uses placeholders, so it can't be mistaken for a working URL when copied as is
		html += `<p style="font-size:12px; margin:6px 0;">${ui("The following example links ", "以下示例将提交说明中的")}<b>#123</b>${ui(" in commit messages to ", "链接到")}<b>https://github.com/&lt;owner&gt;/&lt;repo&gt;/issues/123</b>${ui(" (replace ", "（请将")}<b>&lt;owner&gt;/&lt;repo&gt;</b>${ui(" with your repository):", "替换为你的仓库）：")}</p>`;
		html += `<table style="display:inline-table; width:360px; text-align:left; font-size:12px; margin-bottom:2px;"><tr><td>${ui("Issue Regex:", "议题正则：")}</td><td>#(\\d+)</td></tr><tr><td>${ui("Issue URL:", "议题地址：")}</td><td>https://github.com/&lt;owner&gt;/&lt;repo&gt;/issues/$1</td></tr></tbody></table>`;
		if (!isEdit && this.getIssueLinkingRules().length > 0) {
			html += `<p style="font-size:12px; margin:6px 0;"><i>${ui("The new rule is added after the existing rules. When the matches of multiple rules overlap, the earlier rule is used.", "新规则排在已有规则之后。匹配重叠时，以靠前的规则为准。")}</i></p>`;
		}

		if (
			!isEdit &&
			defaultIssueRegex === null &&
			defaultIssueUrl === null &&
			this.getIssueLinkingRules().length === 0
		) {
			defaultIssueRegex = SettingsWidget.autoDetectIssueRegex(this.view.getCommits());
			if (defaultIssueRegex !== null) {
				html += `<p style="font-size:12px"><i>${ui("The prefilled Issue Regex was detected in commit messages in this repository. Review and/or correct it if necessary.", "预填的正则来自当前仓库的提交说明，请核对后再保存。")}</i></p>`;
			}
		}

		dialog.showForm(
			html,
			[
				{
					type: DialogInputType.Text,
					name: ui("Issue Regex", "议题正则"),
					default: defaultIssueRegex !== null ? defaultIssueRegex : "",
					placeholder: null,
					info: ui(
						'A regular expression that matches your issue numbers, with one or more capturing groups ( ) that will be substituted into the "Issue URL".',
						"使用正则匹配议题编号，至少包含一个捕获组 ( )，供议题地址引用。"
					),
				},
				{
					type: DialogInputType.Text,
					name: ui("Issue URL", "议题地址"),
					default: defaultIssueUrl !== null ? defaultIssueUrl : "",
					placeholder: null,
					info: ui(
						'The issue\'s URL in your issue tracking system, with placeholders ($1, $2, etc.) for the groups captured ( ) in the "Issue Regex".',
						"使用 $1、$2 等占位符引用正则捕获的编号。"
					),
				},
				{
					type: DialogInputType.Checkbox,
					name: ui("Use Globally", "全局使用"),
					value: defaultUseGlobally,
					info: ui(
						'Use the "Issue Regex" and "Issue URL" for all repositories by default (it can be overridden per repository). Note: "Use Globally" is only suitable if identical Issue Linking applies to the majority of your repositories (e.g. when using JIRA or Pivotal Tracker).',
						"默认应用到全部仓库，可在单个仓库覆盖。仅适用于多数仓库共用同一规则的情况，例如使用 JIRA 时。"
					),
				},
			],
			ui("Save", "保存"),
			values => {
				let issueRegex = (<string>values[0]).trim(),
					issueUrl = (<string>values[1]).trim(),
					useGlobally = <boolean>values[2];
				let regExpParseError = null;
				try {
					if (issueRegex.indexOf("(") === -1 || issueRegex.indexOf(")") === -1) {
						regExpParseError = ui(
							"The regular expression does not contain a capturing group ( ).",
							"正则表达式必须包含捕获组 ( )。"
						);
					} else {
						new RegExp(issueRegex, "gu"); // Throws when the regular expression is invalid
					}
				} catch (e) {
					regExpParseError = e instanceof Error ? e.message : String(e);
				}
				if (regExpParseError !== null) {
					dialog.showError(
						ui("Invalid Issue Regex", "议题正则无效"),
						regExpParseError,
						ui("Go Back", "返回"),
						() => {
							this.showIssueLinkingDialog(
								issueRegex,
								issueUrl,
								useGlobally,
								editIndex
							);
						}
					);
				} else if (!/\$([1-9][0-9]*)/.test(issueUrl)) {
					dialog.showError(
						ui("Invalid Issue URL", "议题地址无效"),
						ui(
							"The Issue URL does not contain any placeholders ($1, $2, etc.) for the issue number components captured in the Issue Regex.",
							"地址需包含 $1、$2 等占位符来替换捕获的议题编号。"
						),
						ui("Go Back", "返回"),
						() => {
							this.showIssueLinkingDialog(
								issueRegex,
								issueUrl,
								useGlobally,
								editIndex
							);
						}
					);
				} else {
					const rules = this.getIssueLinkingRules(),
						rule = { issue: issueRegex, url: issueUrl };
					if (editIndex !== null && editIndex < rules.length) {
						rules[editIndex] = rule;
					} else {
						rules.push(rule);
					}
					// A single rule is saved in the original format, so it remains compatible with older versions
					this.setIssueLinkingConfig(rules.length === 1 ? rules[0] : rules, useGlobally);
				}
			},
			null,
			ui("Cancel", "取消"),
			null,
			false
		);
	}

	/**
	 * Show the first dialog for configuring the pull request integration.
	 * @param config The pull request configuration.
	 */
	private showCreatePullRequestIntegrationDialog1(
		config: GG.DeepWriteable<GG.PullRequestConfig>
	) {
		if (this.config === null) return;

		let originIndex = this.config.remotes.findIndex(remote => remote.name === "origin");
		let upstreamIndex = this.config.remotes.findIndex(remote => remote.name === "upstream");
		let sourceRemoteIndex = this.config.remotes.findIndex(
			remote => remote.name === config.sourceRemote
		);
		let destRemoteIndex = this.config.remotes.findIndex(
			remote => remote.name === config.destRemote
		);

		if (config.sourceRemote === "" || sourceRemoteIndex === -1) {
			sourceRemoteIndex = originIndex > -1 ? originIndex : 0;
		}
		if (config.destRemote === "") {
			destRemoteIndex =
				upstreamIndex > -1 ? upstreamIndex : originIndex > -1 ? originIndex : 0;
		}

		let defaultProvider = config.provider.toString();
		let providerOptions = [
			{ name: "Bitbucket", value: GG.PullRequestProvider.Bitbucket.toString() },
			{ name: "GitHub", value: GG.PullRequestProvider.GitHub.toString() },
			{ name: "GitLab", value: GG.PullRequestProvider.GitLab.toString() },
		];
		let providerTemplateLookup: { [name: string]: string } = {};
		initialState.config.customPullRequestProviders.forEach(provider => {
			providerOptions.push({
				name: provider.name,
				value: (providerOptions.length + 1).toString(),
			});
			providerTemplateLookup[provider.name] = provider.templateUrl;
		});
		if (config.provider === GG.PullRequestProvider.Custom) {
			if (!providerOptions.some(provider => provider.name === config.custom.name)) {
				// The existing custom Pull Request provider no longer exists, so add it.
				providerOptions.push({
					name: config.custom.name,
					value: (providerOptions.length + 1).toString(),
				});
				providerTemplateLookup[config.custom.name] = config.custom.templateUrl;
			}
			defaultProvider = providerOptions.find(
				provider => provider.name === config.custom.name
			)!.value;
		}
		providerOptions.sort((a, b) => a.name.localeCompare(b.name));

		let sourceRemoteOptions = this.config.remotes.map((remote, index) => ({
			name: remote.name,
			value: index.toString(),
		}));
		let destRemoteOptions = sourceRemoteOptions.map(option => option);
		destRemoteOptions.push({ name: ui("Not a remote", "非远程"), value: "-1" });

		dialog.showForm(
			ui(
				'Configure "Pull Request Creation" Integration (Step&nbsp;1/2)',
				"配置拉取请求（第 1 步，共 2 步）"
			),
			[
				{
					type: DialogInputType.Select,
					name: ui("Provider", "平台"),
					options: providerOptions,
					default: defaultProvider,
					info: ui(
						'In addition to the built-in publicly hosted Pull Request providers, custom providers can be configured using the Extension Setting "easy-graph.customPullRequestProviders" (e.g. for use with privately hosted Pull Request providers).',
						"除内置平台外，还可在 easy-graph.customPullRequestProviders 中配置自托管等自定义平台。"
					),
				},
				{
					type: DialogInputType.Select,
					name: ui("Source Remote", "源远程"),
					options: sourceRemoteOptions,
					default: sourceRemoteIndex.toString(),
					info: ui(
						"The remote that corresponds to the source of the Pull Request.",
						"拉取请求的源仓库对应的远程。"
					),
				},
				{
					type: DialogInputType.Select,
					name: ui("Destination Remote", "目标远程"),
					options: destRemoteOptions,
					default: destRemoteIndex.toString(),
					info: ui(
						"The remote that corresponds to the destination / target of the Pull Request.",
						"拉取请求的目标仓库对应的远程。"
					),
				},
			],
			ui("Next", "下一步"),
			values => {
				if (this.config === null) return;

				let newProvider = <GG.PullRequestProvider>parseInt(<string>values[0]);
				if (newProvider > 3) newProvider = GG.PullRequestProvider.Custom;

				const newSourceRemoteIndex = parseInt(<string>values[1]);
				const newDestRemoteIndex = parseInt(<string>values[2]);
				const newSourceRemote = this.config.remotes[newSourceRemoteIndex].name;
				const newDestRemote =
					newDestRemoteIndex > -1 ? this.config.remotes[newDestRemoteIndex].name : null;
				const newSourceUrl = this.config.remotes[newSourceRemoteIndex].url;
				const newDestUrl =
					newDestRemoteIndex > -1 ? this.config.remotes[newDestRemoteIndex].url : null;

				if (config.hostRootUrl === "" || config.provider !== newProvider) {
					const remoteUrlForHost = newSourceUrl !== null ? newSourceUrl : newDestUrl;
					if (remoteUrlForHost !== null) {
						const match = remoteUrlForHost.match(
							/^(https?:\/\/|git@)((?=[^/]+@)[^@]+@|(?![^/]+@))([^/:]+)/
						);
						config.hostRootUrl = match !== null ? "https://" + match[3] : "";
					} else {
						config.hostRootUrl = "";
					}
				}

				if (newProvider === GG.PullRequestProvider.Custom) {
					const customProviderName = providerOptions.find(
						provider => provider.value === <string>values[0]
					)!.name;
					config.custom = {
						name: customProviderName,
						templateUrl: providerTemplateLookup[customProviderName],
					};
				} else {
					config.custom = null;
				}
				config.provider = newProvider;

				if (config.sourceRemote !== newSourceRemote) {
					config.sourceRemote = newSourceRemote;
					const match =
						newSourceUrl !== null
							? newSourceUrl.match(
									/^(https?:\/\/|git@)[^/:]+[/:]([^/]+)\/([^/]*?)(.git|)$/
								)
							: null;
					config.sourceOwner = match !== null ? match[2] : "";
					config.sourceRepo = match !== null ? match[3] : "";
				}

				if (
					config.provider !== GG.PullRequestProvider.GitLab ||
					config.destRemote !== newDestRemote
				) {
					config.destProjectId = "";
				}

				if (config.destRemote !== newDestRemote) {
					config.destRemote = newDestRemote;
					if (newDestRemote !== null) {
						const match =
							newDestUrl !== null
								? newDestUrl.match(
										/^(https?:\/\/|git@)[^/:]+[/:]([^/]+)\/([^/]*?)(.git|)$/
									)
								: null;
						config.destOwner = match !== null ? match[2] : "";
						config.destRepo = match !== null ? match[3] : "";
						const branches = this.view
							.getBranches()
							.filter(
								branch =>
									branch.startsWith("remotes/" + newDestRemote + "/") &&
									branch !== "remotes/" + newDestRemote + "/HEAD"
							)
							.map(branch => branch.substring(newDestRemote.length + 9));
						config.destBranch =
							branches.length > 0
								? branches.includes("master")
									? "master"
									: branches[0]
								: "";
					} else {
						config.destOwner = "";
						config.destRepo = "";
						config.destBranch = "";
					}
				}

				this.showCreatePullRequestIntegrationDialog2(config);
			},
			{ type: TargetType.Repo }
		);
	}

	/**
	 * Show the second dialog for configuring the pull request integration.
	 * @param config The pull request configuration.
	 */
	private showCreatePullRequestIntegrationDialog2(
		config: GG.DeepWriteable<GG.PullRequestConfig>
	) {
		if (this.config === null) return;

		const destBranches =
			config.destRemote !== null
				? this.view
						.getBranches()
						.filter(
							branch =>
								branch.startsWith("remotes/" + config.destRemote + "/") &&
								branch !== "remotes/" + config.destRemote + "/HEAD"
						)
						.map(branch => branch.substring(config.destRemote!.length + 9))
				: [];
		const destBranchInfo = ui(
			"The name of the branch that is the destination / target of the Pull Request.",
			"要合入的目标分支名。"
		);

		const updateConfigWithFormValues = (values: DialogInputValue[]) => {
			const hostRootUri = <string>values[0];
			config.hostRootUrl = hostRootUri.endsWith("/")
				? hostRootUri.substring(0, hostRootUri.length - 1)
				: hostRootUri;
			config.sourceOwner = <string>values[1];
			config.sourceRepo = <string>values[2];
			config.destOwner = <string>values[3];
			config.destRepo = <string>values[4];
			config.destProjectId =
				config.provider === GG.PullRequestProvider.GitLab ? <string>values[5] : "";
			const destBranch = <string>(
				values[config.provider === GG.PullRequestProvider.GitLab ? 6 : 5]
			);
			config.destBranch =
				config.destRemote === null || destBranches.length === 0
					? destBranch
					: destBranches[parseInt(destBranch)];
		};

		const inputs: DialogInput[] = [
			{
				type: DialogInputType.Text,
				name: ui("Host Root URL", "平台地址"),
				default: config.hostRootUrl,
				placeholder: null,
				info: ui(
					"The Pull Request provider's Host Root URL (e.g. https://github.com).",
					"平台根地址，例如 https://github.com。"
				),
			},
			{
				type: DialogInputType.Text,
				name: ui("Source Owner", "源所有者"),
				default: config.sourceOwner,
				placeholder: null,
				info: ui(
					"The owner of the repository that is the source of the Pull Request.",
					"源仓库所属的用户或组织。"
				),
			},
			{
				type: DialogInputType.Text,
				name: ui("Source Repo", "源仓库"),
				default: config.sourceRepo,
				placeholder: null,
				info: ui(
					"The name of the repository that is the source of the Pull Request.",
					"发起拉取请求的仓库名。"
				),
			},
			{
				type: DialogInputType.Text,
				name: ui("Destination Owner", "目标所有者"),
				default: config.destOwner,
				placeholder: null,
				info: ui(
					"The owner of the repository that is the destination / target of the Pull Request.",
					"目标仓库所属的用户或组织。"
				),
			},
			{
				type: DialogInputType.Text,
				name: ui("Destination Repo", "目标仓库"),
				default: config.destRepo,
				placeholder: null,
				info: ui(
					"The name of the repository that is the destination / target of the Pull Request.",
					"接收拉取请求的仓库名。"
				),
			},
		];
		if (config.provider === GG.PullRequestProvider.GitLab) {
			inputs.push({
				type: DialogInputType.Text,
				name: ui("Destination Project ID", "目标项目 ID"),
				default: config.destProjectId,
				placeholder: null,
				info: ui(
					"The GitLab Project ID of the destination / target of the Pull Request. Leave this field blank to use the default destination / target configured in GitLab.",
					"目标 GitLab 项目的 ID。留空则使用 GitLab 默认目标。"
				),
			});
		}
		inputs.push(
			config.destRemote === null || destBranches.length === 0
				? {
						type: DialogInputType.Text,
						name: ui("Destination Branch", "目标分支"),
						default: config.destBranch,
						placeholder: null,
						info: destBranchInfo,
					}
				: {
						type: DialogInputType.Select,
						name: ui("Destination Branch", "目标分支"),
						options: destBranches.map((branch, index) => ({
							name: branch,
							value: index.toString(),
						})),
						default: destBranches.includes(config.destBranch)
							? destBranches.indexOf(config.destBranch).toString()
							: "0",
						info: destBranchInfo,
					}
		);

		dialog.showForm(
			ui(
				'Configure "Pull Request Creation" Integration (Step&nbsp;2/2)',
				"配置拉取请求（第 2 步，共 2 步）"
			),
			inputs,
			ui("Save Configuration", "保存配置"),
			values => {
				updateConfigWithFormValues(values);
				this.setPullRequestConfig(config);
			},
			{ type: TargetType.Repo },
			ui("Back", "返回"),
			values => {
				updateConfigWithFormValues(values);
				this.showCreatePullRequestIntegrationDialog1(config);
			}
		);
	}

	/**
	 * Get the remote details corresponding to a mouse event.
	 * @param e The mouse event.
	 * @returns The details of the remote.
	 */
	private getRemoteForBtnEvent(e: Event) {
		return this.config !== null
			? this.config.remotes[
					parseInt(
						(<HTMLElement>(<Element>e.target).closest(".remoteBtns")!).dataset.index!
					)
				]
			: null;
	}

	/**
	 * Automatically detect common issue number formats in the specified commits, returning the most common.
	 * @param commits The commits to analyse.
	 * @returns The regular expression of the most likely issue number format.
	 */
	private static autoDetectIssueRegex(commits: ReadonlyArray<GG.GitCommit>) {
		const patterns = ["#(\\d+)", "^(\\d+)\\.(?=\\s|$)", "^(\\d+):(?=\\s|$)", "([A-Za-z]+-\\d+)"]
			.map(pattern => {
				const regexp = new RegExp(pattern);
				return {
					pattern: pattern,
					matches: commits.filter(commit => regexp.test(commit.message)).length,
				};
			})
			.sort((a, b) => b.matches - a.matches);

		if (patterns[0].matches > 0.1 * commits.length) {
			// If the most common pattern was matched in more than 10% of commits, return the pattern
			return patterns[0].pattern;
		}
		return null;
	}
}
