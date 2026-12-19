// 静态命令、选项和枚举编译进脚本. 只有包名位置才启动隐藏查询.
"use strict";

const { targetOptions, planOptions } = require("./options");
const shells = ["bash", "zsh", "fish", "powershell", "elvish"];
const providers = {
	install: "install",
	fetch: "install",
	uninstall: "uninstall",
	rebuild: "rebuild",
	"approve-scripts": "review",
	"deny-scripts": "review",
	link: "directory",
	completions: "shell",
	why: "install",
	view: "install",
	config: "config",
	cache: "cache",
};

function planFlags(options) {
	return [
		...planOptions,
		...(options.install.alias.ws ? ["--ws", "--workspaces", "--workspace="] : []),
	];
}

function variants(name, options) {
	return {
		base: flags(name, options),
		preview:
			name === "install"
				? ["-h", "--help", ...planFlags(options), "--from-package-lock="]
				: ["--package=", ...targetOptions],
		target: ["--package=", ...targetOptions.filter(flag => flag !== "--json")],
	};
}

function flags(name, options) {
	const { install, ignored, negative, tristate, basic, review } = options;
	const schema =
		{
			install,
			fetch: install,
			rebuild: install,
			update: options.update,
			uninstall: options.uninstall,
			link: options.link,
			prune: options.prune,
			"approve-scripts": review,
			"deny-scripts": review,
			completions: basic,
		}[name] || basic;
	if (
		!options[name] &&
		!["fetch", "rebuild", "approve-scripts", "deny-scripts", "completions"].includes(name)
	) {
		const hints = ["-h", "--help", "--json"];
		if (["cache", "migrate"].includes(name)) hints.push("--dry-run");
		if (["view", "ping"].includes(name)) hints.push("--registry=");
		if (name === "view") hints.push("--offline");
		if (name === "deps") return ["-h", "--help", ...planFlags(options)];
		return hints;
	}
	const omit = new Set([...ignored, "dangerously-allow-all-scripts", "pin", "loglevel"]);
	if (schema === review || name === "prune") omit.add("global");
	if (name === "approve-scripts") omit.add("all");
	if (name === "deny-scripts") omit.add("pending");
	if (name !== "update") omit.add("clean-only");
	if (name !== "install") omit.add("frozen-lockfile");
	const flags = schema.boolean.filter(key => !omit.has(key)).map(key => "--" + key);
	for (const key of schema.string || []) if (!omit.has(key)) flags.push("--" + key + "=");
	for (const [key, value] of Object.entries(schema.alias)) {
		if (!omit.has(value)) flags.push((key.length === 1 ? "-" : "--") + key);
	}
	if (schema === install) {
		for (const key of [...negative, ...tristate, "write"]) flags.push("--no-" + key);
	}
	if (name === "approve-scripts") flags.push("--no-pin");
	if (name === "install") {
		flags.push("--dry-run");
		if (install.alias.ws) flags.push("--workspace=");
	}
	if (name === "update") flags.push("--package=", "--dry-run");
	if (name === "fetch") {
		const allowed = new Set([
			"registry",
			"proxy",
			"https-proxy",
			"noproxy",
			"cafile",
			"no-strict-ssl",
			"offline",
			"prefer-offline",
			"refresh-cache",
			"no-cache",
			"cache-mode",
			"help",
			"version",
		]);
		return flags.filter(
			flag => allowed.has(flag.slice(2).replace(/=$/, "")) || /^-[rvh]$/.test(flag)
		);
	}
	return flags;
}

function render(shell, bin, list, options) {
	if (shell !== "bash" && shell !== "zsh")
		return require("./shells")(shell, bin, list, flags, providers, options, shells, variants);
	const bash = shell === "bash";
	const short = bin.slice(0, -2);
	const fn = "_easy_" + short;
	const names = cmd => [cmd.name, ...cmd.aliases];
	const commands = list.flatMap(names).join(" ");
	const cases = list
		.map(cmd => {
			const { base, preview, target } = variants(cmd.name, options);
			const dynamic =
				cmd.name === "install"
					? `[[ "$used" == *" --dry-run "* ]] && opts=(${preview.join(" ")});`
					: cmd.name === "update"
						? `if [[ "$used" == *" --dry-run "* ]]; then opts=(${preview.join(" ")}); elif [[ "$used" == *" --package "* ]]; then opts=(${target.join(" ")}); fi;`
						: "";
			return `        ${names(cmd).join("|")}) opts=(${base.join(" ")}); ${dynamic} mode=${providers[cmd.name] || "none"} ;;`;
		})
		.join("\n");
	const shortFlags = flags("install", options).join(" ");
	const start = bash
		? `    COMPREPLY=()
    local cur="\${COMP_WORDS[COMP_CWORD]}" prev="\${COMP_WORDS[COMP_CWORD-1]}" index=$COMP_CWORD
    local entry="\${COMP_WORDS[0]##*/}" cmd="\${COMP_WORDS[1]}" before="\${COMP_LINE:0:COMP_POINT}"
    local token="\${before##*[[:space:]]}"
    [[ "$token" == *:* ]] && return 0
    local -a prior=("\${COMP_WORDS[@]:1:COMP_CWORD-1}")
    if [[ "$token" == *@* && "$token" != *=* && "$COMP_WORDBREAKS" == *@* ]]; then
        cur="$token"
        trim="\${token%"$2"}"
    fi
    if [[ "$prev" == = && $index -ge 2 ]]; then
        prev="\${COMP_WORDS[COMP_CWORD-2]}"
        joined=1
    elif [[ "$cur" == --*=* && "$COMP_WORDBREAKS" == *=* ]]; then
        prev="\${cur%%=*}"
        cur="\${cur#*=}"
        joined=1
    elif [[ "$cur" == = ]]; then
        cur=""
        joined=1
    fi`
		: `    setopt localoptions noshwordsplit
    local cur="$PREFIX" prev="$words[CURRENT-1]" index=$((CURRENT-1))
    local entry="\${words[1]:t}" cmd="$words[2]"
    local -a prior
    prior=("\${(@)words[2,CURRENT-1]}")`;
	const file = bash
		? `        local kind=-f quote=""
        case "$before" in
            *'="'*|*"='"*) quote=1 ;;
        esac
        [[ "$mode" == directory ]] && kind=-d
        cur="\${cur#\\"}"
        cur="\${cur#\\'}"
        while IFS= read -r item; do
            [[ -d "$item" ]] && item="$item/"
            if [[ -n "$quote" ]]; then
                [[ "$item" == *[![:alnum:]._/\\ +@-]* ]] && continue
            else
                printf -v item '%q' "$item"
            fi
            COMPREPLY+=("$head$item")
        done < <(compgen "$kind" -- "$cur")
        type compopt >/dev/null 2>&1 && compopt -o nospace
        return 0`
		: `        [[ -n "$head" ]] && compset -P '*='
        if [[ "$mode" == directory ]]; then _files -/; else _files; fi
        return`;
	const finish = bash
		? `    COMPREPLY=("\${matches[@]}")
    if [[ "\${COMPREPLY[0]}" == *= ]] && type compopt >/dev/null 2>&1; then
        compopt -o nospace
    fi
    return 0
}
if type compopt >/dev/null 2>&1; then
    complete -F ${fn} ${short} ${bin}
else
    complete -o nospace -F ${fn} ${short} ${bin}
fi`
		: `    (( \${#matches} )) || return 1
    if [[ "$matches[1]" == *= ]]; then compadd -S '' -- "\${matches[@]}"
    else compadd -- "\${matches[@]}"; fi
}
compdef ${fn} ${short} ${bin}`;

	return `${fn}() {
    local joined=0 trim=""
${start}
    local mode=none item head="" used=" " values="" key=""
    local -a opts candidates matches
    opts=()
    candidates=()
    matches=()
    for item in "\${prior[@]}"; do
        [[ "$item" == -- ]] && return 0
        case "$item" in
            -g) used="$used--global " ;;
            --*) used="$used\${item%%=*} " ;;
        esac
    done
    if [[ "$entry" == ${short} ]]; then cmd=short
    elif [[ "$index" == 1 ]]; then cmd=root
    elif [[ "$cmd" == help && "$index" == 2 ]]; then cmd=help
    elif [[ "$cmd" == help ]]; then return 0
    fi
    case "$cmd" in
        short) opts=(${shortFlags}); mode=install ;;
        root) candidates=(${commands} help); opts=(-h --help -v --version) ;;
        help) candidates=(${commands}) ;;
${cases}
        *) return 0 ;;
    esac
    if [[ "$cur" == --*=* ]]; then
        key="\${cur%%=*}"
        head="$key="
        cur="\${cur#*=}"
        joined=1
    else
        case "$prev" in
            --workspace|--package) [[ "$joined" == 1 ]] || return 0; key="$prev" ;;
            -r|${options.install.string.map(name => "--" + name).join("|")}) key="$prev" ;;
        esac
    fi
    if [[ -n "$key" ]]; then
        case " \${opts[*]} " in *" $key= "*) ;; *) return 0 ;; esac
        case "$key" in
            --write|--only|--include|--omit|--exclude)
                if [[ "$key" == --write ]]; then
                    [[ "$cur" == *,* || "$joined" == 0 ]] && return 0
                elif [[ "$cur" == *,* ]]; then
                    values="\${cur%,*},"
                    head="$head$values"
                    cur="\${cur##*,}"
                fi
                candidates=(prod dev optional peer)
                mode=enum ;;
            --cache-mode) candidates=(${options.cacheModes.join(" ")}); mode=enum ;;
            --prefix) mode=directory ;;
            --workspace) mode=workspace ;;
            --package) mode=uninstall ;;
            --from-package-lock|--cafile) mode=file ;;
            *) return 0 ;;
        esac
    elif [[ "$cur" == -* ]]; then
        mode=flags
        candidates=("\${opts[@]}")
    elif [[ "$mode" == shell ]]; then
        candidates=(${shells.join(" ")})
    elif [[ "$mode" == cache ]]; then
        candidates=(status verify clean)
    elif [[ "$mode" == config ]]; then
        if [[ "$prev" == get ]]; then candidates=(registry cache cache-mode lockfile)
        else candidates=(list get); fi
    fi
    case "$mode" in
      directory|file)
${file}
        ;;
      install|uninstall|review|rebuild|workspace)
        [[ "$used" == *" --global "* || "$cur" == *[!a-zA-Z0-9@._+/-]* ]] && return 0
        while IFS= read -r item; do
            [[ "$item" == *[!a-zA-Z0-9@._+/-]* ]] || candidates+=("$item")
        done < <(printf '%s\\0' 1 "$mode" "$cur" | command ${bin} --_complete 2>/dev/null)
        ;;
    esac
    for item in "\${candidates[@]}"; do
        [[ "$item" == "$cur"* ]] || continue
        [[ "$item" == --workspace= && "$cur" == --w* && "$cur" != --workspace ]] && continue
        [[ ",$values" == *",$item,"* ]] && continue
        if [[ "$mode" == flags ]]; then
            case "$item" in
                --workspace=|--package=|${options.multi.map(name => "--" + name + "=").join("|")}) ;;
                *) [[ "$used" == *" \${item%=} "* ]] && continue ;;
            esac
            case "$item" in
                --offline) [[ "$used" == *" --no-cache "* ]] && continue ;;
                --no-cache) [[ "$used" == *" --offline "* ]] && continue ;;
                --no-lockfile|--from-package-lock=|--global|-g) [[ "$used" == *" --frozen-lockfile "* ]] && continue ;;
                --frozen-lockfile) [[ "$used" == *" --no-lockfile "* || "$used" == *" --global "* || "$used" == *" --from-package-lock "* ]] && continue ;;
            esac
        fi
        matches+=("$head\${item#"$trim"}")
    done
${finish}
`;
}

exports.generate = (args, bin, list, options) => {
	const usage = `Usage: ${bin} completions <${shells.join("|")}>`;
	if (args.length === 1 && ["-h", "--help"].includes(args[0])) return console.log(usage);
	if (args.length !== 1 || !shells.includes(args[0])) {
		console.error(usage);
		process.exitCode = 1;
		return;
	}
	process.stdout.write(render(args[0], bin, list, options));
};
