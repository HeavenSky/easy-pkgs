const CLASS_GRAPH_VERTEX_ACTIVE = "graphVertexActive";
const CLASS_LINE_HISTORY_FADED = "lineHistoryFaded";
const NULL_VERTEX_ID = -1;

/* Types */

interface Point {
	readonly x: number;
	readonly y: number;
}
interface Line {
	readonly p1: Point;
	readonly p2: Point;
	readonly lockedFirst: boolean; // TRUE => The line is locked to p1, FALSE => The line is locked to p2
	readonly isDashed: boolean;
	readonly edge: string; // "<child vertex id>:<parent vertex id>"
}

interface Pixel {
	x: number;
	y: number;
}
interface PlacedLine {
	readonly p1: Pixel;
	readonly p2: Pixel;
	readonly isCommitted: boolean;
	readonly lockedFirst: boolean; // TRUE => The line is locked to p1, FALSE => The line is locked to p2
	readonly isDashed: boolean;
	readonly isHighlighted: boolean;
}

interface UnavailablePoint {
	readonly connectsTo: VertexOrNull;
	readonly onBranch: Branch;
}

type VertexOrNull = Vertex | null;

/* Branch Class */

class Branch {
	private readonly colour: number;
	private end: number = 0;
	private lines: Line[] = [];
	private numUncommitted: number = 0;

	constructor(colour: number) {
		this.colour = colour;
	}

	public addLine(
		p1: Point,
		p2: Point,
		isCommitted: boolean,
		lockedFirst: boolean,
		isDashed: boolean,
		childId: number,
		parentId: number
	) {
		this.lines.push({
			p1: p1,
			p2: p2,
			lockedFirst: lockedFirst,
			isDashed: isDashed,
			edge: childId + ":" + parentId,
		});
		if (isCommitted) {
			if (p2.x === 0 && p2.y < this.numUncommitted) this.numUncommitted = p2.y;
		} else {
			this.numUncommitted++;
		}
	}

	/* Get / Set */

	public getColour() {
		return this.colour;
	}

	public getEnd() {
		return this.end;
	}

	public setEnd(end: number) {
		this.end = end;
	}

	/* Rendering */

	public draw(
		svg: SVGElement,
		config: GG.GraphConfig,
		expandAt: number,
		highlightedEdges: Set<string> | null
	) {
		let colour = config.colours[this.colour % config.colours.length],
			i,
			x1,
			y1,
			x2,
			y2,
			lines: PlacedLine[] = [],
			curPath = "",
			d = config.grid.y * (config.style === GG.GraphStyle.Angular ? 0.38 : 0.8),
			line,
			nextLine;

		// Convert branch lines into pixel coordinates, respecting expanded commit extensions
		for (i = 0; i < this.lines.length; i++) {
			line = this.lines[i];
			const isHighlighted = highlightedEdges !== null && highlightedEdges.has(line.edge);
			x1 = line.p1.x * config.grid.x + config.grid.offsetX;
			y1 = line.p1.y * config.grid.y + config.grid.offsetY;
			x2 = line.p2.x * config.grid.x + config.grid.offsetX;
			y2 = line.p2.y * config.grid.y + config.grid.offsetY;

			// If a commit is expanded, we need to stretch the graph for the height of the commit details view
			if (expandAt > -1) {
				if (line.p1.y > expandAt) {
					// If the line starts after the expansion, move the whole line lower
					y1 += config.grid.expandY;
					y2 += config.grid.expandY;
				} else if (line.p2.y > expandAt) {
					// If the line crosses the expansion
					if (x1 === x2) {
						// The line is vertical, extend the endpoint past the expansion
						y2 += config.grid.expandY;
					} else if (line.lockedFirst) {
						// If the line is locked to the first point, the transition stays in its normal position
						lines.push({
							p1: { x: x1, y: y1 },
							p2: { x: x2, y: y2 },
							isCommitted: i >= this.numUncommitted,
							lockedFirst: line.lockedFirst,
							isDashed: line.isDashed,
							isHighlighted: isHighlighted,
						}); // Display the normal transition
						lines.push({
							p1: { x: x2, y: y1 + config.grid.y },
							p2: { x: x2, y: y2 + config.grid.expandY },
							isCommitted: i >= this.numUncommitted,
							lockedFirst: line.lockedFirst,
							isDashed: line.isDashed,
							isHighlighted: isHighlighted,
						}); // Extend the line over the expansion from the transition end point
						continue;
					} else {
						// If the line is locked to the second point, the transition moves to after the expansion
						lines.push({
							p1: { x: x1, y: y1 },
							p2: { x: x1, y: y2 - config.grid.y + config.grid.expandY },
							isCommitted: i >= this.numUncommitted,
							lockedFirst: line.lockedFirst,
							isDashed: line.isDashed,
							isHighlighted: isHighlighted,
						}); // Extend the line over the expansion to the new transition start point
						y1 += config.grid.expandY;
						y2 += config.grid.expandY;
					}
				}
			}
			lines.push({
				p1: { x: x1, y: y1 },
				p2: { x: x2, y: y2 },
				isCommitted: i >= this.numUncommitted,
				lockedFirst: line.lockedFirst,
				isDashed: line.isDashed,
				isHighlighted: isHighlighted,
			});
		}

		// Simplify consecutive lines that are straight by removing the 'middle' point
		i = 0;
		while (i < lines.length - 1) {
			line = lines[i];
			nextLine = lines[i + 1];
			if (
				line.p1.x === line.p2.x &&
				line.p2.x === nextLine.p1.x &&
				nextLine.p1.x === nextLine.p2.x &&
				line.p2.y === nextLine.p1.y &&
				line.isCommitted === nextLine.isCommitted &&
				line.isDashed === nextLine.isDashed &&
				line.isHighlighted === nextLine.isHighlighted
			) {
				line.p2.y = nextLine.p2.y;
				lines.splice(i + 1, 1);
			} else {
				i++;
			}
		}

		// Iterate through all lines, producing and adding the svg paths to the DOM
		for (i = 0; i < lines.length; i++) {
			line = lines[i];
			x1 = line.p1.x;
			y1 = line.p1.y;
			x2 = line.p2.x;
			y2 = line.p2.y;

			// If the new point belongs to a different path, render the current path and reset it for the new path
			if (
				curPath !== "" &&
				i > 0 &&
				(line.isCommitted !== lines[i - 1].isCommitted ||
					line.isDashed !== lines[i - 1].isDashed ||
					line.isHighlighted !== lines[i - 1].isHighlighted)
			) {
				Branch.drawPath(
					svg,
					curPath,
					lines[i - 1].isCommitted,
					colour,
					config.uncommittedChanges,
					lines[i - 1].isDashed,
					highlightedEdges !== null ? lines[i - 1].isHighlighted : null
				);
				curPath = "";
			}

			// If the path hasn't been started or the new point belongs to a different path, move to p1
			if (curPath === "" || (i > 0 && (x1 !== lines[i - 1].p2.x || y1 !== lines[i - 1].p2.y)))
				curPath += "M" + x1.toFixed(0) + "," + y1.toFixed(1);

			if (x1 === x2) {
				// If the path is vertical, draw a straight line
				curPath += "L" + x2.toFixed(0) + "," + y2.toFixed(1);
			} else {
				// If the path moves horizontal, draw the appropriate transition
				if (config.style === GG.GraphStyle.Angular) {
					curPath +=
						"L" +
						(line.lockedFirst
							? x2.toFixed(0) + "," + (y2 - d).toFixed(1)
							: x1.toFixed(0) + "," + (y1 + d).toFixed(1)) +
						"L" +
						x2.toFixed(0) +
						"," +
						y2.toFixed(1);
				} else {
					curPath +=
						"C" +
						x1.toFixed(0) +
						"," +
						(y1 + d).toFixed(1) +
						" " +
						x2.toFixed(0) +
						"," +
						(y2 - d).toFixed(1) +
						" " +
						x2.toFixed(0) +
						"," +
						y2.toFixed(1);
				}
			}
		}

		if (curPath !== "") {
			Branch.drawPath(
				svg,
				curPath,
				lines[lines.length - 1].isCommitted,
				colour,
				config.uncommittedChanges,
				lines[lines.length - 1].isDashed,
				highlightedEdges !== null ? lines[lines.length - 1].isHighlighted : null
			); // Draw the remaining path
		}
	}

	private static drawPath(
		svg: SVGElement,
		path: string,
		isCommitted: boolean,
		colour: string,
		uncommittedChanges: GG.GraphUncommittedChangesStyle,
		isDashed: boolean,
		isHighlighted: boolean | null
	) {
		const shadow = svg.appendChild(document.createElementNS(SVG_NAMESPACE, "path")),
			line = svg.appendChild(document.createElementNS(SVG_NAMESPACE, "path"));
		shadow.setAttribute("class", "shadow");
		shadow.setAttribute("d", path);
		line.setAttribute(
			"class",
			isHighlighted === null ? "line" : isHighlighted ? "line highlighted" : "line faded"
		);
		line.setAttribute("d", path);
		line.setAttribute("stroke", isCommitted ? colour : "#808080");
		if (isDashed) {
			line.setAttribute("stroke-dasharray", "4 2");
			line.setAttribute("stroke-opacity", "0.6");
		} else if (
			!isCommitted &&
			uncommittedChanges === GG.GraphUncommittedChangesStyle.OpenCircleAtTheCheckedOutCommit
		) {
			line.setAttribute("stroke-dasharray", "2px");
		}
	}
}

/* Vertex Class */

class Vertex {
	public readonly id: number;
	public readonly isStash: boolean;
	public readonly isDangling: boolean;

	private x: number = 0;
	private children: Vertex[] = [];
	private parents: Vertex[] = [];
	private nextParent: number = 0;
	private onBranch: Branch | null = null;
	private isCommitted: boolean = true;
	private isCurrent: boolean = false;
	private syntheticParent: boolean = false;
	private pathFilterDimmed: boolean = false;
	private nextX: number = 0;
	private connections: UnavailablePoint[] = [];

	constructor(id: number, isStash: boolean, isDangling: boolean = false) {
		this.id = id;
		this.isStash = isStash;
		this.isDangling = isDangling;
	}

	/* Children */

	public addChild(vertex: Vertex) {
		this.children.push(vertex);
	}

	public getChildren(): ReadonlyArray<Vertex> {
		return this.children;
	}

	/* Parents */

	public addParent(vertex: Vertex) {
		this.parents.push(vertex);
	}

	public getParents(): ReadonlyArray<Vertex> {
		return this.parents;
	}

	public hasParents() {
		return this.parents.length > 0;
	}

	public getNextParent(): Vertex | null {
		if (this.nextParent < this.parents.length) return this.parents[this.nextParent];
		return null;
	}

	public getLastParent(): Vertex | null {
		if (this.nextParent < 1) return null;
		return this.parents[this.nextParent - 1];
	}

	public registerParentProcessed() {
		this.nextParent++;
	}

	public isMerge() {
		return this.parents.length > 1;
	}

	/* Branch */

	public addToBranch(branch: Branch, x: number) {
		if (this.onBranch === null) {
			this.onBranch = branch;
			this.x = x;
		}
	}

	public isNotOnBranch() {
		return this.onBranch === null;
	}

	public isOnThisBranch(branch: Branch) {
		return this.onBranch === branch;
	}

	public getBranch() {
		return this.onBranch;
	}

	/* Point */

	public getPoint(): Point {
		return { x: this.x, y: this.id };
	}

	public getNextPoint(): Point {
		return { x: this.nextX, y: this.id };
	}

	public getPointConnectingTo(vertex: VertexOrNull, onBranch: Branch) {
		for (let i = 0; i < this.connections.length; i++) {
			if (
				this.connections[i].connectsTo === vertex &&
				this.connections[i].onBranch === onBranch
			) {
				return { x: i, y: this.id };
			}
		}
		return null;
	}
	public registerUnavailablePoint(x: number, connectsToVertex: VertexOrNull, onBranch: Branch) {
		if (x === this.nextX) {
			this.nextX = x + 1;
			this.connections[x] = { connectsTo: connectsToVertex, onBranch: onBranch };
		}
	}

	/* Get / Set State */

	public getColour() {
		return this.onBranch !== null ? this.onBranch.getColour() : 0;
	}

	public getIsCommitted() {
		return this.isCommitted;
	}

	public setNotCommitted() {
		this.isCommitted = false;
	}

	public setCurrent() {
		this.isCurrent = true;
	}

	public hasSyntheticParent() {
		return this.syntheticParent;
	}

	public setSyntheticParent(value: boolean) {
		this.syntheticParent = value;
	}

	public isPathFilterDimmed() {
		return this.pathFilterDimmed;
	}

	public setPathFilterDimmed(value: boolean) {
		this.pathFilterDimmed = value;
	}

	/* Rendering */

	public draw(
		svg: SVGElement,
		config: GG.GraphConfig,
		expandOffset: boolean,
		isFaded: boolean,
		overListener: (event: MouseEvent) => void,
		outListener: (event: MouseEvent) => void,
		clickListener: (event: MouseEvent) => void
	) {
		if (this.onBranch === null) return;

		const colour = this.isCommitted
			? config.colours[this.onBranch.getColour() % config.colours.length]
			: "#808080";
		const cx = (this.x * config.grid.x + config.grid.offsetX).toString();
		const cy = (
			this.id * config.grid.y +
			config.grid.offsetY +
			(expandOffset ? config.grid.expandY : 0)
		).toString();

		const circle = document.createElementNS(SVG_NAMESPACE, "circle");
		circle.dataset.id = this.id.toString();
		circle.setAttribute("cx", cx);
		circle.setAttribute("cy", cy);
		circle.setAttribute("r", "4");
		if (this.isCurrent) {
			circle.setAttribute("class", "current");
			circle.setAttribute("stroke", colour);
		} else if (this.isDangling && !this.isStash) {
			// A dangling commit is drawn as a hollow circle with a dashed outline (set as a style, overriding the outline of the other circles)
			circle.setAttribute("class", "dangling");
			circle.style.stroke = colour;
		} else {
			circle.setAttribute("fill", colour);
		}
		svg.appendChild(circle);

		if (this.pathFilterDimmed) {
			circle.setAttribute("opacity", "0.4");
		}
		if (isFaded) {
			circle.classList.add("faded");
		}

		if (this.isStash && !this.isCurrent) {
			circle.setAttribute("r", "4.5");
			circle.setAttribute("class", "stashOuter");
			const innerCircle = document.createElementNS(SVG_NAMESPACE, "circle");
			innerCircle.setAttribute("cx", cx);
			innerCircle.setAttribute("cy", cy);
			innerCircle.setAttribute("r", "2");
			innerCircle.setAttribute("class", isFaded ? "stashInner faded" : "stashInner");
			svg.appendChild(innerCircle);
		}

		circle.addEventListener("mouseover", overListener);
		circle.addEventListener("mouseout", outListener);
		circle.addEventListener("click", clickListener);
	}
}

/* Graph Class */

class Graph {
	private readonly config: GG.GraphConfig;
	private readonly muteConfig: GG.MuteCommitsConfig;
	private vertices: Vertex[] = [];
	private branches: Branch[] = [];
	private availableColours: number[] = [];
	private maxWidth: number = -1;

	private commits: ReadonlyArray<GG.GitCommit> = [];
	private commitHead: string | null = null;
	private readonly dropReachability = new Map<number, boolean | null>();
	private commitLookup: { [hash: string]: number } = {};
	private onlyFollowFirstParent: boolean = false;
	private pathFilterActive: boolean = false;
	private expandedCommitIndex: number = -1;
	private renderedExpandedCommit: ExpandedCommit | null = null;
	private highlightedLineVertex: number = -1; // The vertex whose first-parent history is highlighted (-1 => none)

	private readonly viewElem: HTMLElement;
	private readonly contentElem: HTMLElement;
	private readonly svg: SVGElement;
	private readonly maskRect: SVGRectElement;
	private readonly gradientStop1: SVGStopElement;
	private readonly gradientStop2: SVGStopElement;
	private group: SVGGElement | null = null;

	private tooltipId: number = -1;
	private tooltipElem: HTMLElement | null = null;
	private tooltipTimeout: ReturnType<typeof setTimeout> | null = null;
	private tooltipVertex: HTMLElement | null = null;

	constructor(
		id: string,
		viewElem: HTMLElement,
		config: GG.GraphConfig,
		muteConfig: GG.MuteCommitsConfig
	) {
		this.viewElem = viewElem;
		this.config = config;
		this.muteConfig = muteConfig;

		const elem = document.getElementById(id)!;
		this.contentElem = elem.parentElement!;
		this.svg = document.createElementNS(SVG_NAMESPACE, "svg");
		let defs = this.svg.appendChild(document.createElementNS(SVG_NAMESPACE, "defs"));

		let linearGradient = defs.appendChild(
			document.createElementNS(SVG_NAMESPACE, "linearGradient")
		);
		linearGradient.setAttribute("id", "GraphGradient");
		this.gradientStop1 = linearGradient.appendChild(
			document.createElementNS(SVG_NAMESPACE, "stop")
		);
		this.gradientStop1.setAttribute("stop-color", "white");
		this.gradientStop2 = linearGradient.appendChild(
			document.createElementNS(SVG_NAMESPACE, "stop")
		);
		this.gradientStop2.setAttribute("stop-color", "black");

		let mask = defs.appendChild(document.createElementNS(SVG_NAMESPACE, "mask"));
		mask.setAttribute("id", "GraphMask");
		this.maskRect = mask.appendChild(document.createElementNS(SVG_NAMESPACE, "rect"));
		this.maskRect.setAttribute("fill", "url(#GraphGradient)");

		this.setDimensions(0, 0);
		elem.appendChild(this.svg);
	}

	/* Graph Operations */

	public loadCommits(
		commits: ReadonlyArray<GG.GitCommit>,
		commitHead: string | null,
		commitLookup: { [hash: string]: number },
		onlyFollowFirstParent: boolean,
		pathFilterActive: boolean = false
	) {
		this.commits = commits;
		this.dropReachability.clear();
		this.commitHead = commitHead;
		this.commitLookup = commitLookup;
		this.onlyFollowFirstParent = onlyFollowFirstParent;
		this.pathFilterActive = pathFilterActive;
		this.highlightedLineVertex = -1;
		this.vertices = [];
		this.branches = [];
		this.availableColours = [];
		if (commits.length === 0) return;

		const nullVertex = new Vertex(NULL_VERTEX_ID, false);
		let i: number, j: number;
		for (i = 0; i < commits.length; i++) {
			const v = new Vertex(i, commits[i].stash !== null, commits[i].dangling === true);
			this.vertices.push(v);
		}
		for (i = 0; i < commits.length; i++) {
			for (j = 0; j < commits[i].parents.length; j++) {
				let parentHash = commits[i].parents[j];
				if (typeof commitLookup[parentHash] === "number") {
					// Parent is the <commitLookup[parentHash]>th vertex
					this.vertices[i].addParent(this.vertices[commitLookup[parentHash]]);
					this.vertices[commitLookup[parentHash]].addChild(this.vertices[i]);
					if (pathFilterActive && commits[i].isSyntheticParent) {
						this.vertices[i].setSyntheticParent(true);
					}
				} else if (!this.onlyFollowFirstParent || j === 0) {
					// Parent is not one of the vertices of the graph, and the parent isn't being hidden by the onlyFollowFirstParent condition.
					this.vertices[i].addParent(nullVertex);
				}
			}
		}

		// Mark non-matching commits as dimmed when path filter is active
		if (pathFilterActive) {
			for (i = 0; i < commits.length; i++) {
				if (!commits[i].isPathFilterMatch) {
					this.vertices[i].setPathFilterDimmed(true);
				}
			}
		}

		if (commits[0].hash === UNCOMMITTED) {
			this.vertices[0].setNotCommitted();
		}

		if (
			commits[0].hash === UNCOMMITTED &&
			this.config.uncommittedChanges ===
				GG.GraphUncommittedChangesStyle.OpenCircleAtTheUncommittedChanges
		) {
			this.vertices[0].setCurrent();
		} else if (commitHead !== null && typeof commitLookup[commitHead] === "number") {
			this.vertices[commitLookup[commitHead]].setCurrent();
		}

		i = 0;
		while (i < this.vertices.length) {
			if (this.vertices[i].getNextParent() !== null || this.vertices[i].isNotOnBranch()) {
				const prevParent = this.vertices[i].getNextParent();
				this.determinePath(i);
				// Safety net: if determinePath made no progress on parent processing,
				// force-skip to prevent infinite loop (defensive against rewritten topologies).
				if (
					!this.vertices[i].isNotOnBranch() &&
					this.vertices[i].getNextParent() !== null &&
					this.vertices[i].getNextParent() === prevParent
				) {
					this.vertices[i].registerParentProcessed();
				}
			} else {
				i++;
			}
		}
	}

	public render(expandedCommit: ExpandedCommit | null) {
		this.expandedCommitIndex = expandedCommit !== null ? expandedCommit.index : -1;
		this.renderedExpandedCommit = expandedCommit;
		let group = document.createElementNS(SVG_NAMESPACE, "g"),
			i,
			contentWidth = this.getContentWidth();
		group.setAttribute("mask", "url(#GraphMask)");

		const highlighted = this.getHighlightedLineHistory();
		for (i = 0; i < this.branches.length; i++) {
			this.branches[i].draw(
				group,
				this.config,
				this.expandedCommitIndex,
				highlighted !== null ? highlighted.edges : null
			);
		}

		const overListener = (e: MouseEvent) => this.vertexOver(e),
			outListener = (e: MouseEvent) => this.vertexOut(e),
			clickListener = (e: MouseEvent) => this.vertexClick(e);
		for (i = 0; i < this.vertices.length; i++) {
			this.vertices[i].draw(
				group,
				this.config,
				expandedCommit !== null && i > expandedCommit.index,
				highlighted !== null && !highlighted.vertices.has(i),
				overListener,
				outListener,
				clickListener
			);
		}

		const commitElems = getCommitElems();
		for (i = 0; i < commitElems.length; i++) {
			alterClass(
				commitElems[i],
				CLASS_LINE_HISTORY_FADED,
				highlighted !== null &&
					!highlighted.vertices.has(parseInt(commitElems[i].dataset.id!))
			);
		}

		if (this.group !== null) this.svg.removeChild(this.group);
		this.svg.appendChild(group);
		this.group = group;
		this.setDimensions(contentWidth, this.getHeight(expandedCommit));
		this.applyMaxWidth(contentWidth);
		this.closeTooltip();
	}

	/* Line History Highlighting */

	/**
	 * Toggle highlighting the history of the line of a vertex (the vertex and all of its first-parent ancestors).
	 * @param id The id of the vertex.
	 */
	public toggleHighlightedLine(id: number) {
		this.highlightedLineVertex = this.highlightedLineVertex === id ? -1 : id;
		this.render(this.renderedExpandedCommit);
	}

	/**
	 * Clear the highlighted line history.
	 * @returns TRUE => A highlighted line history was cleared, FALSE => No line history was highlighted.
	 */
	public clearHighlightedLine() {
		if (this.highlightedLineVertex === -1) return false;
		this.highlightedLineVertex = -1;
		this.render(this.renderedExpandedCommit);
		return true;
	}

	/**
	 * Get the vertices and edges in the history of the highlighted line, by following first parents from the highlighted vertex.
	 * @returns The vertices & edges, or NULL if no line is highlighted.
	 */
	private getHighlightedLineHistory(): { vertices: Set<number>; edges: Set<string> } | null {
		if (this.highlightedLineVertex < 0 || this.highlightedLineVertex >= this.vertices.length)
			return null;
		const vertices = new Set<number>(),
			edges = new Set<string>();
		let vertex: Vertex | null = this.vertices[this.highlightedLineVertex];
		while (vertex !== null && vertex.id !== NULL_VERTEX_ID && !vertices.has(vertex.id)) {
			vertices.add(vertex.id);
			const parents: ReadonlyArray<Vertex> = vertex.getParents();
			if (parents.length === 0) break;
			edges.add(vertex.id + ":" + parents[0].id);
			vertex = parents[0];
		}
		return { vertices: vertices, edges: edges };
	}

	/* Get */

	public getContentWidth() {
		let x = 0,
			i,
			p;
		for (i = 0; i < this.vertices.length; i++) {
			p = this.vertices[i].getNextPoint();
			if (p.x > x) x = p.x;
		}
		return 2 * this.config.grid.offsetX + (x - 1) * this.config.grid.x;
	}

	public getHeight(expandedCommit: ExpandedCommit | null) {
		return (
			this.vertices.length * this.config.grid.y +
			this.config.grid.offsetY -
			this.config.grid.y / 2 +
			(expandedCommit !== null ? this.config.grid.expandY : 0)
		);
	}

	public getVertexColours() {
		let colours = [],
			i;
		for (i = 0; i < this.vertices.length; i++) {
			colours[i] = this.vertices[i].getColour() % this.config.colours.length;
		}
		return colours;
	}

	public getWidthsAtVertices() {
		let widths = [],
			i;
		for (i = 0; i < this.vertices.length; i++) {
			widths[i] =
				this.config.grid.offsetX +
				this.vertices[i].getNextPoint().x * this.config.grid.x -
				2;
		}
		return widths;
	}

	/* Graph Queries */

	/**
	 * Determine whether a commit can be dropped.
	 * @param i Index of the commit to test.
	 * @returns TRUE => Commit can be dropped, FALSE => Commit can't be dropped
	 */
	public dropCommitPossible(i: number) {
		if (!this.vertices[i].hasParents()) {
			return false; // No parents
		}

		const chain: Vertex[] = [];
		let vertex = this.vertices[i];
		let reachable: boolean | null;
		for (;;) {
			const cached = this.dropReachability.get(vertex.id);
			if (cached !== undefined) {
				reachable = cached;
				break;
			}
			const children = vertex.getChildren();
			chain.push(vertex);
			if (vertex.isMerge() || children.length > 1) {
				reachable = null;
				break;
			}
			if (children.length === 0) {
				reachable = false;
				break;
			}
			vertex = children[0];
		}
		for (let j = chain.length - 1; j >= 0; j--) {
			if (reachable === false && this.commits[chain[j].id].hash === this.commitHead)
				reachable = true;
			this.dropReachability.set(chain[j].id, reachable);
		}
		return reachable === true;
	}

	private getAllChildren(i: number) {
		const visited = new Set<number>();
		const pending = [this.vertices[i]];
		while (pending.length > 0) {
			const vertex = pending.pop()!;
			if (visited.has(vertex.id)) continue;
			visited.add(vertex.id);
			for (const child of vertex.getChildren()) pending.push(child);
		}
		return Array.from(visited).sort((a, b) => a - b);
	}

	public getMutedCommits(currentHash: string | null) {
		const muted = [];
		for (let i = 0; i < this.commits.length; i++) {
			muted[i] = false;
		}

		// Mute any merge commits if the Extension Setting is enabled
		if (this.muteConfig.mergeCommits) {
			for (let i = 0; i < this.commits.length; i++) {
				if (this.vertices[i].isMerge() && this.commits[i].stash === null) {
					// The commit is a merge, and is not a stash
					muted[i] = true;
				}
			}
		}

		// Mute any commits that are not ancestors of the commit head if the Extension Setting is enabled, and the head commit is in the graph
		if (
			this.muteConfig.commitsNotAncestorsOfHead &&
			currentHash !== null &&
			typeof this.commitLookup[currentHash] === "number"
		) {
			const ancestor = new Set<number>();
			const pending = [this.vertices[this.commitLookup[currentHash]]];
			while (pending.length > 0) {
				const vertex = pending.pop()!;
				if (vertex.id === NULL_VERTEX_ID || ancestor.has(vertex.id)) continue;
				ancestor.add(vertex.id);
				for (const parent of vertex.getParents()) pending.push(parent);
			}

			for (let i = 0; i < this.commits.length; i++) {
				if (
					!ancestor.has(i) &&
					(this.commits[i].stash === null ||
						this.commits[i].parents.length === 0 ||
						typeof this.commitLookup[this.commits[i].parents[0]] !== "number" ||
						!ancestor.has(this.commitLookup[this.commits[i].parents[0]]))
				) {
					// Commit i is not an ancestor of currentHash, or a stash based on an ancestor of currentHash
					muted[i] = true;
				}
			}
		}

		return muted;
	}

	public getPathFilterDimmedCommits(): boolean[] {
		const dimmed: boolean[] = [];
		for (let i = 0; i < this.commits.length; i++) {
			dimmed[i] = !this.commits[i].isPathFilterMatch;
		}
		return dimmed;
	}

	/**
	 * Get the index of the first parent of the commit at the specified index.
	 * @param i The index of the commit.
	 * @returns The index of the first parent, or -1 if there is no parent.
	 */
	public getFirstParentIndex(i: number) {
		const parents = this.vertices[i].getParents();
		return parents.length > 0 ? parents[0].id : -1;
	}

	/**
	 * Get the index of the alternative parent of the commit at the specified index.
	 * @param i The index of the commit.
	 * @returns The index of the alternative parent, or -1 if there is no parent.
	 */
	public getAlternativeParentIndex(i: number) {
		const parents = this.vertices[i].getParents();
		return parents.length > 1 ? parents[1].id : parents.length === 1 ? parents[0].id : -1;
	}

	/**
	 * Get the index of the first child of the commit at the specified index.
	 * @param i The index of the commit.
	 * @returns The index of the first child, or -1 if there is no child.
	 */
	public getFirstChildIndex(i: number) {
		const children = this.vertices[i].getChildren();
		if (children.length > 1) {
			// The vertex has multiple children
			const branch = this.vertices[i].getBranch();
			let childOnSameBranch: Vertex | undefined;
			if (
				branch !== null &&
				(childOnSameBranch = children.find(child => child.isOnThisBranch(branch)))
			) {
				// If a child could be found on the same branch as the vertex
				return childOnSameBranch.id;
			} else {
				// No child could be found on the same branch as the vertex
				return Math.max(...children.map(child => child.id));
			}
		} else if (children.length === 1) {
			// The vertex has a single child
			return children[0].id;
		} else {
			// The vertex has no children
			return -1;
		}
	}

	/**
	 * Get the index of the alternative child of the commit at the specified index.
	 * @param i The index of the commit.
	 * @returns The index of the alternative child, or -1 if there is no child.
	 */
	public getAlternativeChildIndex(i: number) {
		const children = this.vertices[i].getChildren();
		if (children.length > 1) {
			// The vertex has multiple children
			const branch = this.vertices[i].getBranch();
			let childOnSameBranch: Vertex | undefined;
			if (
				branch !== null &&
				(childOnSameBranch = children.find(child => child.isOnThisBranch(branch)))
			) {
				// If a child could be found on the same branch as the vertex
				return Math.max(
					...children.filter(child => child !== childOnSameBranch).map(child => child.id)
				);
			} else {
				// No child could be found on the same branch as the vertex
				const childIndexes = children.map(child => child.id).sort();
				return childIndexes[childIndexes.length - 2];
			}
		} else if (children.length === 1) {
			// The vertex has a single child
			return children[0].id;
		} else {
			// The vertex has no children
			return -1;
		}
	}

	/* Width Adjustment Methods */

	public limitMaxWidth(maxWidth: number) {
		this.maxWidth = maxWidth;
		this.applyMaxWidth(this.getContentWidth());
	}

	private setDimensions(contentWidth: number, height: number) {
		this.setSvgWidth(contentWidth);
		this.svg.setAttribute("height", height.toString());
		this.maskRect.setAttribute("width", contentWidth.toString());
		this.maskRect.setAttribute("height", height.toString());
	}

	private applyMaxWidth(contentWidth: number) {
		this.setSvgWidth(contentWidth);
		let offset1 = this.maxWidth > -1 ? (this.maxWidth - 12) / contentWidth : 1;
		let offset2 = this.maxWidth > -1 ? this.maxWidth / contentWidth : 1;
		this.gradientStop1.setAttribute("offset", offset1.toString());
		this.gradientStop2.setAttribute("offset", offset2.toString());
	}

	private setSvgWidth(contentWidth: number) {
		let width = this.maxWidth > -1 ? Math.min(contentWidth, this.maxWidth) : contentWidth;
		this.svg.setAttribute("width", width.toString());
	}

	/* Graph Layout Methods */

	private determinePath(startAt: number) {
		let i = startAt;
		let vertex = this.vertices[i],
			parentVertex = this.vertices[i].getNextParent(),
			curVertex;
		let lastPoint = vertex.isNotOnBranch() ? vertex.getNextPoint() : vertex.getPoint(),
			curPoint;

		if (
			parentVertex !== null &&
			parentVertex.id !== NULL_VERTEX_ID &&
			vertex.isMerge() &&
			!vertex.isNotOnBranch() &&
			!parentVertex.isNotOnBranch()
		) {
			// Branch is a merge between two vertices already on branches
			let foundPointToParent = false,
				parentBranch = parentVertex.getBranch()!;
			for (i = startAt + 1; i < this.vertices.length; i++) {
				curVertex = this.vertices[i];
				curPoint = curVertex.getPointConnectingTo(parentVertex, parentBranch); // Check if there is already a point connecting the ith vertex to the required parent
				if (curPoint !== null) {
					foundPointToParent = true; // Parent was found
				} else {
					curPoint = curVertex.getNextPoint(); // Parent couldn't be found, choose the next available point for the vertex
				}
				parentBranch.addLine(
					lastPoint,
					curPoint,
					vertex.getIsCommitted(),
					!foundPointToParent && curVertex !== parentVertex
						? lastPoint.x < curPoint.x
						: true,
					vertex.hasSyntheticParent(),
					vertex.id,
					parentVertex.id
				);
				curVertex.registerUnavailablePoint(curPoint.x, parentVertex, parentBranch);
				lastPoint = curPoint;

				if (foundPointToParent) {
					vertex.registerParentProcessed();
					break;
				}
			}
			if (!foundPointToParent) {
				// Parent is on a branch but unreachable via existing connection points
				// (can happen with rewritten parent topologies in path-filtered mode).
				vertex.registerParentProcessed();
			}
		} else {
			// Branch is normal
			let branch = new Branch(this.getAvailableColour(startAt));
			vertex.addToBranch(branch, lastPoint.x);
			vertex.registerUnavailablePoint(lastPoint.x, vertex, branch);
			if (parentVertex === null) {
				// No parents - end branch at this vertex (e.g., truncated commit in path-filtered mode)
				branch.setEnd(startAt);
				this.branches.push(branch);
				this.availableColours[branch.getColour()] = startAt;
				return;
			}
			for (i = startAt + 1; i < this.vertices.length; i++) {
				curVertex = this.vertices[i];
				curPoint =
					parentVertex === curVertex && !parentVertex.isNotOnBranch()
						? curVertex.getPoint()
						: curVertex.getNextPoint();
				branch.addLine(
					lastPoint,
					curPoint,
					vertex.getIsCommitted(),
					lastPoint.x < curPoint.x,
					vertex.hasSyntheticParent(),
					vertex.id,
					parentVertex.id
				);
				curVertex.registerUnavailablePoint(curPoint.x, parentVertex, branch);
				lastPoint = curPoint;

				if (parentVertex === curVertex) {
					// The parent of <vertex> has been reached, progress <vertex> and <parentVertex> to continue building the branch
					vertex.registerParentProcessed();
					let parentVertexOnBranch = !parentVertex.isNotOnBranch();
					parentVertex.addToBranch(branch, curPoint.x);
					vertex = parentVertex;
					parentVertex = vertex.getNextParent();
					if (parentVertex === null || parentVertexOnBranch) {
						// There are no more parent vertices, or the parent was already on a branch
						break;
					}
				}
			}
			if (i === this.vertices.length && parentVertex !== null) {
				// Vertex is the last in the graph, so no more branch can be formed to the parent
				if (parentVertex.id === NULL_VERTEX_ID && this.pathFilterActive) {
					// Draw a short dashed continuation line below the last vertex
					const continuationPoint: Point = { x: lastPoint.x, y: this.vertices.length };
					branch.addLine(
						lastPoint,
						continuationPoint,
						vertex.getIsCommitted(),
						true,
						true,
						vertex.id,
						parentVertex.id
					);
				}
				vertex.registerParentProcessed();
			}
			branch.setEnd(i);
			this.branches.push(branch);
			this.availableColours[branch.getColour()] = i;
		}
	}

	private getAvailableColour(startAt: number) {
		for (let i = 0; i < this.availableColours.length; i++) {
			if (startAt > this.availableColours[i]) {
				return i;
			}
		}
		this.availableColours.push(0);
		return this.availableColours.length - 1;
	}

	/* Vertex Info */

	private vertexOver(event: MouseEvent) {
		if (event.target === null) return;
		this.closeTooltip();

		const vertexElem = <HTMLElement>event.target;
		const id = parseInt(vertexElem.dataset.id!);
		this.tooltipId = id;
		const commitElem = findCommitElemWithId(getCommitElems(), id);
		if (commitElem !== null) commitElem.classList.add(CLASS_GRAPH_VERTEX_ACTIVE);

		if (id < this.commits.length && this.commits[id].hash !== UNCOMMITTED) {
			// Only show tooltip for commits (not the uncommitted changes)
			this.tooltipTimeout = setTimeout(() => {
				this.tooltipTimeout = null;
				let vertexScreenY = vertexElem.getBoundingClientRect().top + 4; // Get center of the circle
				if (vertexScreenY >= 5 && vertexScreenY <= this.viewElem.clientHeight - 5) {
					// Vertex is completely visible on the screen (not partially off)
					this.tooltipVertex = vertexElem;
					closeDialogAndContextMenu();
					this.showTooltip(id, vertexScreenY);
				}
			}, 100);
		}
	}

	private vertexClick(event: MouseEvent) {
		if (event.target === null) return;
		const id = parseInt((<HTMLElement>event.target).dataset.id!);
		if (isNaN(id)) return;
		event.stopPropagation();
		this.toggleHighlightedLine(id);
	}

	private vertexOut(event: MouseEvent) {
		if (event.target === null) return;
		this.closeTooltip();
	}

	private showTooltip(id: number, vertexScreenY: number) {
		if (this.tooltipVertex !== null) {
			this.tooltipVertex.setAttribute(
				"r",
				this.tooltipVertex.classList.contains("stashOuter") ? "5.5" : "5"
			);
		}

		const children = this.getAllChildren(id);
		let heads: string[] = [],
			remotes: GG.GitCommitRemote[] = [],
			stashes: string[] = [],
			tags: string[] = [],
			childrenIncludesHead = false;
		for (let i = 0; i < children.length; i++) {
			let commit = this.commits[children[i]];
			for (let j = 0; j < commit.heads.length; j++) heads.push(commit.heads[j]);
			for (let j = 0; j < commit.remotes.length; j++) remotes.push(commit.remotes[j]);
			for (let j = 0; j < commit.tags.length; j++) tags.push(commit.tags[j].name);
			if (commit.stash !== null) stashes.push(getStashName(commit.stash.selector));
			if (commit.hash === this.commitHead) childrenIncludesHead = true;
		}

		const getLimitedRefs = (htmlRefs: string[]) => {
			if (htmlRefs.length > 10)
				htmlRefs.splice(5, htmlRefs.length - 10, " " + ELLIPSIS + " ");
			return htmlRefs.join("");
		};

		let html =
			`<div class="graphTooltipTitle">${ui("Commit ", "提交 ")}` +
			abbrevCommit(this.commits[id].hash) +
			"</div>";
		if (this.commitHead !== null && typeof this.commitLookup[this.commitHead] === "number") {
			html +=
				`<div class="graphTooltipSection">${ui("This commit is ", "此提交")}` +
				(childrenIncludesHead ? "" : ui("<b><i>not</i></b> ", "<b>不</b>")) +
				`${ui("included in ", "包含于 ")}<span class="graphTooltipRef">HEAD</span></div>`;
		}
		if (heads.length > 0 || remotes.length > 0) {
			let branchLabels = getBranchLabels(heads, remotes),
				htmlRefs: string[] = [];
			branchLabels.heads.forEach(head => {
				let html = head.remotes.reduce(
					(prev, remote) =>
						prev +
						'<span class="graphTooltipCombinedRef">' +
						escapeHtml(remote) +
						"</span>",
					""
				);
				htmlRefs.push(
					'<span class="graphTooltipRef">' + escapeHtml(head.name) + html + "</span>"
				);
			});
			branchLabels.remotes.forEach(remote =>
				htmlRefs.push(
					'<span class="graphTooltipRef">' + escapeHtml(remote.name) + "</span>"
				)
			);
			html +=
				`<div class="graphTooltipSection">${ui("Branches: ", "分支：")}` +
				getLimitedRefs(htmlRefs) +
				"</div>";
		}
		if (tags.length > 0) {
			let htmlRefs = tags.map(
				tag => '<span class="graphTooltipRef">' + escapeHtml(tag) + "</span>"
			);
			html +=
				`<div class="graphTooltipSection">${ui("Tags: ", "标签：")}` +
				getLimitedRefs(htmlRefs) +
				"</div>";
		}
		if (stashes.length > 0) {
			let htmlRefs = stashes.map(
				stash => '<span class="graphTooltipRef">' + escapeHtml(stash) + "</span>"
			);
			html +=
				`<div class="graphTooltipSection">${ui("Stashes: ", "贮藏：")}` +
				getLimitedRefs(htmlRefs) +
				"</div>";
		}

		const point = this.vertices[id].getPoint(),
			color =
				"var(--git-graph-color" +
				(this.vertices[id].getColour() % this.config.colours.length) +
				")";
		const anchor = document.createElement("div"),
			pointer = document.createElement("div"),
			content = document.createElement("div"),
			shadow = document.createElement("div");
		const pixel: Pixel = {
			x: point.x * this.config.grid.x + this.config.grid.offsetX,
			y:
				point.y * this.config.grid.y +
				this.config.grid.offsetY +
				(this.expandedCommitIndex > -1 && id > this.expandedCommitIndex
					? this.config.grid.expandY
					: 0),
		};

		anchor.setAttribute("id", "graphTooltip");
		anchor.style.opacity = "0";
		pointer.setAttribute("id", "graphTooltipPointer");
		pointer.style.backgroundColor = color;
		content.setAttribute("id", "graphTooltipContent");
		content.style.borderColor = color;
		content.innerHTML = html;
		content.style.maxWidth =
			Math.min(this.contentElem.getBoundingClientRect().width - pixel.x - 35, 600) + "px"; // Tooltip Offset [23px] + Tooltip Border [2 * 2px] + Right Page Margin [8px] = 35px
		shadow.setAttribute("id", "graphTooltipShadow");
		anchor.appendChild(shadow);
		anchor.appendChild(pointer);
		anchor.appendChild(content);
		anchor.style.left = pixel.x + "px";
		anchor.style.top = pixel.y + "px";
		this.contentElem.appendChild(anchor);
		this.tooltipElem = anchor;

		let tooltipRect = content.getBoundingClientRect();
		let relativeOffset = -tooltipRect.height / 2; // Center the tooltip vertically on the vertex
		if (vertexScreenY + relativeOffset + tooltipRect.height > this.viewElem.clientHeight - 4) {
			// Not enough height below the vertex to fit the vertex, shift it up.
			relativeOffset = this.viewElem.clientHeight - vertexScreenY - 4 - tooltipRect.height;
		}
		if (vertexScreenY + relativeOffset < 4) {
			// Not enough height above the vertex to fit the tooltip, shift it down.
			relativeOffset = -vertexScreenY + 4;
		}
		pointer.style.top = -relativeOffset + "px";
		anchor.style.top = pixel.y + relativeOffset + "px";
		shadow.style.width = tooltipRect.width + "px";
		shadow.style.height = tooltipRect.height + "px";
		anchor.style.opacity = "1";
	}

	private closeTooltip() {
		if (this.tooltipId > -1) {
			const commitElem = findCommitElemWithId(getCommitElems(), this.tooltipId);
			if (commitElem !== null) commitElem.classList.remove(CLASS_GRAPH_VERTEX_ACTIVE);
			this.tooltipId = -1;
		}

		if (this.tooltipElem !== null) {
			this.tooltipElem.remove();
			this.tooltipElem = null;
		}

		if (this.tooltipTimeout !== null) {
			clearTimeout(this.tooltipTimeout);
			this.tooltipTimeout = null;
		}

		if (this.tooltipVertex !== null) {
			this.tooltipVertex.setAttribute(
				"r",
				this.tooltipVertex.classList.contains("stashOuter") ? "4.5" : "4"
			);
			this.tooltipVertex = null;
		}
	}
}
