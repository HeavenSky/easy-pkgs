# 在无配置的交互式 Bash 和 Zsh 中按 Tab, 用无副作用的同名函数检查实际插入的参数.
import json
import os
import pathlib
import pty
import select
import signal
import sys
import socket
import subprocess
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
ENTRIES = ("np", "npd")


def expect(fd, expected):
    buf = bytearray()
    deadline = time.monotonic() + 5
    while expected.encode() not in buf:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([fd], [], [], remaining)[0]:
            raise AssertionError((expected, bytes(buf[-500:])))
        buf.extend(os.read(fd, 4096))


def check(shell, cwd, port):
    env = {
        "HOME": str(cwd), "PATH": str(cwd / "bin") + os.pathsep + os.environ["PATH"],
        "TERM": "xterm", "LC_ALL": "en_US.UTF-8", "HISTFILE": "/dev/null",
        "TMPDIR": str(cwd), "PS1": "test> ", "npm_registry": f"http://127.0.0.1:{port}",
    }
    for short in ENTRIES:
        cmd = short + "-x"
        script = subprocess.check_output(
            [cmd, "completions", shell], cwd=cwd, env=env, timeout=5
        )
        (cwd / (short + "." + shell)).write_bytes(script)
        for args in ([], ["unknown"], ["bash", "zsh"]):
            failed = subprocess.run([cmd, "completions", *args], cwd=cwd, env=env,
                                    capture_output=True, timeout=5)
            assert failed.returncode == 1 and not failed.stdout and b"Usage:" in failed.stderr
        for query, expected in [
            (b"1\0install\0in\0", b"insect\n"),
            (b"0\0install\0in\0", b""),
            (b"1\0install\0in\n\0", b""),
            (b"1\0install\0" + b"a" * 400 + b"\0", b""),
        ]:
            assert subprocess.check_output([cmd, "--_complete"], input=query, cwd=cwd,
                                           env=env, timeout=5) == expected
    def snapshot():
        return {p: (p.stat().st_size, p.stat().st_mtime_ns) for p in cwd.rglob("*")}

    before = snapshot()
    pid, fd = pty.fork()
    if not pid:
        os.chdir(cwd)
        args = ["--noprofile", "--norc"] if shell == "bash" else ["-f"]
        os.execve("/bin/" + shell, [shell, *args, "-i"], env)
    try:
        setup = "autoload -Uz compinit; compinit -i -D; bindkey -e; " if shell == "zsh" else "set -o emacs; "
        for short in ENTRIES:
            setup += f"source ./{short}.{shell}; "
            for cmd in (short, short + "-x"):
                setup += cmd + """() { printf 'RESULT<%s>\\n' "$*"; }; """
        os.write(fd, (setup + "printf 'READY%s\\n' done\n").encode())
        expect(fd, "READYdone")
        for short in ENTRIES:
            for args, value in [
                ("-x ins\t", "install"),
                ("-x help reb\t", "help rebuild"),
                ("-x cache ver\t", "cache verify"),
                ("-x deps --only=pr\t", "deps --only=prod"),
                ("-x install --j\t", "install --j"),
                ("-x install --dry-run --js\t", "install --dry-run --json"),
                ("-x update --js\t", "update --js"),
                ("-x update --package=insect --wo\t", "update --package=insect --wo"),
                ("-x update --package=insect --off\t", "update --package=insect --offline"),
                ("-x update --package=insect --dry-run --js\t", "update --package=insect --dry-run --json"),
                ("-x update --package=ins\t", "update --package=insect"),
                ("-x completions ba\t", "completions bash"),
                ("-x add --write=de\t", "add --write=dev"),
                ("-x install --omit=dev,op\t", "install --omit=dev,optional"),
                ("-x install --cache-mode=ar\t", "install --cache-mode=archive"),
                (" --cache-mode=ex\t", "--cache-mode=expanded"),
                ("-x rm @org/\t", "rm @org/pkg"),
                ("-x rebuild ins\t", "rebuild insect"),
                ("-x approve ins\t", "approve insect"),
                (" --write=pe\t", "--write=peer"),
                (" in\t", "insect"),
                ("-x install --write de\t", "install --write de"),
                ("-x install --dangerously\t", "install --dangerously"),
                (" @org/pkg@1.\t", "@org/pkg@1.2.3"),
                (' --prefix="./fold\t', "--prefix=./folder space" + ("/" if shell == "bash" else "")),
                (" --prefix=./fold\t", "--prefix=./folder space" + ("/" if shell == "bash" else "")),
                ("-x install --work\t", "install --workspaces" if short == "np" else "install --work"),
                ("-x install -- --wr\t", "install -- --wr"),
                ("-x install --proxy=in\t", "install --proxy=in"),
                ("-x ins --offline\x01" + "\x06" * (len(short) + 6) + "\t\x05", "install --offline"),
            ]:
                os.write(fd, (short + args + "\n").encode())
                expect(fd, "RESULT<" + value + ">")
        assert snapshot() == before
        print(shell, "四个入口 Tab 插入通过")
    finally:
        os.kill(pid, signal.SIGKILL)
        os.close(fd)
        os.waitpid(pid, 0)


def check_extra(shell, cwd, port):
    env = {
        "HOME": str(cwd), "PATH": str(cwd / "bin") + os.pathsep + os.environ["PATH"],
        "TMPDIR": str(cwd), "TERM": "xterm", "POWERSHELL_TELEMETRY_OPTOUT": "1", "npm_registry": f"http://127.0.0.1:{port}",
    }
    scripts = []
    cases = []
    for short in ENTRIES:
        scripts.append(subprocess.check_output(
            [short + "-x", "completions", shell], cwd=cwd, env=env, text=True, timeout=5
        ))
        cases.extend([(short + "-x ins", "install"), (short + " ins", "insect"),
                      (short + "-x deps --only=pr", "--only=prod"),
                      (short + "-x install --dry-run --js", "--json"),
                      (short + "-x update --package=insect --off", "--offline"),
                      (short + "-x update --package=insect --dry-run --js", "--json"),
                      (short + "-x rm @org/", "@org/pkg"), (short + " --write=de", "--write=dev")])
    negative = [(short + "-x install --js", "--json") for short in ENTRIES]
    negative += [(short + "-x update --package=insect --wo", "--workspace=") for short in ENTRIES]
    negative += [(short + "-x update --package=insect --js", "--json") for short in ENTRIES]
    script = "\n".join(scripts)
    if shell == "elvish":
        for i, (line, word) in enumerate(cases):
            cmd, *args = line.split()
            quoted = " ".join("'" + token + "'" for token in args)
            script += f"$edit:completion:arg-completer[{cmd}] {cmd} {quoted} | each {{|x| if (eq $x '{word}') {{ echo OK{i} }} }}\n"
        for i, (line, word) in enumerate(negative):
            cmd, *args = line.split()
            quoted = " ".join("'" + token + "'" for token in args)
            script += f"$edit:completion:arg-completer[{cmd}] {cmd} {quoted} | each {{|x| if (eq $x '{word}') {{ echo BAD{i} }} }}\n"
        file = cwd / "check.elv"
        file.write_text(script + "echo END\nexit\n")
        pid, fd = pty.fork()
        if not pid:
            os.chdir(cwd)
            os.execvpe("elvish", ["elvish", "-rc", str(file)], env)
        try:
            buf = b""
            deadline = time.monotonic() + 12
            while b"END" not in buf and time.monotonic() < deadline:
                if not select.select([fd], [], [], 2)[0]:
                    break
                buf += os.read(fd, 4096)
            assert all(f"OK{i}".encode() in buf for i in range(len(cases))), buf[-600:]
            assert not any(f"BAD{i}".encode() in buf for i in range(len(negative))), buf[-600:]
        finally:
            os.close(fd)
            os.waitpid(pid, 0)
    else:
        for line, word in cases:
            if shell == "fish":
                script += f"contains -- '{word}' (complete -C '{line}'); or exit 1\n"
            else:
                script += f"if ((TabExpansion2 '{line}' {len(line)}).CompletionMatches.ListItemText -notcontains '{word}') {{ throw 'Failed: {line}' }}\n"
        for line, word in negative:
            if shell == "fish":
                script += f"contains -- '{word}' (complete -C '{line}'); and exit 1\n"
            else:
                script += f"if ((TabExpansion2 '{line}' {len(line)}).CompletionMatches.ListItemText -contains '{word}') {{ throw 'Unexpected: {line}' }}\n"
        if shell == "fish":
            script += "exit 0\n"
        if shell == "powershell":
            script += "$OutputEncoding = [Text.Encoding]::Unicode\n"
            script += "if ((TabExpansion2 'np ins' 6).CompletionMatches.ListItemText -notcontains 'insect') { throw 'Failed: np ins (UTF-16)' }\n"
            script += "if ($OutputEncoding.CodePage -ne 1200) { throw 'OutputEncoding changed' }\n"
        file = cwd / ("check.fish" if shell == "fish" else "check.ps1")
        file.write_text(script)
        cmd = ["fish", str(file)] if shell == "fish" else ["pwsh","-NoProfile","-NonInteractive","-File",str(file)]
        subprocess.run(cmd, timeout=20, cwd=cwd, env=env, check=True)
    print(shell, "四个入口原生补全通过")


with tempfile.TemporaryDirectory(prefix="shells-") as tmp:
    cwd = pathlib.Path(tmp)
    (cwd / "bin").mkdir()
    (cwd / "folder space").mkdir()
    for short in ENTRIES:
        (cwd / "bin" / short).symlink_to(ROOT / "packages" / ("easy-" + short) / "bin/i.js")
        (cwd / "bin" / (short + "-x")).symlink_to(ROOT / "packages" / ("easy-" + short) / "bin/x.js")
    (cwd / "package.json").write_text(json.dumps({
        "dependencies": {"@org/pkg": "^1", "insect": "*", "in$(touch bad)": "*"},
        "scripts": {"install": "touch bad"},
    }))
    (cwd / "np-lock.json").write_text(json.dumps({
        "lockfileVersion": 1, "packages": {"@org/pkg@^1": {"name": "@org/pkg", "version": "1.2.3"}}
    }))
    modules = cwd / "node_modules"
    installed = modules / ".np" / ("insect@1.0.0+registry." + "f" * 32) / "node_modules" / "insect"
    installed.mkdir(parents=True)
    (modules / "insect").symlink_to(installed, target_is_directory=True)
    (installed / "package.json").write_text(json.dumps({
        "name": "insect", "version": "1.0.0", "scripts": {"postinstall": "touch bad"},
    }))
    with socket.socket() as registry:
        registry.bind(("127.0.0.1", 0))
        registry.listen()
        for shell in ("bash", "zsh"):
            check(shell, cwd, registry.getsockname()[1])
        if sys.platform == "linux":
            for shell in ("fish", "powershell", "elvish"):
                check_extra(shell, cwd, registry.getsockname()[1])
        assert not select.select([registry], [], [], 0)[0]
    assert not (cwd / "bad").exists()
