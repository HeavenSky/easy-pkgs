"use strict";

var names = new WeakMap();

function isUrlName(name) {
	return name.toLowerCase() === "url";
}

function isUrlStart(source, start, name, allowPrefix) {
	if (!isUrlName(name)) return false;
	var previous = source.charAt(start - 1);
	if (!/[-\\\w\u0080-\uffff]/.test(previous)) return true;
	if (previous !== "-" || !allowPrefix) return false;
	var index = start - 2;
	while (index >= 0 && /[-\w\u0080-\uffff]/.test(source.charAt(index))) index--;
	return source.charAt(index + 1) === "-";
}

function isQuoted(source, start) {
	var index = start;
	while (index < source.length) {
		var character = source.charAt(index);
		if (/[ \t\r\n\f]/.test(character)) index++;
		else if (character === "/" && source.charAt(index + 1) === "*") {
			var close = source.indexOf("*/", index + 2);
			if (close === -1) return false;
			index = close + 2;
		} else return character === '"' || character === "'";
	}
	return false;
}

function setName(node, name) {
	if (name !== "url") names.set(node, name);
	return node;
}

function getName(node) {
	return names.get(node) || "url";
}

module.exports = {
	isUrlName: isUrlName,
	isUrlStart: isUrlStart,
	isQuoted: isQuoted,
	setName: setName,
	getName: getName,
};
