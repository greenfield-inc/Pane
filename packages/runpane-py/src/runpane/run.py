"""`runpane run`: run a command in its own terminal tab, like the npm CLI."""
from __future__ import annotations

import json
import math
import os
import sys
import time
from typing import Any, Dict, Optional, Tuple

from .daemon_client import invoke_daemon
from .notify import RunpaneError

# The wait passed --timeout; the command is still running.
EXIT_TIMED_OUT = 124
# Pane could not start the command, or lost it, so it has no status of its own.
EXIT_NOT_RUN = 125

DEFAULT_OUTPUT_LINES = 200
# One wait call; the loop repeats it until the command ends or --timeout passes.
WAIT_SLICE_MS = 25_000
# How long Pane may stay out of reach (a restart) before its command counts as lost.
LOST_PANE_SECONDS = 5.0
RETRY_SECONDS = 0.25


def run_command_in_tab(parsed: Any) -> int:
    """With --wait, exits with the command's own status."""
    line = " ".join(parsed.exec_command or []).strip()
    if not line:
        raise RunpaneError("ERR_RUNPANE_RUN_NO_COMMAND", "runpane run needs a command. Nothing was run.", "Put the command after --, for example: runpane run --wait -- pnpm test")
    request: Dict[str, Any] = {
        "paneId": parsed.pane_id or calling_pane(),
        "command": line,
        "title": parsed.title,
        "focus": True if parsed.focus else None,
        "source": parsed.source,
        "callerPanelId": (os.environ.get("PANE_PANEL_ID") or "").strip() or None,
    }
    started = invoke_daemon("runpane:panels:run", [{key: value for key, value in request.items() if value is not None}], pane_dir=parsed.pane_dir)

    panel_id = started["panelId"]
    command: Dict[str, Any] = started["command"]
    timed_out = False
    if parsed.wait_for_result and command["state"] == "running":
        if not parsed.json:
            print(f"Running in tab \"{started['title']}\" ({panel_id}).", file=sys.stderr, flush=True)
        command, timed_out = wait_for_end(parsed, panel_id, command)
    output = read_output(parsed, panel_id) if parsed.wait_for_result else None

    state = command["state"]
    result: Dict[str, Any] = {
        "ok": state == "exited" and command.get("exitCode") == 0 if parsed.wait_for_result else state != "failed-to-start",
        "paneId": started["paneId"],
        "panelId": panel_id,
        "title": started["title"],
        "command": command["line"],
        "outcome": "timeout" if timed_out else state,
        **{key: command[key] for key in ("exitCode", "signal", "startedAt", "finishedAt", "reason") if command.get(key) is not None},
        **({"output": output["text"], "outputTruncated": output["hasMore"]} if output else {}),
        "nextCommand": f"runpane panels wait --panel {panel_id} --for exit" if state == "running" else f"runpane panels output --panel {panel_id}",
    }
    if parsed.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        print_run_result(result, parsed)
    return exit_code_of(result, parsed)


def calling_pane() -> str:
    pane_id = (os.environ.get("PANE_SESSION_ID") or "").strip()
    if pane_id:
        return pane_id
    raise RunpaneError(
        "ERR_RUNPANE_RUN_NO_PANE",
        "runpane run needs a Pane to run in, and this terminal is not in one. Nothing was run.",
        "Pass --pane <pane-id>; see the ids with `runpane panes list`.",
    )


def wait_for_end(parsed: Any, panel_id: str, command: Dict[str, Any]) -> Tuple[Dict[str, Any], bool]:
    """Waits for the command to end, through a Pane restart, until --timeout passes."""
    deadline = time.monotonic() + parsed.wait_timeout_ms / 1000 if parsed.wait_timeout_ms else math.inf
    lost_since: Optional[float] = None
    while True:
        timeout_ms = max(1, int(min(WAIT_SLICE_MS, (deadline - time.monotonic()) * 1000)))
        try:
            answer = invoke_daemon("runpane:panels:wait", [{"panelId": panel_id, "condition": "exit", "timeoutMs": timeout_ms}], pane_dir=parsed.pane_dir, timeout_ms=timeout_ms + 5_000)
        except (RuntimeError, OSError) as error:
            if getattr(error, "code", None) == "ERR_RUNPANE_PANEL_NOT_FOUND":
                return {**command, "state": "stopped", "reason": "Pane stopped it when its tab was closed."}, False
            lost_since = lost_since or time.monotonic()
            if time.monotonic() - lost_since >= LOST_PANE_SECONDS:
                return {**command, "state": "unknown", "reason": f"Pane quit or stopped answering, so how it ended is unknown. {error}"}, False
            time.sleep(RETRY_SECONDS)
            continue
        lost_since = None
        command = answer.get("command") or command
        if command["state"] != "running":
            return command, False
        if time.monotonic() >= deadline:
            return command, True


def read_output(parsed: Any, panel_id: str) -> Optional[Dict[str, Any]]:
    """The tab's text, or nothing once the tab or Pane is gone."""
    try:
        return invoke_daemon("runpane:panels:output", [{"panelId": panel_id, "limit": parsed.limit or DEFAULT_OUTPUT_LINES}], pane_dir=parsed.pane_dir)
    except (RuntimeError, OSError):
        return None


def exit_code_of(result: Dict[str, Any], parsed: Any) -> int:
    if result["outcome"] == "timeout":
        return EXIT_TIMED_OUT
    if not parsed.wait_for_result:
        return 0 if result["ok"] else EXIT_NOT_RUN
    return int(result.get("exitCode", EXIT_NOT_RUN)) if result["outcome"] == "exited" else EXIT_NOT_RUN


def print_run_result(result: Dict[str, Any], parsed: Any) -> None:
    """The command's output goes to stdout; what runpane says about it goes to stderr."""
    if not parsed.wait_for_result and result["ok"]:
        print(f"Started in tab \"{result['title']}\" ({result['panelId']}).\nNext: {result['nextCommand']}")
        return
    output = result.get("output")
    if output:
        sys.stdout.write(output if output.endswith("\n") else f"{output}\n")
        sys.stdout.flush()
    if result.get("outputTruncated"):
        print(f"(earlier output not shown; raise --limit above {parsed.limit or DEFAULT_OUTPUT_LINES}, or read the tab with runpane panels output)", file=sys.stderr)
    reason = result.get("reason", "")
    if result["outcome"] == "timeout":
        print(f"Stopped waiting; the command is still running in tab \"{result['title']}\".\nNext: {result['nextCommand']}", file=sys.stderr)
    elif result["outcome"] == "failed-to-start":
        print(f"Pane could not start the command. {reason}".strip(), file=sys.stderr)
    elif result["outcome"] != "exited":
        print(f"The command has no exit status. {reason}".strip(), file=sys.stderr)
