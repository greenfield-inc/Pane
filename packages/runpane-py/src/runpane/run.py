"""`runpane run`: run a command in its own terminal tab, like the npm CLI."""
from __future__ import annotations

import json
import math
import os
import sys
import time
from typing import Any, Dict, Optional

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
# A Pane that only stays quiet is waited for until --timeout.
LOST_PANE_SECONDS = 5.0
RETRY_SECONDS = 0.25
# How long past its own timeout a wait may take to answer, while --timeout is further away than that.
ANSWER_GRACE_MS = 2_000
# How long before --timeout Pane is asked to answer, so the output so far is back in time.
LAST_ANSWER_MS = 500


def run_command_in_tab(parsed: Any) -> int:
    """With --wait, exits with the command's own status."""
    line = " ".join(parsed.exec_command or [])
    if not line.strip():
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
    progress: Dict[str, Any] = {"command": started["command"], "nextCommand": started.get("nextCommand")}
    if parsed.wait_for_result and started["command"]["state"] != "failed-to-start":
        if not parsed.json:
            print(f"Running in tab \"{started['title']}\" ({panel_id}).", file=sys.stderr, flush=True)
        progress = wait_for_end(parsed, panel_id, progress)

    command: Dict[str, Any] = progress["command"]
    output: Optional[Dict[str, Any]] = progress.get("output")
    state = command["state"]
    result: Dict[str, Any] = {
        "ok": state == "exited" and command.get("exitCode") == 0 if parsed.wait_for_result else state != "failed-to-start",
        "paneId": started["paneId"],
        "panelId": panel_id,
        "title": started["title"],
        "command": line,
        "outcome": "timeout" if progress.get("timedOut") else state,
        **{key: command[key] for key in ("exitCode", "signal", "startedAt", "finishedAt", "reason") if command.get(key) is not None},
        **({"output": output["text"], "outputTruncated": output["hasMore"]} if output else {}),
        **({"nextCommand": progress["nextCommand"]} if progress.get("nextCommand") else {}),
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


def wait_for_end(parsed: Any, panel_id: str, started: Dict[str, Any]) -> Dict[str, Any]:
    """Waits for this run of the command to end, through a Pane restart, until --timeout passes.

    Its output comes in the same answer, so it is never another run's. However the wait ends, it
    keeps the last output Pane sent.
    """
    deadline = time.monotonic() + parsed.wait_timeout_ms / 1000 if parsed.wait_timeout_ms else math.inf
    request: Dict[str, Any] = {"panelId": panel_id, "condition": "exit", "startedAt": started["command"].get("startedAt"), "outputLimit": parsed.limit or DEFAULT_OUTPUT_LINES}
    progress = started
    lost_since: Optional[float] = None

    def lost(state: str, reason: str) -> Dict[str, Any]:
        return {"command": {**progress["command"], "state": state, "reason": reason}, "output": progress.get("output")}

    while True:
        # One deadline for every call. Close to it the calls get shorter, and each brings back the output so far.
        left_ms = max(1.0, (deadline - time.monotonic()) * 1000)
        timeout_ms = max(1, int(min(WAIT_SLICE_MS, left_ms - min(LAST_ANSWER_MS, left_ms / 2))))
        call_ms = min(left_ms, timeout_ms + ANSWER_GRACE_MS)
        asked_at = time.monotonic()
        try:
            answer = invoke_daemon("runpane:panels:wait", [{**request, "timeoutMs": timeout_ms}], pane_dir=parsed.pane_dir, timeout_ms=call_ms)
            progress = {"command": answer["command"], "output": answer.get("output"), "nextCommand": answer.get("nextCommand")}
            lost_since = None
        except (RuntimeError, OSError) as error:
            if getattr(error, "code", None) == "ERR_RUNPANE_PANEL_NOT_FOUND":
                return lost("stopped", "Pane stopped it when its tab was closed.")
            now = time.monotonic()
            # A call that used up its time says Pane is quiet, not gone. Timers can fire a few ms early.
            quiet = (now - asked_at) * 1000 >= call_ms - 5
            if quiet and deadline != math.inf:
                lost_since = None
            elif lost_since is None:
                lost_since = now
            if now < deadline:
                if lost_since is not None and now - lost_since >= LOST_PANE_SECONDS:
                    return lost("unknown", "Pane quit or stopped answering, so how it ended is unknown.")
                time.sleep(min(RETRY_SECONDS, deadline - now))
                continue
        if progress["command"]["state"] != "running":
            return progress
        if time.monotonic() >= deadline:
            return {**progress, "timedOut": True}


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
