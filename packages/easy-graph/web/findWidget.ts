const CLASS_FIND_CURRENT_COMMIT = "findCurrentCommit";
const CLASS_FIND_MATCH = "findMatch";

interface FindWidgetState {
	readonly text: string;
	readonly currentHash: string | null;
	readonly visible: boolean;
}

/**
 * Implements the Git Graph View's Find Widget.
 */
class FindWidget {
	private readonly view: GitGraphView;
	private text: string = "";
	private matches: { hash: string; elem: HTMLElement }[] = [];
	private position: number = -1;
	private visible: boolean = false;

	private readonly widgetElem: HTMLElement;
	private readonly inputElem: HTMLInputElement;
	private readonly caseSensitiveElem: HTMLElement;
	private readonly wholeWordElem: HTMLElement;
	private readonly regexElem: HTMLElement;
	private readonly positionElem: HTMLElement;
	private readonly filterMessagesElem: HTMLElement;
	private readonly prevElem: HTMLElement;
	private readonly nextElem: HTMLElement;

	/**
	 * Construct a new FindWidget instance.
	 * @param view The Git Graph View that the FindWidget is for.
	 * @returns The FindWidget instance.
	 */
	constructor(view: GitGraphView) {
		this.view = view;
		this.widgetElem = document.createElement("div");
		this.widgetElem.className = "findWidget";
		this.widgetElem.innerHTML = `<input id="findInput" type="text" placeholder="${ui("Find (text or commit hash)", "查找文本或提交哈希")}" disabled/><span id="findCaseSensitive" class="findModifier" title="${ui("Match Case", "区分大小写")}">Aa</span><span id="findWholeWord" class="findModifier" title="${ui("Match Whole Word", "全字匹配")}"><u>ab</u></span><span id="findRegex" class="findModifier" title="${ui("Use Regular Expression", "正则表达式")}">.*</span><span id="findPosition"></span><span id="findFilterMessages" title="${ui("Find only searches the loaded commits. Click to filter the commits by this message text instead, which searches the entire history.", "查找仅搜索已加载的提交。点击可在全部历史中筛选包含此文本的提交说明。")}">${ui("Search all", "搜索全部")}</span><span id="findPrev" title="${ui("Previous match (Shift+Enter)", "上一个 (Shift+Enter)")}"></span><span id="findNext" title="${ui("Next match (Enter)", "下一个 (Enter)")}"></span><span id="findOpenCdv" title="${ui("Open the Commit Details View for the current match", "打开当前匹配项的提交详情")}"></span><span id="findClose" title="${ui("Close (Escape)", "关闭 (Esc)")}"></span>`;
		document.body.appendChild(this.widgetElem);

		this.inputElem = <HTMLInputElement>document.getElementById("findInput")!;
		let keyupTimeout: ReturnType<typeof setTimeout> | null = null;
		this.inputElem.addEventListener("keyup", e => {
			if ((e.keyCode ? e.keyCode === 13 : e.key === "Enter") && this.text !== "") {
				if (e.shiftKey) {
					this.prev();
				} else {
					this.next();
				}
				handledEvent(e);
			} else {
				if (keyupTimeout !== null) clearTimeout(keyupTimeout);
				keyupTimeout = setTimeout(() => {
					keyupTimeout = null;
					if (this.text !== this.inputElem.value) {
						this.text = this.inputElem.value;
						this.clearMatches();
						this.findMatches(this.getCurrentHash(), true);
						this.openCommitDetailsViewForCurrentMatchIfEnabled();
						if (
							this.matches.length === 0 &&
							/^[0-9a-f]{4,64}$/i.test(this.text.trim())
						) {
							// The text could be the hash of a commit that isn't loaded yet, try to resolve it and load up to it
							this.view.requestResolveCommit(this.text.trim());
						}
					}
				}, 200);
			}
		});

		this.caseSensitiveElem = document.getElementById("findCaseSensitive")!;
		alterClass(this.caseSensitiveElem, CLASS_ACTIVE, workspaceState.findIsCaseSensitive);
		this.caseSensitiveElem.addEventListener("click", () => {
			updateWorkspaceViewState("findIsCaseSensitive", !workspaceState.findIsCaseSensitive);
			alterClass(this.caseSensitiveElem, CLASS_ACTIVE, workspaceState.findIsCaseSensitive);
			this.clearMatches();
			this.findMatches(this.getCurrentHash(), true);
			this.openCommitDetailsViewForCurrentMatchIfEnabled();
		});

		this.wholeWordElem = document.getElementById("findWholeWord")!;
		alterClass(this.wholeWordElem, CLASS_ACTIVE, workspaceState.findIsWholeWord);
		this.wholeWordElem.addEventListener("click", () => {
			updateWorkspaceViewState("findIsWholeWord", !workspaceState.findIsWholeWord);
			alterClass(this.wholeWordElem, CLASS_ACTIVE, workspaceState.findIsWholeWord);
			this.clearMatches();
			this.findMatches(this.getCurrentHash(), true);
			this.openCommitDetailsViewForCurrentMatchIfEnabled();
		});

		this.filterMessagesElem = document.getElementById("findFilterMessages")!;
		this.filterMessagesElem.style.display = "none";
		this.filterMessagesElem.addEventListener("click", () => {
			// Find only searches the loaded commits, so offer to filter by the message instead, which searches the entire history
			if (this.text.trim() !== "") this.view.filterMessages(this.text.trim());
		});

		this.regexElem = document.getElementById("findRegex")!;
		alterClass(this.regexElem, CLASS_ACTIVE, workspaceState.findIsRegex);
		this.regexElem.addEventListener("click", () => {
			updateWorkspaceViewState("findIsRegex", !workspaceState.findIsRegex);
			alterClass(this.regexElem, CLASS_ACTIVE, workspaceState.findIsRegex);
			this.clearMatches();
			this.findMatches(this.getCurrentHash(), true);
			this.openCommitDetailsViewForCurrentMatchIfEnabled();
		});

		this.positionElem = document.getElementById("findPosition")!;

		this.prevElem = document.getElementById("findPrev")!;
		this.prevElem.classList.add(CLASS_DISABLED);
		this.prevElem.innerHTML = SVG_ICONS.arrowUp;
		this.prevElem.addEventListener("click", () => this.prev());

		this.nextElem = document.getElementById("findNext")!;
		this.nextElem.classList.add(CLASS_DISABLED);
		this.nextElem.innerHTML = SVG_ICONS.arrowDown;
		this.nextElem.addEventListener("click", () => this.next());

		const openCdvElem = document.getElementById("findOpenCdv")!;
		openCdvElem.innerHTML = SVG_ICONS.cdv;
		alterClass(openCdvElem, CLASS_ACTIVE, workspaceState.findOpenCommitDetailsView);
		openCdvElem.addEventListener("click", () => {
			updateWorkspaceViewState(
				"findOpenCommitDetailsView",
				!workspaceState.findOpenCommitDetailsView
			);
			alterClass(openCdvElem, CLASS_ACTIVE, workspaceState.findOpenCommitDetailsView);
			this.openCommitDetailsViewForCurrentMatchIfEnabled();
		});

		const findCloseElem = document.getElementById("findClose")!;
		findCloseElem.innerHTML = SVG_ICONS.close;
		findCloseElem.addEventListener("click", () => this.close());
	}

	/**
	 * Show the Find Widget.
	 * @param transition Should the Find Widget animate when becoming visible (sliding down).
	 */
	public show(transition: boolean) {
		if (!this.visible) {
			this.visible = true;
			this.inputElem.value = this.text;
			this.inputElem.disabled = false;
			this.updatePosition(-1, false);
			alterClass(this.widgetElem, CLASS_TRANSITION, transition);
			this.widgetElem.classList.add(CLASS_ACTIVE);
		}
		this.inputElem.focus();
		this.inputElem.select();
	}

	/**
	 * Close the Find Widget, sliding it up out of view.
	 */
	public close() {
		if (!this.visible) return;
		this.visible = false;
		this.widgetElem.classList.add(CLASS_TRANSITION);
		this.widgetElem.classList.remove(CLASS_ACTIVE);
		this.clearMatches();
		this.text = "";
		this.matches = [];
		this.position = -1;
		this.inputElem.value = this.text;
		this.inputElem.disabled = true;
		this.widgetElem.removeAttribute(ATTR_ERROR);
		this.prevElem.classList.add(CLASS_DISABLED);
		this.nextElem.classList.add(CLASS_DISABLED);
		this.filterMessagesElem.style.display = "none";
		this.view.saveState();
	}

	/**
	 * Refresh the Find Widget's state / matches after the commits have changed.
	 */
	public refresh() {
		if (this.visible) {
			this.findMatches(this.getCurrentHash(), false);
		}
	}

	/**
	 * Set the colours used to indicate the find matches.
	 * @param colour The base colour for the find matches.
	 */
	public setColour(colour: string) {
		document.body.style.setProperty("--git-graph-findMatch", colour);
		document.body.style.setProperty(
			"--git-graph-findMatchCommit",
			modifyColourOpacity(colour, 0.5)
		);
	}

	/* State */

	/**
	 * Get the current state of the Find Widget.
	 */
	public getState(): FindWidgetState {
		return { text: this.text, currentHash: this.getCurrentHash(), visible: this.visible };
	}

	/**
	 * Get the commit hash of the current find match.
	 * @returns The commit hash, or NULL if no commit is currently matched.
	 */
	public getCurrentHash() {
		return this.position > -1 ? this.matches[this.position].hash : null;
	}

	/**
	 * Restore the Find Widget to an existing state.
	 * @param state The previous Find Widget state.
	 */
	public restoreState(state: FindWidgetState) {
		if (!state.visible) return;
		this.text = state.text;
		this.show(false);
		if (this.text !== "") this.findMatches(state.currentHash, false);
	}

	/**
	 * Is the Find Widget currently visible.
	 * @returns TRUE => The Find Widget is visible, FALSE => The Find Widget is not visible
	 */
	public isVisible() {
		return this.visible;
	}

	/**
	 * Is the Find Widget waiting for the specified revision to be resolved to a commit.
	 * @param ref The revision that was requested to be resolved.
	 * @returns TRUE => The revision is still the text being found, FALSE => The text has since changed.
	 */
	public isWaitingForCommit(ref: string) {
		return this.visible && this.text.trim() === ref && this.matches.length === 0;
	}

	/* Matching */

	/**
	 * Find all matches based on the user's criteria.
	 * @param goToCommitHash If this commit hash matches the criteria, directly go to this commit instead of starting at the first match.
	 * @param scrollToCommit Should the resultant find match be scrolled to (so it's visible in the view).
	 */
	private findMatches(goToCommitHash: string | null, scrollToCommit: boolean) {
		this.matches = [];
		this.position = -1;

		if (this.text !== "") {
			let colVisibility = this.view.getColumnVisibility(),
				findPattern: RegExp | null,
				findGlobalPattern: RegExp | null;
			const escapedText = workspaceState.findIsRegex
				? this.text
				: this.text.replace(/[\\[\](){}|.*+?^$]/g, "\\$&");
			const regexText = workspaceState.findIsWholeWord
					? workspaceState.findIsRegex
						? "\\b(?:" + escapedText + ")\\b"
						: "\\b" + escapedText + "\\b"
					: escapedText,
				flags = "u" + (workspaceState.findIsCaseSensitive ? "" : "i");
			try {
				findPattern = new RegExp(regexText, flags);
				findGlobalPattern = new RegExp(regexText, "g" + flags);
				this.widgetElem.removeAttribute(ATTR_ERROR);
			} catch (e) {
				findPattern = null;
				findGlobalPattern = null;
				this.widgetElem.setAttribute(
					ATTR_ERROR,
					e instanceof Error ? e.message : String(e)
				);
			}
			if (findPattern !== null && findGlobalPattern !== null) {
				let commitElems = getCommitElems(),
					j = 0,
					commit,
					zeroLengthMatch = false;

				// The columns searched can be configured with the "easy-graph.findWidget.searchColumns" setting
				const searchColumns = initialState.config.findWidgetSearchColumns;
				const searchDescription = searchColumns.includes("Description"),
					searchDate = colVisibility.date && searchColumns.includes("Date");
				const searchAuthor = colVisibility.author && searchColumns.includes("Author"),
					searchCommit = colVisibility.commit && searchColumns.includes("Commit");

				// Search the commit data itself to detect commits that match, so that dom tree traversal is performed on matching commit rows (for performance)
				const commits = this.view.getCommits();
				for (let i = 0; i < commits.length; i++) {
					commit = commits[i];
					let branchLabels = getBranchLabels(commit.heads, commit.remotes);
					if (
						commit.hash !== UNCOMMITTED &&
						((searchAuthor && findPattern.test(commit.author)) ||
							(searchCommit &&
								(commit.hash.search(findPattern) === 0 ||
									findPattern.test(abbrevCommit(commit.hash)))) ||
							(searchDescription &&
								(findPattern.test(commit.message) ||
									branchLabels.heads.some(
										head =>
											findPattern!.test(head.name) ||
											head.remotes.some(remote => findPattern!.test(remote))
									) ||
									branchLabels.remotes.some(remote =>
										findPattern!.test(remote.name)
									) ||
									commit.tags.some(tag => findPattern!.test(tag.name)) ||
									(commit.stash !== null &&
										findPattern.test(commit.stash.selector)))) ||
							(searchDate &&
								findPattern.test(formatShortDate(commit.date).formatted)))
					) {
						let idStr = i.toString();
						while (j < commitElems.length && commitElems[j].dataset.id !== idStr) j++;
						if (j === commitElems.length) continue;

						this.matches.push({ hash: commit.hash, elem: commitElems[j] });

						// Highlight matches
						let textElems = getChildNodesWithTextContent(commitElems[j]),
							textElem;
						for (let k = 0; k < textElems.length; k++) {
							textElem = textElems[k];
							let matchStart = 0,
								matchEnd = 0,
								text = textElem.textContent!,
								match: RegExpExecArray | null;
							findGlobalPattern.lastIndex = 0;
							while ((match = findGlobalPattern.exec(text))) {
								if (match[0].length === 0) {
									zeroLengthMatch = true;
									break;
								}
								if (matchEnd !== match.index) {
									// This match isn't immediately after the previous match, or isn't at the beginning of the text
									if (matchStart !== matchEnd) {
										// There was a previous match, insert it in a text node
										textElem.parentNode!.insertBefore(
											FindWidget.createMatchElem(
												text.substring(matchStart, matchEnd)
											),
											textElem
										);
									}
									// Insert a text node containing the text between the last match and the current match
									textElem.parentNode!.insertBefore(
										document.createTextNode(
											text.substring(matchEnd, match.index)
										),
										textElem
									);
									matchStart = match.index;
								}
								matchEnd = findGlobalPattern.lastIndex;
							}
							if (matchEnd > 0) {
								// There were one or more matches
								if (matchStart !== matchEnd) {
									// There was a match, insert it in a text node
									textElem.parentNode!.insertBefore(
										FindWidget.createMatchElem(
											text.substring(matchStart, matchEnd)
										),
										textElem
									);
								}
								if (matchEnd !== text.length) {
									// There was some text after last match, update the textElem (the last node of it's parent) to contain the remaining text.
									textElem.textContent = text.substring(matchEnd);
								} else {
									// The last match was at the end of the text, the textElem is no longer required, so delete it
									textElem.parentNode!.removeChild(textElem);
								}
							}
							if (zeroLengthMatch) break;
						}
						if (
							searchCommit &&
							commit.hash.search(findPattern) === 0 &&
							!findPattern.test(abbrevCommit(commit.hash)) &&
							textElems.length > 0
						) {
							// The commit matches on more than the abbreviated commit, so the commit should be highlighted
							let commitNode = textElems[textElems.length - 1]; // Commit is always the last column if it is visible
							commitNode.parentNode!.replaceChild(
								FindWidget.createMatchElem(commitNode.textContent!),
								commitNode
							);
						}
						if (zeroLengthMatch) break;
					}
				}
				if (zeroLengthMatch) {
					this.widgetElem.setAttribute(
						ATTR_ERROR,
						ui(
							"Cannot use a regular expression which has zero length matches",
							"正则表达式不能匹配空字符串"
						)
					);
					this.clearMatches();
					this.matches = [];
				}
			}
		} else {
			this.widgetElem.removeAttribute(ATTR_ERROR);
		}

		alterClass(this.prevElem, CLASS_DISABLED, this.matches.length === 0);
		alterClass(this.nextElem, CLASS_DISABLED, this.matches.length === 0);

		let newPos = -1;
		if (this.matches.length > 0) {
			newPos = 0;
			if (goToCommitHash !== null) {
				let pos = this.matches.findIndex(match => match.hash === goToCommitHash);
				if (pos > -1) newPos = pos;
			}
		}
		this.updatePosition(newPos, scrollToCommit);
	}

	/**
	 * Clear all of the highlighted find matches in the view.
	 */
	private clearMatches() {
		for (let i = 0; i < this.matches.length; i++) {
			if (i === this.position)
				this.matches[i].elem.classList.remove(CLASS_FIND_CURRENT_COMMIT);
			let matchElems = getChildrenWithClassName(this.matches[i].elem, CLASS_FIND_MATCH),
				matchElem;
			for (let j = 0; j < matchElems.length; j++) {
				matchElem = matchElems[j];
				let text = matchElem.childNodes[0].textContent!;

				// Combine current text with the text from previous sibling text nodes
				let node = matchElem.previousSibling,
					elem = matchElem.previousElementSibling;
				while (node !== null && node !== elem && node.textContent !== null) {
					text = node.textContent + text;
					matchElem.parentNode!.removeChild(node);
					node = matchElem.previousSibling;
				}

				// Combine current text with the text from next sibling text nodes
				node = matchElem.nextSibling;
				elem = matchElem.nextElementSibling;
				while (node !== null && node !== elem && node.textContent !== null) {
					text = text + node.textContent;
					matchElem.parentNode!.removeChild(node);
					node = matchElem.nextSibling;
				}

				matchElem.parentNode!.replaceChild(document.createTextNode(text), matchElem);
			}
		}
	}

	/**
	 * Update the user's position in the set of find matches.
	 * @param position The new position index within the find matches.
	 * @param scrollToCommit After updating the user's position in the set of find matches, should the current match be scrolled to (so it's visible in the view).
	 */
	private updatePosition(position: number, scrollToCommit: boolean) {
		if (this.position > -1)
			this.matches[this.position].elem.classList.remove(CLASS_FIND_CURRENT_COMMIT);
		this.position = position;
		if (this.position > -1) {
			this.matches[this.position].elem.classList.add(CLASS_FIND_CURRENT_COMMIT);
			if (scrollToCommit) this.view.scrollToCommit(this.matches[position].hash, false);
		}
		this.positionElem.innerHTML =
			this.matches.length > 0
				? this.position + 1 + ui(" of ", " / ") + this.matches.length
				: ui("No Results", "无结果");
		this.filterMessagesElem.style.display =
			this.matches.length === 0 &&
			this.text.trim() !== "" &&
			!this.widgetElem.hasAttribute(ATTR_ERROR)
				? "inline-block"
				: "none";
		this.view.saveState();
	}

	/**
	 * Move the user's position to the previous match in the set of find matches.
	 */
	private prev() {
		if (this.matches.length === 0) return;
		this.updatePosition(this.position > 0 ? this.position - 1 : this.matches.length - 1, true);
		this.openCommitDetailsViewForCurrentMatchIfEnabled();
	}

	/**
	 * Move the user's position to the next match in the set of find matches.
	 */
	private next() {
		if (this.matches.length === 0) return;
		this.updatePosition(this.position < this.matches.length - 1 ? this.position + 1 : 0, true);
		this.openCommitDetailsViewForCurrentMatchIfEnabled();
	}

	/**
	 * If the Find Widget is configured to open the Commit Details View for the current find match, load the Commit Details View accordingly.
	 */
	private openCommitDetailsViewForCurrentMatchIfEnabled() {
		if (workspaceState.findOpenCommitDetailsView) {
			const commitHash = this.getCurrentHash();
			if (commitHash !== null && !this.view.isCdvOpen(commitHash, null)) {
				const commitElem = findCommitElemWithId(
					getCommitElems(),
					this.view.getCommitId(commitHash)
				);
				if (commitElem !== null) {
					this.view.loadCommitDetails(commitElem);
				}
			}
		}
	}

	/**
	 * Create a find match element containing the specified text.
	 * @param text The text content of the find match.
	 * @returns The HTML element for the find match.
	 */
	private static createMatchElem(text: string) {
		const span = document.createElement("span");
		span.className = CLASS_FIND_MATCH;
		span.innerHTML = text;
		return span;
	}
}
