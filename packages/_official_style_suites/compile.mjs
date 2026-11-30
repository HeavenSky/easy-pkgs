// 官方用例的 Sass 与 Less 编译上下文仅提供语料内的文件.
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { suiteDir } from "./fetch.mjs";

function entryUrl(entry) {
	return new URL("sass-spec://bundle/" + entry.split("/").map(encodeURIComponent).join("/"));
}

function sassImporter(c, source, corpusFiles) {
	const entry = entryUrl(c.entry ?? (c.syntax === "sass" ? "input.sass" : "input.scss"));
	const input = decodeURIComponent(entry.pathname.slice(1));
	const files = c.files ? new Map(c.files) : corpusFiles;
	const lookup = name => (name === input ? source : files.get(name));
	function match(name, extensions) {
		const dirname = path.posix.dirname(name);
		const basename = path.posix.basename(name);
		const names = basename.startsWith("_") ? [basename] : [basename, "_" + basename];
		const found = extensions
			.flatMap(ext => names.map(base => path.posix.join(dirname, base + ext)))
			.filter(candidate => lookup(candidate) !== undefined);
		if (found.length > 1) throw new Error("Ambiguous Sass corpus import.");
		return found[0];
	}
	function resolve(name, fromImport) {
		const extension = path.posix.extname(name);
		let candidate;
		if ([".scss", ".sass", ".css"].includes(extension)) {
			const base = name.slice(0, -extension.length);
			if (fromImport && extension !== ".css")
				candidate = match(base + ".import", [extension]);
			return candidate ?? match(base, [extension]);
		}
		if (fromImport) candidate = match(name, [".import.scss", ".import.sass"]);
		candidate ??= match(name, [".scss", ".sass"]) ?? match(name, [".css"]);
		if (fromImport) candidate ??= match(name + "/index", [".import.scss", ".import.sass"]);
		return (
			candidate ??
			match(name + "/index", [".scss", ".sass"]) ??
			match(name + "/index", [".css"])
		);
	}
	return {
		entry,
		importer: {
			canonicalize(url, { containingUrl, fromImport }) {
				const target = new URL(url, containingUrl ?? entry);
				if (
					target.protocol !== entry.protocol ||
					target.hostname !== entry.hostname ||
					target.search ||
					target.hash
				)
					return null;
				const relative = decodeURIComponent(target.pathname.slice(1));
				const fromRoot = decodeURIComponent(new URL(url, entryUrl("")).pathname.slice(1));
				const candidate =
					resolve(relative, fromImport) ??
					(relative === fromRoot ? undefined : resolve(fromRoot, fromImport));
				return candidate ? entryUrl(candidate) : null;
			},
			load(url) {
				const name = decodeURIComponent(url.pathname.slice(1));
				const contents = lookup(name);
				if (contents === undefined) return null;
				const syntax = name.endsWith(".sass")
					? "indented"
					: name.endsWith(".css")
						? "css"
						: "scss";
				return { contents, syntax };
			},
		},
	};
}

function inside(root, candidate) {
	const relative = path.relative(root, candidate);
	return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

export function makeCompiler(sass, less, corpusFiles = new Map()) {
	class CorpusFileManager extends less.FileManager {
		async loadFile(filename, directory, options) {
			return this.loadFileSync(filename, directory, options);
		}

		loadFileSync(filename, directory, options = {}) {
			if (
				options.mime === "application/javascript" ||
				path.isAbsolute(filename) ||
				/^(?:[a-z][a-z\d+.-]*:|[\\/]{2})/i.test(filename)
			)
				throw new Error("Less requires a relative corpus import.");
			const checkout = path.join(suiteDir("less"), "packages/test-data");
			const root = realpathSync(checkout);
			const file = path.resolve(directory, filename);
			const candidates = new Set([
				options.ext ? this.tryAppendExtension(file, options.ext) : file,
				file,
			]);
			for (const candidate of candidates) {
				if (!inside(checkout, candidate) && !inside(root, candidate))
					throw new Error("Less import is outside the corpus.");
				try {
					const resolved = realpathSync(candidate);
					if (!inside(root, resolved))
						throw new Error("Less import is outside the corpus.");
					if (!statSync(resolved).isFile()) continue;
					return {
						filename: resolved,
						contents: readFileSync(resolved, options.rawBuffer ? undefined : "utf8"),
					};
				} catch (error) {
					if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
				}
			}
			throw new Error("Less import was not found in the corpus.");
		}
	}
	const confinedLess = less.createFromEnvironment(
		less.environment,
		[new CorpusFileManager()],
		less.version.join(".")
	);
	confinedLess.PluginLoader = class {
		async loadPlugin() {
			throw new Error("Less plugins are disabled.");
		}
		loadPluginSync() {
			return { error: new Error("Less plugins are disabled.") };
		}
		evalPlugin() {
			throw new Error("Less plugins are disabled.");
		}
	};

	return async (c, source) => {
		if (c.syntax === "css") return source;
		if (c.syntax === "less") {
			const result = await confinedLess.render(source, {
				filename: c.file,
				javascriptEnabled: false,
				disablePluginRule: true,
			});
			return result.css;
		}
		const { entry, importer } = sassImporter(c, source, corpusFiles);
		return sass.compileString(source, {
			url: entry,
			importer,
			importers: [importer],
			syntax: c.syntax === "sass" ? "indented" : "scss",
			logger: sass.Logger.silent,
		}).css;
	};
}
