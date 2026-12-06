"""`runpane profiles updates|update` (T-164 P-5): profile plugin updates.

Pane checks, packs, validates and installs; this module shapes requests and output, line for line
as the npm CLI does. Pane refuses both while Profiles is off.
"""

from __future__ import annotations

import json
import time
from typing import Any, Dict, List

from .daemon_client import invoke_daemon
from .notify import RunpaneError


def version_text(ref: Dict[str, Any]) -> str:
    """A version as people read it: `0.1.12`, else the commit's first 7 characters."""
    if ref.get("version"):
        return str(ref["version"])
    commit = ref.get("commit")
    if commit:
        return "the bundled version" if str(commit).startswith("bundle-") else str(commit)[:7]
    return "unknown"


def _plural(count: int, word: str) -> str:
    return f"{count} {word}{'' if count == 1 else 's'}"


def _round(value: float) -> int:
    # JavaScript's Math.round: halves go up.
    return int(value + 0.5) if value >= 0 else -int(-value + 0.5)


def _ago(at: float, now: float) -> str:
    minutes = max(0, _round((now - at) / 60000))
    if minutes < 1:
        return "just now"
    if minutes < 60:
        return f"{minutes} min ago"
    hours = _round(minutes / 60)
    return f"{hours} h ago" if hours < 48 else f"{_round(hours / 24)} days ago"


def updates_lines(result: Dict[str, Any], now: float) -> List[str]:
    lines: List[str] = []
    checked_at = result.get("checkedAt")
    checked = "Not checked for updates yet." if checked_at is None else f"Checked {_ago(checked_at, now)}."
    updates = result.get("updates") or []
    counted = [update for update in updates if not update.get("skipped")]
    lines.append(f"Updates for {_plural(int(result.get('profiles') or 0), 'profile')}. {checked}" if counted else f"Every profile is up to date. {checked}")
    for update in updates:
        changes = update.get("changes") or []
        profiles = update.get("profiles") or []
        notes = " · ".join(note for note in (
            "comes with this Pane" if update.get("bundled") else (_plural(len(changes), "change") if changes else None),
            f"updates {', '.join(profiles)}" if profiles else None,
            "skipped after a roll back" if update.get("skipped") else None,
        ) if note)
        lines.append(f"  {update['plugin']}  {version_text(update.get('from') or {})} → {version_text(update.get('to') or {})}{f'  ({notes})' if notes else ''}")
        failed = update.get("failed")
        if failed:
            file = failed.get("file")
            extra = f" ({file})" if file and file not in failed["reason"] else ""
            lines.append(f"    didn't pass its checks: {failed['reason']}{extra}")
    if counted:
        lines.append("Install one when the person asks: runpane profiles update <plugin> --yes, or --all --yes.")
    return lines


def update_result_lines(results: List[Dict[str, Any]]) -> List[str]:
    updated = [result for result in results if result.get("ok")]
    if len(results) == 1:
        only = results[0]
        if only.get("ok"):
            return [f"Updated {only['plugin']} to {version_text(only['to'])}. Running Sessions keep {version_text(only['from'])} until they reload their profile."]
        reason = only.get("reason") or "it didn't pass its checks"
        return [f"{only['plugin']} {version_text(only['to'])} wasn't installed: {reason}. {only['plugin']} stays on {version_text(only['from'])}."]
    lines = [f"Updated {len(updated)} of {len(results)}.{' Running Sessions keep their version until they reload their profile.' if updated else ''}"]
    for result in results:
        if result.get("ok"):
            lines.append(f"  {result['plugin']}  {version_text(result['from'])} → {version_text(result['to'])}")
        else:
            reason = result.get("reason") or "it didn't pass its checks"
            lines.append(f"  {result['plugin']}  didn't install {version_text(result['to'])}: {reason}")
    return lines


def run_profiles_updates(parsed: Any) -> int:
    request = {"check": True} if parsed.profiles_check else {}
    result = invoke_daemon("runpane:profiles:updates", [request], pane_dir=parsed.pane_dir)
    if parsed.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        for line in updates_lines(result, time.time() * 1000):
            print(line)
    return 0


def run_profiles_update(parsed: Any) -> int:
    plugin = parsed.profile_plugin
    if parsed.all and plugin:
        raise RunpaneError("PROFILES_UPDATE_INVALID", "Pass a plugin or --all, not both. Nothing was changed.", "Run runpane profiles update <plugin> --yes, or runpane profiles update --all --yes.")
    if not parsed.all and not plugin:
        raise RunpaneError("PROFILES_UPDATE_INVALID", "runpane profiles update needs a plugin name or --all. Nothing was changed.", "Run runpane profiles updates to see which plugins have updates.")
    # --yes always, a terminal's y/N included: an update installs only when the person asked for it (review).
    if not parsed.yes:
        raise RunpaneError("ERR_RUNPANE_CONFIRMATION_REQUIRED", "runpane profiles update installs a new version of a plugin, so it needs --yes, given when the person asked for the update. Nothing was changed.", "Rerun with --yes once the person has asked for it.")
    request = {"all": True, "yes": True} if parsed.all else {"plugin": plugin, "yes": True}
    result = invoke_daemon("runpane:profiles:update", [request], pane_dir=parsed.pane_dir)
    if parsed.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        for line in update_result_lines(result.get("results") or []):
            print(line)
    return 0 if all(outcome.get("ok") for outcome in result.get("results") or []) else 1
