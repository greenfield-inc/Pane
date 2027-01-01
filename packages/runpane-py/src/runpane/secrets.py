"""`runpane secrets`: Pane secrets, handed out only by `secrets exec` to a child process's environment.

Nothing here prints, logs or puts a value in an error message. Mirrors packages/runpane/src/secrets.ts.
"""

from __future__ import annotations

import errno
import json
import math
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from typing import Any, Dict, List, Mapping, Optional, Tuple, Union

from .daemon_actions import confirm_mutation
from .daemon_client import PaneDaemonClientError, invoke_daemon
from .notify import RunpaneError, describe_notify_result, notify_caller_fields

ENV_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
NOT_FOUND_NEXT = "Run `runpane secrets request`, or open Pane on a desktop connected to this machine so it syncs."
UNAVAILABLE_NEXT = "Ask the person to save it in Pane under Settings > Secrets, then run your command with `runpane secrets exec`. Do not ask them to paste it into the chat."
LEASE_UNAVAILABLE_NEXT = "Ask the person to start the lease in Pane under Settings > Secrets, then run your command with `runpane secrets exec`."
LEASE_UNSUPPORTED = "This Pane doesn't support leases yet."
WINDOWS = os.name == "nt"


def invalid(message: str, next_step: str) -> RunpaneError:
    return RunpaneError("SECRET_INVALID", message, next_step)


def refuse_teammate(action: str, env: Optional[Mapping[str, str]] = None) -> None:
    """Pane secrets are the owner's.

    Pane sets PANE_TEAMMATE_LOGIN on a teammate's `workspace exec`, and every secrets command
    refuses it before asking Pane for anything.
    """
    teammate = (os.environ if env is None else env).get("PANE_TEAMMATE_LOGIN")
    if not teammate:
        return
    raise RunpaneError(
        "SECRET_OWNER_REQUIRED",
        f"Only this computer's owner can use its Pane secrets, so {teammate} cannot {action}. Nothing was read or changed.",
        "Ask the owner to do it on their own devices.",
    )


def require_flag(parsed: Any, value: Optional[str], flag: str, outcome: str) -> str:
    if value and value.strip():
        return value
    raise invalid(f"runpane {parsed.command} requires {flag}. {outcome}", f"See the options with `runpane help {parsed.command}`.")


def print_json(value: Any) -> None:
    print(json.dumps(value, indent=2))


def site_text(secret: Dict[str, Any]) -> str:
    if secret.get("sites"):
        return f"  only on {', '.join(secret['sites'])}"
    return f"  starts at {', '.join(secret['startSites'])}" if secret.get("startSites") else ""


def run_secrets_list(parsed: Any) -> int:
    refuse_teammate("list them")
    request = {} if parsed.project is None else {"project": parsed.project}
    result = invoke_daemon("runpane:secrets:list", [request], pane_dir=parsed.pane_dir)
    if parsed.json:
        print_json(result)
        return 0
    # references and leases are absent on an older Pane, which has neither.
    references = result.get("references") or []
    if not result["secrets"] and not references:
        scope = "" if parsed.project is None else f" in project {parsed.project}"
        print(f"No Pane secrets{scope} on this machine yet.")
    for secret in result["secrets"]:
        print(f"{secret['project']}/{secret['name']}  set {secret['updatedAt']} on {secret['machine']}{site_text(secret)}")
    for reference in references:
        ends = sorted(
            lease["expiresAt"]
            for lease in result.get("leases") or []
            if lease["project"] == reference["project"] and reference["name"] in lease["names"]
        )
        until = f"leased until {ends[-1]}" if ends else "no lease"
        print(f"{reference['project']}/{reference['name']}  from 1Password ({reference['reference']})  {until}{site_text(reference)}")
    storage = result.get("storage") or {}
    if storage.get("kind") == "file" and not storage.get("encrypted"):
        print("This machine has no OS keyring, so its secret values are stored unencrypted in a file only you can read.")
    return 0


def run_secrets_set(parsed: Any) -> int:
    refuse_teammate("save one")
    project = require_flag(parsed, parsed.project, "--project", "Nothing was saved.")
    name = require_flag(parsed, parsed.name, "--name", "Nothing was saved.")
    # --site with nothing in it clears the website, as `*` does.
    sites = ["*"] if parsed.secret_sites == [] else parsed.secret_sites
    if sys.stdin.isatty() and not sites:
        raise RunpaneError(
            "SECRET_STDIN_REQUIRED",
            "runpane secrets set reads the value from stdin, and stdin is a terminal. Nothing was saved.",
            f'Pipe the value in, such as `printf %s "$VALUE" | runpane secrets set --project {project} --name {name} --yes`. '
            "To have the person enter it, use Settings > Secrets in Pane or `runpane secrets request`.",
        )
    confirm_mutation(parsed)
    value = "" if sys.stdin.isatty() else re.sub(r"\r?\n\Z", "", sys.stdin.buffer.read().decode("utf-8", errors="replace"))
    if not value and not sites:
        raise invalid("The value on stdin is empty. Nothing was saved.", "Pipe the secret's value to `runpane secrets set`.")
    request = {"project": project, "name": name, **({"value": value} if value else {}), **({"sites": sites} if sites else {})}
    result = invoke_daemon("runpane:secrets:set", [request], pane_dir=parsed.pane_dir)
    if parsed.json:
        print_json(result)
    else:
        secret = result["secret"]
        what = ("Replaced" if result.get("replaced") else "Saved") if value else "Kept the value of"
        # A Pane from before websites keeps the value and ignores the site.
        unsaved = "  works on any website" if "*" in (sites or []) else "  website not saved: update Pane"
        where = (site_text(secret) or unsaved) if sites else ""
        print(f"{what} {secret['project']}/{secret['name']}{where}")
    return 0


def run_secrets_delete(parsed: Any) -> int:
    refuse_teammate("delete one")
    project = require_flag(parsed, parsed.project, "--project", "Nothing was deleted.")
    name = require_flag(parsed, parsed.name, "--name", "Nothing was deleted.")
    confirm_mutation(parsed)
    result = invoke_daemon("runpane:secrets:delete", [{"project": project, "name": name}], pane_dir=parsed.pane_dir)
    if parsed.json:
        print_json(result)
    else:
        print(f"Deleted {result['deleted']['project']}/{result['deleted']['name']}")
    return 0


def is_reserved_target(name: str) -> bool:
    # Every case counts: secrets sync across platforms, and Windows reads Path as PATH.
    key = name.upper()
    return key in {"PATH", "WORKTREE_PATH"} or key.startswith("PANE_")


def check_targets(injections: List[Dict[str, Any]]) -> None:
    seen = set()
    for injection in injections:
        target, secret = injection["target"], injection["secret"]
        if not ENV_NAME.fullmatch(target):
            raise invalid(
                f'"{target}" is not a valid variable name: use letters, digits and underscores, not starting with a digit. Nothing was run.',
                "See the naming rules with `runpane help secrets`.",
            )
        if is_reserved_target(target):
            short = target[len("PANE_"):] if target.upper().startswith("PANE_") else target
            raise RunpaneError(
                "SECRET_RESERVED_NAME",
                f"{target} is set by Pane itself (PATH, WORKTREE_PATH and PANE_* are reserved), so runpane secrets exec does not set it. Nothing was run.",
                f"Inject it under another name, such as --env MY_{short}={secret}.",
            )
        key = target.upper() if WINDOWS else target
        if key in seen:
            raise invalid(f"{target} is set twice; give each variable one source. Nothing was run.", "Name each variable once across --only, --env and --file.")
        seen.add(key)


def requested_injections(parsed: Any) -> List[Dict[str, Any]]:
    """What --only, --env and --file ask for; empty means every secret in the project."""
    injections = [{"target": name, "secret": name, "file": False} for name in parsed.only or []]
    for mapping in parsed.env_args or []:
        match = re.fullmatch(r"([^=]+)=(.+)", mapping, re.DOTALL)
        if not match:
            raise invalid(
                f'--env must be VAR=NAME, such as --env STRIPE_API_KEY=STRIPE_SECRET_KEY; got "{mapping}". Nothing was run.',
                "Pass --env VAR=NAME to inject secret NAME as VAR.",
            )
        injections.append({"target": match.group(1), "secret": match.group(2), "file": False})
    for name in parsed.secret_files or []:
        injections.append({"target": name, "secret": name, "file": True})
    return injections


def resolve_secrets(parsed: Any, project: str, names: Optional[List[str]]) -> Dict[str, str]:
    request: Dict[str, Any] = {"project": project}
    if names is not None:
        request["names"] = names
    result = invoke_daemon("runpane:secrets:resolve", [request], pane_dir=parsed.pane_dir)
    values = result.get("values") if isinstance(result, dict) else None
    if not isinstance(values, dict):
        raise RunpaneError("SECRET_UNREADABLE", "Pane returned secrets in a form this runpane cannot read. Nothing was run.", "Compare the versions with `runpane doctor` and update the older one.")
    for name, value in values.items():
        if not isinstance(value, str):
            raise RunpaneError(
                "SECRET_UNREADABLE",
                f"Pane returned secret {name} in a form this runpane cannot read. Nothing was run.",
                "Compare the versions with `runpane doctor` and update the older one.",
            )
    return values


def run_secrets_exec(parsed: Any) -> int:
    """Starts the command with the secrets in its environment, passes stdio through, and returns its exit code."""
    refuse_teammate("run secrets exec")
    project = require_flag(parsed, parsed.project, "--project", "Nothing was run.")
    command = parsed.exec_command or []
    if not command:
        raise invalid("runpane secrets exec needs a command after --. Nothing was run.", f"Run `runpane secrets exec --project {project} -- <command>`.")
    requested = requested_injections(parsed)
    check_targets(requested)
    names = list(dict.fromkeys(item["secret"] for item in requested)) if requested else None
    values = resolve_secrets(parsed, project, names)
    injections = requested or [{"target": name, "secret": name, "file": False} for name in values]
    if not injections:
        raise RunpaneError("SECRET_NOT_FOUND", f"No secrets in project {project} on this machine yet. Nothing was run.", NOT_FOUND_NEXT)
    check_targets(injections)
    for injection in injections:
        if injection["secret"] not in values:
            raise RunpaneError("SECRET_NOT_FOUND", f"No secret {project}/{injection['secret']} on this machine yet. Nothing was run.", NOT_FOUND_NEXT)

    env = dict(os.environ)
    temp_dir: Optional[str] = None
    try:
        for injection in injections:
            target, secret = injection["target"], injection["secret"]
            if WINDOWS:
                for key in [key for key in env if key.upper() == target.upper()]:
                    del env[key]
            if not injection["file"]:
                env[target] = values[secret]
                continue
            if temp_dir is None:
                temp_dir = tempfile.mkdtemp(prefix="runpane-secrets-")
            file_path = os.path.join(temp_dir, secret)
            descriptor = os.open(file_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8", newline="") as handle:
                handle.write(values[secret])
            env[target] = file_path
        status = run_child(command, env)
    finally:
        if temp_dir is not None:
            shutil.rmtree(temp_dir, ignore_errors=True)
    if status < 0:
        # Re-raise a signal that ended the child only after its files are gone.
        signal.signal(-status, signal.SIG_DFL)
        os.kill(os.getpid(), -status)
    return status if status >= 0 else 1


def run_child(command: List[str], env: Mapping[str, str]) -> int:
    """Runs the child with signals forwarded the way the npm CLI does; a negative status is the signal that ended it."""
    # From a terminal, Ctrl-C and Ctrl-\ reach the child through the process group it shares with
    # this CLI, so forwarding them would deliver them twice. Without a terminal the child gets its
    # own group and every signal is forwarded once.
    own_group = not WINDOWS and not sys.stdin.isatty()
    try:
        args, child_env = windows_child(command, env) if WINDOWS else (command, env)
        child = subprocess.Popen(args, env=dict(child_env), start_new_session=own_group)
    except OSError as error:
        code = errno.errorcode.get(error.errno or 0, "unknown error")
        raise RunpaneError(
            "ERR_SECRETS_EXEC_FAILED",
            f"runpane secrets exec could not start {command[0]} ({code}). Nothing was run.",
            "Check that the command is installed and on PATH. For a shell command, run it through a shell: `-- sh -c '...'`, or `-- cmd /c ...` on Windows. On Windows, name a program in the current folder with its path: `-- .\\deploy.cmd`.",
        ) from None

    def forward(signum: int, _frame: Any) -> None:
        child.send_signal(signum)

    def interrupt(signum: int, _frame: Any) -> None:
        if own_group:
            child.send_signal(signum)

    handlers = {"SIGINT": interrupt, "SIGQUIT": interrupt, "SIGTERM": forward, "SIGHUP": forward}
    previous = {}
    for name, handler in handlers.items():
        number = getattr(signal, name, None)
        if number is not None:
            previous[number] = signal.signal(number, handler)
    try:
        status = child.wait()
    finally:
        for number, handler in previous.items():
            signal.signal(number, handler)
    return status


def shim_runners(shim: str) -> List[str]:
    """The programs a shim starts by a bare name: `node`, and the one an npm shim (`SET "_prog=node"`) or a
    pnpm shim (`node  "%~dp0\\..."`) names."""
    with open(shim, encoding="utf-8", errors="replace") as handle:
        named = re.findall(r'^.*"_prog=([^"%\\/:]+)"|^\s*@?([^\s"%\\/:@]+)\s.*%~?dp0', handle.read(), re.IGNORECASE | re.MULTILINE)
    return ["node", *(npm or pnpm for npm, pnpm in named)]


def windows_child(command: List[str], env: Mapping[str, str]) -> Tuple[Union[str, List[str]], Mapping[str, str]]:
    """What to start on Windows, and its environment.

    Windows looks for a bare name in the current folder before PATH, so this finds the program on PATH
    and starts it by full path. Only full paths on PATH count: `.` and other relative entries are the
    current folder again.

    npm, pnpm and npx are .cmd shims, which only cmd.exe can run: for a .cmd or .bat file this returns a
    cmd.exe command line that passes every argument literally. Keep the cmd quoting rules aligned with
    quoteShellWord(word, 'cmd') in main/src/services/agentChat/hostCommand.ts.
    """
    name = command[0]

    def read(variable: str) -> str:
        return next((value for key, value in env.items() if key.upper() == variable), "")

    extensions = [extension for extension in (read("PATHEXT") or ".COM;.EXE;.BAT;.CMD").split(";") if extension]

    def find(program: str, directories: List[str]) -> Optional[str]:
        has_extension = program.upper().endswith(tuple(extension.upper() for extension in extensions))
        names = [program] if has_extension else [program + extension for extension in extensions]
        candidates = (os.path.abspath(os.path.join(directory, candidate)) for directory in directories for candidate in names)
        return next((candidate for candidate in candidates if os.path.isfile(candidate)), None)

    entries = [re.sub(r'^"(.*)"$', r"\1", entry.strip()) for entry in read("PATH").split(";")]
    on_path = [entry for entry in entries if os.path.isabs(entry) and os.path.splitdrive(entry)[0]]
    if re.search(r"[\\/:]", name):
        found = find(name, [""])
    else:
        found = find(name, on_path)
        if not found:
            raise FileNotFoundError(errno.ENOENT, "not on PATH", name)
        command = [found, *command[1:]]
    if not found or not found.lower().endswith((".cmd", ".bat")):
        return command, env
    words = [found, *command[1:]]
    if any(re.search(r'[%!"\x00-\x1f\x7f]', word) for word in words):
        raise invalid(
            f'{name} is a Windows batch file, and cmd.exe cannot pass %, !, " or control characters in its arguments literally. Nothing was run.',
            "Remove those characters from the arguments, or run the program the batch file starts directly.",
        )
    child_env = env
    if any(find(runner, [""]) for runner in shim_runners(found)):
        # This folder has a program of the shim's runner's name: cmd.exe then looks only in the full paths on
        # PATH. Everything the shim starts inherits this, so it is used only for such a folder.
        child_env = {key: value for key, value in env.items() if key.upper() != "PATH"}
        child_env.update(PATH=";".join(on_path), NoDefaultCurrentDirectoryInExePath="1")
    shell = os.path.join(read("SYSTEMROOT") or "C:\\Windows", "System32", "cmd.exe")
    return f'"{shell}" /d /s /c "' + " ".join(f'"{word}"' for word in words) + '"', child_env


def run_secrets_request(parsed: Any, env: Optional[Mapping[str, str]] = None) -> int:
    """A secret Notify card. The answer is saved by Pane; only saved or declined comes back."""
    refuse_teammate("ask for one", env)
    outcome = "Nothing was shown to the person."
    project = require_flag(parsed, parsed.project, "--project", outcome)
    name = require_flag(parsed, parsed.name, "--name", outcome)
    title = require_flag(parsed, parsed.title, "--title", outcome)
    reason = require_flag(parsed, parsed.reason, "--reason", outcome)
    caller, timing = notify_caller_fields(os.environ if env is None else env, os.getcwd())
    request = {"ui": "secret", "title": title, "context": reason, "secret": {"project": project, "name": name}, **timing, "caller": caller}
    result = ask_on_card(parsed, request, UNAVAILABLE_NEXT)
    print(json.dumps(result, indent=2) if parsed.json else describe_notify_result(result))
    return 0


def ask_on_card(parsed: Any, request: Dict[str, Any], unavailable_next: str) -> Dict[str, Any]:
    """Asks Pane's runpane:notify channel and waits; Pane not running or too old reads as unavailable."""
    try:
        return invoke_daemon("runpane:notify", [request], pane_dir=parsed.pane_dir, timeout_ms=math.inf)
    except PaneDaemonClientError as error:
        if error.connection_failure:
            reason_text = "Pane is not running."
        elif error.code == "ERR_UNKNOWN_CHANNEL":
            reason_text = "This Pane doesn't support notify yet."
        else:
            raise
        return {"unavailable": reason_text, "next": unavailable_next}


def run_secrets_lease(parsed: Any, env: Optional[Mapping[str, str]] = None) -> int:
    """A lease card for 1Password-backed secrets. Only the lease's id, end time and machines come back, never a value."""
    refuse_teammate("ask for a lease", env)
    outcome = "Nothing was shown to the person."
    project = require_flag(parsed, parsed.project, "--project", outcome)
    names = list(dict.fromkeys(parsed.secret_names or []))
    if not names:
        raise invalid(f"runpane secrets lease needs the names of the secrets to lease. {outcome}", f"Run `runpane secrets lease --project {project} <NAME>...`.")
    for name in names:
        if not ENV_NAME.fullmatch(name):
            raise invalid(
                f'"{name}" is not a valid secret name: use letters, digits and underscores, not starting with a digit. {outcome}',
                "See the secret names with `runpane secrets list`.",
            )
    caller, timing = notify_caller_fields(os.environ if env is None else env, os.getcwd())
    title = f"Lease {len(names)} secret{'' if len(names) == 1 else 's'}"
    reason = {"context": parsed.reason} if parsed.reason and parsed.reason.strip() else {}
    request = {"ui": "approve", "title": title, **reason, "lease": {"project": project, "names": names}, **timing, "caller": caller}
    result = ask_on_card(parsed, request, LEASE_UNAVAILABLE_NEXT)
    print(json.dumps(result, indent=2) if parsed.json else describe_lease_result(result))
    return 0


def describe_lease_result(result: Dict[str, Any]) -> str:
    if result.get("status") == "leased":
        return (
            f"Leased {result['project']}/{', '.join(result['names'])} until {result['expiresAt']} on {', '.join(result['machines'])}. "
            f"Lease {result['leaseId']}. Use them with `runpane secrets exec --project {result['project']} -- <command>`, or on a website with `runpane browser fill`."
        )
    if result.get("status") == "declined" or result.get("approved") is False:
        return "The person declined the lease."
    # A Pane from before leases shows a plain approve card and starts nothing.
    if "approved" in result:
        return f"{LEASE_UNSUPPORTED} Nothing was leased. Update Pane."
    return describe_notify_result(result)


def run_secrets_lease_end(parsed: Any) -> int:
    """Ends a lease on this machine. It only removes access, so an agent may do it."""
    refuse_teammate("end a lease")
    lease_id = require_flag(parsed, parsed.lease_id, "--id", "Nothing was ended.")
    confirm_mutation(parsed)
    try:
        result = invoke_daemon("runpane:secrets:lease:end", [{"leaseId": lease_id}], pane_dir=parsed.pane_dir)
    except PaneDaemonClientError as error:
        if error.code == "ERR_UNKNOWN_CHANNEL":
            raise RunpaneError("SECRET_LEASE_UNSUPPORTED", f"{LEASE_UNSUPPORTED} Nothing was ended.", "Update Pane.") from error
        raise
    if parsed.json:
        print_json(result)
    else:
        print(f"Ended lease {lease_id}." if result.get("ended") else f"No lease {lease_id} here; it may have ended already.")
    return 0
