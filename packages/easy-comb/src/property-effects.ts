// 比较两条声明在层叠中可能覆盖的长写属性.
import { createRequire } from "node:module";
import { hasOwn } from "./compat.ts";

const properties: Record<string, { initial?: string | string[] }> = createRequire(import.meta.url)(
	"mdn-data/css/properties.json"
);
const effects = new Map<string, Set<string>>();
const resetOnly = new Map<string, string[]>([
	["animation", ["animation-range-start", "animation-range-end"]],
	["border", ["border-image"]],
	[
		"font",
		[
			"font-feature-settings",
			"font-kerning",
			"font-language-override",
			"font-optical-sizing",
			"font-size-adjust",
			"font-variation-settings",
		],
	],
	["mask", ["mask-border"]],
]);
const extraLonghands = new Map<string, string[]>([
	["background-repeat", ["background-repeat-x", "background-repeat-y"]],
	["background-position", ["background-position-x", "background-position-y"]],
	[
		"font-variant",
		[
			"font-variant-alternates",
			"font-variant-caps",
			"font-variant-east-asian",
			"font-variant-emoji",
			"font-variant-ligatures",
			"font-variant-numeric",
			"font-variant-position",
		],
	],
	["overflow", ["overflow-x", "overflow-y"]],
	["overscroll-behavior", ["overscroll-behavior-x", "overscroll-behavior-y"]],
	["text-decoration", ["text-decoration-thickness"]],
	["white-space", ["white-space-collapse", "text-wrap-mode", "white-space-trim"]],
]);
const aliases = new Map([
	["font-stretch", "font-width"],
	["grid-column-gap", "column-gap"],
	["grid-row-gap", "row-gap"],
	["page-break-after", "break-after"],
	["page-break-before", "break-before"],
	["page-break-inside", "break-inside"],
	["word-wrap", "overflow-wrap"],
]);
const prefixedAliases = new Set([
	"-webkit-animation",
	"-webkit-appearance",
	"-webkit-backface-visibility",
	"-webkit-background-size",
	"-webkit-border-radius",
	"-webkit-box-shadow",
	"-webkit-perspective",
	"-webkit-transform",
	"-webkit-transform-origin",
	"-webkit-transform-style",
	"-webkit-transition",
]);
const logicalGroups = new Map<string, Set<string>>();
const normalizedNames = new Map<string, string>();

function group(physical: string[], logical: string[]) {
	for (const name of logical) logicalGroups.set(name, new Set(physical));
}

for (const prefix of ["", "min-", "max-", "contain-intrinsic-"])
	group([prefix + "width", prefix + "height"], [prefix + "inline-size", prefix + "block-size"]);
for (const prefix of ["margin", "padding", "scroll-margin", "scroll-padding", "inset", "border"]) {
	const physical = ["top", "right", "bottom", "left"];
	const logical = ["block-start", "block-end", "inline-start", "inline-end"];
	for (const suffix of prefix === "border" ? ["-width", "-style", "-color"] : [""])
		group(
			physical.map(side => (prefix === "inset" ? side : prefix + "-" + side) + suffix),
			logical.map(side => prefix + "-" + side + suffix)
		);
}
group(
	[
		"border-top-left-radius",
		"border-top-right-radius",
		"border-bottom-left-radius",
		"border-bottom-right-radius",
	],
	[
		"border-start-start-radius",
		"border-start-end-radius",
		"border-end-start-radius",
		"border-end-end-radius",
	]
);
for (const name of ["overflow", "overscroll-behavior"])
	group([name + "-x", name + "-y"], [name + "-block", name + "-inline"]);

function normalize(property: string): string {
	if (property.startsWith("--")) return property;
	const prior = normalizedNames.get(property);
	if (prior !== undefined) return prior;
	const name = property.toLowerCase();
	const unprefixed = name.replace(/^-(?:webkit|moz|ms|o|khtml)-/, "");
	const key =
		hasOwn(properties, unprefixed) && (hasOwn(properties, name) || prefixedAliases.has(name))
			? unprefixed
			: name;
	const normalized = aliases.get(key) ?? key;
	if (hasOwn(properties, key)) normalizedNames.set(property, normalized);
	return normalized;
}

function longhands(property: string): Set<string> {
	const name = normalize(property);
	const previous = effects.get(name);
	if (previous) return previous;
	const initial = hasOwn(properties, name) ? properties[name].initial : undefined;
	const members = [
		...(Array.isArray(initial) ? initial : []),
		...(extraLonghands.get(name) ?? []),
	];
	const result = new Set<string>();
	effects.set(name, result);
	if (!members.length) result.add(name);
	for (const member of [...members, ...(resetOnly.get(name) ?? [])])
		for (const leaf of longhands(member)) result.add(leaf);
	return result;
}

export function propertiesConflict(first: string, second: string): boolean {
	if (first === "*" || second === "*") return true;
	const leftName = normalize(first);
	const rightName = normalize(second);
	if (leftName === "all" || rightName === "all") {
		const other = leftName === "all" ? rightName : leftName;
		return !other.startsWith("--") && other !== "direction" && other !== "unicode-bidi";
	}
	const right = longhands(rightName);
	for (const left of longhands(leftName)) {
		if (right.has(left)) return true;
		for (const property of right)
			if (logicalGroups.get(left)?.has(property) || logicalGroups.get(property)?.has(left))
				return true;
	}
	return false;
}
