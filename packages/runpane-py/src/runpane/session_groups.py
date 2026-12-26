"""`runpane sessions snooze|wake|send-later|add-trigger|remove-trigger|stop-trigger` and `runpane groups ...`, like the npm CLI's sessionGroups.ts, line for line."""
from __future__ import annotations

import base64
import json
import os
import re
import sys
import unicodedata
from typing import Any, Dict, List, Optional

from .daemon_client import invoke_daemon
from .notify import RunpaneError
from .todo_times import cli_time_zone

IMAGE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml"}
LETTERS = re.compile(r"^[^\W\d_]{1,2}$")


def _env(name: str) -> Optional[str]:
    value = (os.environ.get(name) or "").strip()
    return value or None


def _print_json(value: Any) -> None:
    print(json.dumps(value, indent=2, ensure_ascii=False))


def _assert_host_stops_triggers(parsed: Any) -> None:
    """A Pane from before triggers could stop drops the limit and would run the trigger forever, so it is refused first."""
    doctor = invoke_daemon("runpane:doctor", [], parsed.pane_dir)
    if "trigger-stops" in ((doctor.get("daemon") or {}).get("features") or []):
        return
    raise RunpaneError("ERR_RUNPANE_TRIGGER_STOPS_UNSUPPORTED", f"Pane {(doctor.get('app') or {}).get('version')} is too old for triggers that stop by themselves. Nothing was changed.", "Update Pane with `runpane update` and restart it, then run this again.")


def run_session_timer(parsed: Any) -> int:
    """The host reads --until and --at in this machine's zone and says the exact time it chose."""
    verb = parsed.command.split(" ")[1]
    session_id = (parsed.session_id or "").strip() or _env("PANE_ORCHESTRATION_SESSION_ID")
    request: Dict[str, Any] = {"sessionId": session_id, "callerPanelId": _env("PANE_PANEL_ID"), "callerPaneId": _env("PANE_SESSION_ID")}
    if verb == "snooze":
        if not (parsed.snooze_until or "").strip():
            raise RunpaneError("ERR_RUNPANE_TIME_REQUIRED", "runpane sessions snooze needs --until. Nothing was changed.", 'Pass --until "tomorrow", "in 4 hours" or "fri 2pm".')
        request.update({"when": parsed.snooze_until, "zone": cli_time_zone(), "message": parsed.message})
    elif verb in ("send-later", "add-trigger"):
        # send-later is add-trigger --at.
        at = (parsed.group_flags.get("at") or "").strip()
        cron = (parsed.cron or "").strip() if verb == "add-trigger" else ""
        usage = 'Pass --at "fri 2pm" and --message "<text>".' if verb == "send-later" else 'Pass --at "fri 2pm" (once) or --name <name> --cron "0 9 * * 1-5" (repeats), and --message "<text>".'
        if not at and not cron:
            needs = "--at" if verb == "send-later" else "--at or --cron"
            raise RunpaneError("ERR_RUNPANE_TIME_REQUIRED", f"runpane sessions {verb} needs {needs}. Nothing was scheduled.", usage)
        if at and cron:
            raise RunpaneError("ERR_RUNPANE_TRIGGER_FIELDS", "runpane sessions add-trigger takes --at or --cron, not both. Nothing was scheduled.", usage)
        if cron and not (parsed.name or "").strip():
            raise RunpaneError("ERR_RUNPANE_TRIGGER_FIELDS", "runpane sessions add-trigger --cron needs --name. Nothing was added.", usage)
        if not (parsed.message or "").strip():
            raise RunpaneError("ERR_RUNPANE_MESSAGE_REQUIRED", f"runpane sessions {verb} needs --message. Nothing was scheduled.", usage)
        if at:
            request.update({"when": at, "zone": cli_time_zone()})
        request.update({
            "cron": cron or None, "name": parsed.name, "message": parsed.message, "why": parsed.group_flags.get("why"),
            "compact": parsed.group_flags.get("compact"), "compactMessage": parsed.group_flags.get("compactMessage"),
        })
        times = parsed.group_flags.get("times")
        if times is not None and not re.fullmatch(r"[0-9]+", times.strip()):
            raise RunpaneError("ERR_RUNPANE_TRIGGER_FIELDS", "runpane sessions add-trigger --times takes a whole number of runs. Nothing was scheduled.", "Pass a number such as --times 4.")
        request.update({"limit": None if times is None else int(times), "until": parsed.snooze_until})
        stops = request["limit"] is not None or request["until"] is not None
        if at and stops:
            raise RunpaneError("ERR_RUNPANE_TRIGGER_FIELDS", "runpane sessions add-trigger takes --times and --until only with --cron: --at runs once. Nothing was scheduled.", usage)
        if stops:
            _assert_host_stops_triggers(parsed)
    elif verb in ("remove-trigger", "stop-trigger"):
        if not (parsed.group_flags.get("trigger") or "").strip():
            raise RunpaneError("ERR_RUNPANE_TRIGGER_FIELDS", f"runpane sessions {verb} needs --trigger. Nothing was {'stopped' if verb == 'stop-trigger' else 'deleted'}.", "Run `runpane sessions get` for its triggers, then pass --trigger <id|name>.")
        request.update({"trigger": parsed.group_flags["trigger"], "why": parsed.group_flags.get("why")})
        if verb == "stop-trigger":
            _assert_host_stops_triggers(parsed)
    request = {key: value for key, value in request.items() if value is not None}
    result = invoke_daemon(f"runpane:sessions:{verb}", [request], parsed.pane_dir)
    if parsed.json:
        _print_json(result)
    else:
        print(result["message"])
        print(f"Next: {result['nextCommand']}")
    return 0


def _call(parsed: Any, channel: str, args: List[Any]) -> Any:
    response = invoke_daemon(channel, args, parsed.pane_dir)
    if not isinstance(response, dict) or not response.get("success"):
        text = (response or {}).get("error") or "Pane could not change the groups."
        message, _, next_step = text.partition("\nNext: ")
        raise RunpaneError((response or {}).get("code") or "ERR_RUNPANE_GROUPS", message, next_step or None)
    return response.get("data")


def _sessions(parsed: Any) -> List[Dict[str, Any]]:
    data = _call(parsed, "orchestration-sessions:list", [{"summary": True}]) or {}
    return [session for session in data.get("sessions", []) if session.get("archived") is not True]


def _words(parsed: Any, minimum: int, usage: str) -> List[str]:
    if len(parsed.group_args) < minimum:
        raise RunpaneError("ERR_RUNPANE_GROUP_REQUIRED", f"runpane {parsed.command} needs {usage}. Nothing was changed.", f"Run `runpane {parsed.command} --help`.")
    return parsed.group_args


def _is_emoji(text: str) -> bool:
    return any(unicodedata.category(char) == "So" or 0x1F000 <= ord(char) <= 0x1FAFF for char in text)


def _read_icon(value: Optional[str]) -> Optional[Dict[str, str]]:
    """--icon: an image file when the path exists, else an emoji, one or two letters, or an icon's name, which Pane checks."""
    if value is None:
        return None
    text = value.strip()
    kind = IMAGE_TYPES.get(os.path.splitext(text)[1].lower())
    if kind and os.path.isfile(text):
        with open(text, "rb") as handle:
            return {"kind": "image", "dataUrl": f"data:{kind};base64,{base64.b64encode(handle.read()).decode('ascii')}"}
    if kind:
        raise RunpaneError("ERR_RUNPANE_ICON_MISSING", f"--icon {text} looks like an image file, but there is none there. Nothing was changed.", "Pass the path of a PNG, JPG or SVG, an emoji, a letter, or an icon name such as rocket.")
    if LETTERS.match(text):
        return {"kind": "letter", "letter": text.upper()}
    if _is_emoji(text):
        return {"kind": "emoji", "emoji": text}
    if re.fullmatch(r"[a-z][a-z0-9-]{2,}", text):
        return {"kind": "glyph", "glyph": text}
    raise RunpaneError("ERR_RUNPANE_ICON", f'--icon "{text}" is not a letter, an emoji, an icon name or an image file. Nothing was changed.', "Pass one or two letters, an emoji, an icon name such as rocket, or the path of a PNG, JPG or SVG.")


def _group_input(parsed: Any) -> Dict[str, Any]:
    flags = parsed.group_flags
    result: Dict[str, Any] = {}
    if parsed.name is not None:
        result["name"] = parsed.name
    for key in ("description", "color"):
        if flags.get(key) is not None:
            result[key] = flags[key]
    icon = _read_icon(flags.get("icon"))
    if icon:
        result["icon"] = icon
    file = flags.get("instructionsFile")
    if file is not None:
        if file == "-":
            result["instructions"] = sys.stdin.read()
        else:
            with open(file, encoding="utf-8") as handle:
                result["instructions"] = handle.read()
    return result


def _icon_text(group: Dict[str, Any]) -> str:
    icon, glyph = group["icon"], group.get("glyph") or {}
    if glyph.get("name") and icon.get("letter") == glyph.get("letter"):
        return glyph["name"]
    return icon.get("letter") or icon.get("emoji") or "image"


def _output(parsed: Any, payload: Dict[str, Any], text: List[str]) -> int:
    if parsed.json:
        _print_json({"ok": True, **payload})
    else:
        for line in text:
            print(line)
    return 0


def _find(groups: List[Dict[str, Any]], selector: str) -> Optional[Dict[str, Any]]:
    return next((group for group in groups if group["id"] == selector), None) or next((group for group in groups if group["name"].lower() == selector.lower()), None)


def _plural(count: int) -> str:
    return "" if count == 1 else "s"


GROUPS_OFF_NOTE = "Pane does not show it yet, because Session Groups is off. Turn it on in Settings › Advanced › Experimental › Session Groups."


def _groups_shown(parsed: Any) -> bool:
    """Whether the Session Groups switch is on. The group is made either way, so a Pane that can't say adds nothing."""
    try:
        return _call(parsed, "session-groups:enabled", []) is not False
    except Exception:
        return True


def run_groups(parsed: Any) -> int:
    verb = parsed.command.split(" ")[1]
    if verb == "list":
        groups = _call(parsed, "session-groups:list", []) or []
        rows = _sessions(parsed)
        listed = [{**group, "sessionCount": sum(1 for row in rows if row.get("groupId") == group["id"])} for group in groups]
        lines = [f"{group['name']}  {group['sessionCount']} Session{_plural(group['sessionCount'])}" + (f"  {group['description']}" if group.get("description") else "") for group in listed]
        return _output(parsed, {"groups": listed}, lines or ["No Session Groups yet. Make one with `runpane groups create --name <name>`."])
    if verb == "show":
        name = _words(parsed, 1, "<group>")[0]
        group = _find(_call(parsed, "session-groups:list", []) or [], name)
        if not group:
            raise RunpaneError("ERR_GROUP_NOT_FOUND", f'No Session Group is named or has the id "{name}". Nothing was changed.', "Pick one from `runpane groups list`.")
        members = [row for row in _sessions(parsed) if row.get("groupId") == group["id"]]
        lines = [f"{group['name']}  ({group['id']})"]
        if group.get("description"):
            lines.append(group["description"])
        lines.append(f"Icon: {_icon_text(group)} in {group['color']}")
        lines.append(f"Sessions ({len(members)}): {', '.join(row['name'] for row in members) or 'none'}")
        if parsed.group_flags.get("instructions"):
            lines.append(f"\nInstructions:\n{group.get('instructions') or '(none)'}")
        elif group.get("instructions"):
            lines.append("Instructions: yes (show them with --instructions)")
        return _output(parsed, {"group": group, "sessions": [{"id": row["id"], "name": row["name"]} for row in members]}, lines)
    if verb == "create":
        group = _call(parsed, "session-groups:create", [_group_input(parsed)])
        hidden = "" if _groups_shown(parsed) else f" {GROUPS_OFF_NOTE}"
        return _output(parsed, {"group": group, "message": f"Made Session Group {group['name']}.{hidden}"}, [f"Made Session Group {group['name']} ({group['id']}).{hidden}"])
    if verb == "edit":
        name = _words(parsed, 1, "<group>")[0]
        group = _call(parsed, "session-groups:update", [{"group": name}, _group_input(parsed)])
        return _output(parsed, {"group": group, "message": f"Changed Session Group {group['name']}."}, [f"Changed Session Group {group['name']}."])
    if verb == "delete":
        name = _words(parsed, 1, "<group>")[0]
        result = _call(parsed, "session-groups:delete", [{"group": name}])
        count = len(result["sessionIds"])
        message = f"Deleted Session Group {result['group']['name']}; {count} Session{_plural(count)} left it and stay, in no group."
        return _output(parsed, {"group": result["group"], "message": message}, [message])
    if verb == "move":
        name = _words(parsed, 1, "<group>")[0]
        before, position = parsed.group_flags.get("before"), parsed.group_flags.get("position")
        if (before is None) == (position is None):
            raise RunpaneError("ERR_RUNPANE_GROUP_MOVE", "runpane groups move needs --before <group> or --position <n>, not both. Nothing was changed.", "Pass one of them, such as --position 1.")
        groups = _call(parsed, "session-groups:list", []) or []
        moving = _find(groups, name)
        if not moving:
            raise RunpaneError("ERR_GROUP_NOT_FOUND", f'No Session Group is named or has the id "{name}". Nothing was changed.', "Pick one from `runpane groups list`.")
        rest = [group for group in groups if group["id"] != moving["id"]]
        if before is not None:
            target = _find(groups, before)
            if not target or target["id"] == moving["id"]:
                raise RunpaneError("ERR_GROUP_NOT_FOUND", f'--before "{before}" names no other Session Group. Nothing was changed.', "Pick one from `runpane groups list`.")
            index = next(i for i, group in enumerate(rest) if group["id"] == target["id"])
        else:
            if not re.fullmatch(r"[0-9]+", position) or int(position) < 1:
                raise RunpaneError("ERR_RUNPANE_GROUP_MOVE", f"--position {position} is not a place; 1 is first. Nothing was changed.", "Pass a whole number from 1.")
            index = min(int(position) - 1, len(rest))
        rest.insert(index, moving)
        ordered = _call(parsed, "session-groups:reorder", [{"ids": [group["id"] for group in rest]}])
        return _output(parsed, {"groups": ordered}, [f"Tiles: {', '.join(group['name'] for group in ordered)}."])
    if verb in ("add", "remove"):
        words = _words(parsed, 2 if verb == "add" else 1, "<group> <session>..." if verb == "add" else "<session>...")
        group, session_ids = (words[0], words[1:]) if verb == "add" else (None, words)
        result = _call(parsed, "session-groups:assign", [{"group": group, "sessionIds": session_ids}])
        count = len(result["sessionIds"])
        if result.get("group"):
            message = f"Moved {count} Session{_plural(count)} into {result['group']['name']}."
            return _output(parsed, {"group": result["group"], "message": message}, [message])
        message = f"Took {count} Session{_plural(count)} out of their group."
        return _output(parsed, {"message": message}, [message])
    raise RunpaneError("ERR_RUNPANE_UNKNOWN_COMMAND", f"runpane {parsed.command} is not a groups command.", "Run `runpane groups --help`.")
