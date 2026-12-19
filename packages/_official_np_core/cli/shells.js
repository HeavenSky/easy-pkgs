// Fish、PowerShell 和 Elvish 只渲染相同的命令描述. 动态查询与 Bash/Zsh 共用候选协议.
"use strict";

const quote = value => "'" + value + "'";
const join = values => values.map(quote).join(" ");

module.exports = function render(shell, bin, list, flags, providers, options, shells, variants) {
	const short = bin.slice(0, -2);
	const fn = "_easy_" + short;
	const names = list.flatMap(cmd => [cmd.name, ...cmd.aliases]);
	const table = list.map(({ name, aliases }) => {
		const values = flags(name, options);
		if (name === "completions") values.push(...shells);
		if (name === "cache") values.push("status", "verify", "clean");
		if (name === "config")
			values.push("list", "get", "registry", "cache", "cache-mode", "lockfile");
		return { keys: [name, ...aliases], values, mode: providers[name] };
	});
	table.push(
		{ keys: ["short"], values: flags("install", options), mode: "install" },
		{ keys: ["root"], values: [...names, "help", "--help", "--version"] },
		{ keys: ["help"], values: names }
	);
	function expand(values) {
		values = [...values];
		for (const flag of values.slice()) {
			if (flag === "--cache-mode=")
				for (const mode of options.cacheModes) values.push(flag + mode);
			if (/^--(write|only|omit|include|exclude)=$/.test(flag)) {
				for (const type of ["prod", "dev", "optional", "peer"]) values.push(flag + type);
			}
		}
		return values;
	}
	for (const row of table) {
		if (!["install", "uninstall", "rebuild", "review"].includes(row.mode)) row.mode = "";
		row.values = expand(row.values);
	}
	const installPreview = expand(variants("install", options).preview);
	const updatePreview = expand(variants("update", options).preview);
	const updateTarget = expand(variants("update", options).target);

	if (shell === "fish") {
		const cases = table
			.map(
				({ keys, values, mode }) =>
					`        case ${join(keys)}
            set values ${join(values)}
            set mode '${mode}'`
			)
			.join("\n");
		return `function ${fn}
    set -l words (commandline -opc)
    set -l cur (commandline -ct)
    contains -- -- $words; and return
    set -l cmd short
    if test "$words[1]" = "${bin}"
        set cmd root
        if test (count $words) -ge 2
            set cmd $words[2]
        end
    end
    set -l mode ''
    set -l values
    switch "$cmd"
${cases}
    end
    if contains -- "$cmd" install i add; and contains -- --dry-run $words
        set values ${join(installPreview)}
    else if contains -- "$cmd" update up upgrade
        if contains -- --dry-run $words
            set values ${join(updatePreview)}
        else if string match -q -- '--package=*' $words
            set values ${join(updateTarget)}
        end
    end
    printf '%s\\n' $values
    if test -n "$mode"; and string match -qr '^[a-zA-Z0-9@._+/-]*$' -- "$cur"; and not string match -q -- '-*' "$cur"
        string match -qr '^(-r|--(https-proxy|proxy|registry|cafile|prefix|noproxy))$' -- "$words[-1]"; and return
        printf '%s\\0' 1 "$mode" "$cur" | command ${bin} --_complete 2>/dev/null
    end
end
complete -c ${short} -f -a '(${fn})'
complete -c ${bin} -f -a '(${fn})'
`;
	}

	if (shell === "powershell") {
		const cases = table
			.map(
				({ keys, values, mode }) =>
					`        { $_ -in @(${keys.map(quote).join(",")}) } { $values = @(${values.map(quote).join(",")}); $mode = '${mode}'; break }`
			)
			.join("\n");
		return `Register-ArgumentCompleter -Native -CommandName ${short},${bin} -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $words = @($commandAst.CommandElements | Where-Object { $_.Extent.StartOffset -lt $cursorPosition } | ForEach-Object { $_.Extent.Text })
    if ($words -contains '--') { return }
    $cmd = 'short'
    if ($words[0] -eq '${bin}') {
        $cmd = 'root'
        if ($words.Count -gt 2 -or ($words.Count -eq 2 -and !$wordToComplete)) { $cmd = $words[1] }
    }
    $mode = ''
    $values = @()
    switch ($cmd) {
${cases}
    }
    if ($cmd -in @('install','i','add') -and $words -contains '--dry-run') {
        $values = @(${installPreview.map(quote).join(",")})
    } elseif ($cmd -in @('update','up','upgrade')) {
        if ($words -contains '--dry-run') { $values = @(${updatePreview.map(quote).join(",")}) }
        elseif (@($words | Where-Object { $_ -like '--package=*' }).Count) { $values = @(${updateTarget.map(quote).join(",")}) }
    }
    $prev = if ($wordToComplete) { $words[-2] } else { $words[-1] }
    if ($mode -and $wordToComplete -cmatch '^(?!-)[a-zA-Z0-9@._+/-]*$' -and $prev -notmatch '^(-r|--(https-proxy|proxy|registry|cafile|prefix|noproxy))$') {
        $end = [char]0
        $request = "1" + $end + $mode + $end + $wordToComplete + $end
        $OutputEncoding = [Text.UTF8Encoding]::new($false)
        if ($env:OS -eq 'Windows_NT') {
            $values += @($request | & ${bin} --_complete 2>$null)
        } elseif ($PWD.Provider.Name -eq 'FileSystem') {
            $start = [Diagnostics.ProcessStartInfo]::new('${bin}', '--_complete')
            $start.UseShellExecute = $false
            $start.WorkingDirectory = $PWD.ProviderPath
            $start.RedirectStandardInput = $true
            $start.RedirectStandardOutput = $true
            $start.RedirectStandardError = $true
            $child = $null
            try {
                $child = [Diagnostics.Process]::Start($start)
                $bytes = $OutputEncoding.GetBytes($request)
                $child.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
                $child.StandardInput.Close()
                $out = $child.StandardOutput.ReadToEndAsync()
                $null = $child.StandardError.ReadToEndAsync()
                if (!$child.WaitForExit(1500)) { $child.Kill(); return }
                if ($child.ExitCode -eq 0 -and $out.Wait(200)) { $values += $out.Result.Split([char]10) }
            } catch {
                return
            } finally {
                if ($child) { $child.Dispose() }
            }
        }
    }
    foreach ($v in $values) {
        if ($v -cmatch '^[a-zA-Z0-9@._+/=-]+$' -and $v.StartsWith($wordToComplete, [StringComparison]::Ordinal)) {
            $text = if ($v.StartsWith('@')) { "'" + $v + "'" } else { $v }
            [System.Management.Automation.CompletionResult]::new($text,$v,'ParameterValue',$v)
        }
    }
}
`;
	}

	const cases = table
		.map(
			({ keys, values, mode }) =>
				`    if (has-value [${join(keys)}] $cmd) {
        set values = [${join(values)}]
        set mode = '${mode}'
    }`
		)
		.join("\n");
	return `use re
fn ${fn} {|@words|
    if (has-value $words '--') { return }
    var cmd = short
    if (eq $words[0] '${bin}') {
        if (== (count $words) 2) { set cmd = root } else { set cmd = $words[1] }
    }
    var mode = ''
    var values = []
${cases}
    if (and (has-value [install i add] $cmd) (has-value $words --dry-run)) {
        set values = [${join(installPreview)}]
    } elif (has-value [update up upgrade] $cmd) {
        var targeted = no
        for word $words { if (re:match '^--package=' $word) { set targeted = yes } }
        if (has-value $words --dry-run) { set values = [${join(updatePreview)}] } elif (eq $targeted yes) { set values = [${join(updateTarget)}] }
    }
    put $@values
    var cur = $words[-1]
    if (and (not-eq $mode '') (re:match '^[a-zA-Z0-9@._+/-]*$' $cur) (not (re:match '^(-|--(https-proxy|proxy|registry|cafile|prefix|noproxy))' $words[-2]))) {
        if (has-external '${bin}') {
            e:printf '%s\\0' 1 $mode $cur | e:${bin} --_complete 2>/dev/null
        }
    }
}
set edit:completion:arg-completer[${short}] = $${fn}~
set edit:completion:arg-completer[${bin}] = $${fn}~
`;
};
