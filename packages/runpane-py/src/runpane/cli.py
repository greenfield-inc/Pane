from __future__ import annotations

from dataclasses import dataclass, field
import json
import math
import os
import re
import socket
import sys
from typing import Any, Callable, Dict, List, Optional, Set, Tuple, TypeVar

from .agent_context import run_agent_context
from .daemon_actions import contract_command, run_daemon_action, run_links_create
from .doctor import run_doctor
from .download import download_artifact
from .generated_contract import RUNPANE_CONTRACT
from .command_matching import match_command, is_runpane_local_command
from .installers import (
    install_pane_artifact,
    launch_pane_client,
    resolve_existing_pane_path,
    should_reuse_existing_pane,
    spawn_pane,
    spawn_pane_captured,
    unfinished_install_error,
)
from .workspaces import read_workspace_summary
from .daemon_client import resolve_pane_directory
from .pane_intro import pane_intro, render_pane_intro
from .local_control import (
    has_cadence_value_flag,
    run_agents_doctor,
    run_agents_status,
    run_lock_acquire,
    run_lock_list,
    run_lock_release,
    run_panels_create,
    run_panels_input,
    run_panels_last_message,
    run_panels_list,
    run_panels_output,
    run_panels_screen,
    run_panels_submit,
    run_panels_submit_composer,
    run_panels_wait,
    run_panes_adopt,
    run_panels_resume,
    run_pause,
    run_panes_archive,
    run_panes_create,
    run_panes_focus,
    run_panels_open,
    run_panels_close,
    run_panes_cost,
    run_panes_list,
    run_panes_pin,
    run_panes_rename,
    run_repos_add,
    run_repos_get,
    run_repos_list,
    run_repos_update,
    run_repos_rename,
    run_report,
    run_panels_conversation,
    run_panels_conversation_hook,
    CONVERSATION_ID_PATTERN,
    CONVERSATION_SOURCES,
    missing_conversation_error,
    run_inbox,
    run_inbox_ack,
    run_sessions_associate,
    run_sessions_create,
    run_sessions_detach,
    run_sessions_get,
    run_sessions_list,
    run_sessions_overview,
    run_sessions_set_agent,
    run_sessions_switch_profile,
    run_sessions_reload_profile,
    run_sessions_update,
    run_sessions_pin,
    run_watch,
    run_pr_watch_command,
    run_workspace_state,
)
from .machine import run_machine_cleanup, run_machine_health, run_saved_machine
from .notify import RunpaneError, run_notify
from .todos_feature import is_todo_command, todos_disabled_error, todos_on, without_todo_lines
from .pairing_link import run_link
from .todos import run_todos
from .session_groups import run_groups, run_session_timer
from .messages import run_messages
from .run import EXIT_NOT_RUN, run_command_in_tab
from .secrets import (
    run_secrets_delete,
    run_secrets_exec,
    run_secrets_lease,
    run_secrets_lease_end,
    run_secrets_list,
    run_secrets_request,
    run_secrets_set,
)
from .platforms import detect_platform
from .releases import resolve_release
from .telemetry import (
    WrapperTelemetryContext,
    apply_parsed_args_to_telemetry_context,
    categorize_failure,
    create_initial_telemetry_context,
    record_failure_cause,
    set_setup_selection,
    track_wrapper_event,
)
from .version import print_version
from .update import run_update

SOURCE = "pip"

TARGETS = set(RUNPANE_CONTRACT["enums"]["installTargets"])
FORMATS = set(RUNPANE_CONTRACT["enums"]["artifactFormats"])
CHANNELS = set(RUNPANE_CONTRACT["enums"]["channels"])
AGENTS = set(RUNPANE_CONTRACT["enums"]["agents"])
AGENT_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]*$")
COMMAND_GROUP_HELP_TOPICS = {"panes", "panels", "workspace"}
COMMAND_GROUP_HELP_TOPICS.add("sessions")
COMMAND_GROUP_HELP_TOPICS.add("lock")
COMMAND_GROUP_HELP_TOPICS.add("machine")
COMMAND_GROUP_HELP_TOPICS.add("machines")
COMMAND_GROUP_HELP_TOPICS.add("todos")
COMMAND_GROUP_HELP_TOPICS.add("messages")
COMMAND_GROUP_HELP_TOPICS.add("secrets")
COMMAND_GROUP_HELP_TOPICS.add("devices")
COMMAND_GROUP_HELP_TOPICS.add("browser")
COMMAND_GROUP_HELP_TOPICS.add("groups")
LOCK_DURATION_PATTERN = re.compile(r"^(\d+)(ms|s|m|h)?$")
LOCK_DURATION_UNIT_MS = {"ms": 1, "s": 1_000, "m": 60_000, "h": 3_600_000}
MAX_LOCK_DURATION_MS = 86_400_000

REMOTE_VALUE_FLAGS = {flag["name"] for flag in RUNPANE_CONTRACT["flags"]["remoteValue"]}
REMOTE_BOOLEAN_FLAGS = {flag["name"] for flag in RUNPANE_CONTRACT["flags"]["remoteBoolean"]}
LOCAL_VALUE_FLAGS = {
    value
    for flag in RUNPANE_CONTRACT["flags"]["localValue"]
    for value in [flag["name"], *flag.get("aliases", [])]
}
LOCAL_BOOLEAN_FLAGS = {
    value
    for flag in RUNPANE_CONTRACT["flags"]["localBoolean"]
    for value in [flag["name"], *flag.get("aliases", [])]
}
INLINE_VALUE_FLAGS = {
    *LOCAL_VALUE_FLAGS,
    *(flag["name"] for flag in RUNPANE_CONTRACT["flags"]["wrapper"] if "value" in flag),
    "--command",
}
# Every flag whose next word is its value, never one of the command's own words.
SPACED_VALUE_FLAGS = {
    *LOCAL_VALUE_FLAGS,
    *(flag["name"] for flag in RUNPANE_CONTRACT["flags"]["wrapper"] if "value" in flag),
    *REMOTE_VALUE_FLAGS,
}
# The event kinds `runpane watch --kinds` takes.
WATCH_KINDS: List[str] = RUNPANE_CONTRACT["jsonSchemas"]["workspaceEntry"]["properties"]["kind"]["enum"]
DEFAULTS = RUNPANE_CONTRACT["defaults"]
REPORT_STATES = ["working", "ready", "blocked", "failed", "done"]
NOTIFY_VALUE_FLAGS = {
    "--ui": "notify_ui",
    "--context": "notify_context",
    "--headline": "notify_headline",
    "--subhead": "notify_subhead",
    "--act-in": "report_act_in",
    "--keep": "report_keep",
    "--choices": "notify_choices",
    "--detail": "notify_detail",
    "--detail-label": "notify_detail_label",
    "--suggestions": "notify_suggestions",
    "--action": "notify_action",
    "--links": "notify_links",
    "--relays": "notify_relays",
    "--questions": "notify_questions",
    "--status": "notify_status",
    "--update": "notify_update",
    "--asked": "notify_asked",
    "--what-changed": "notify_what_changed",
    "--close": "notify_close",
}
# Flags one command owns; on any other they are refused rather than ignored.
# Flags only some commands own; on any other they are refused rather than ignored.
FLAG_OWNERS = {
    "--profile": ("sessions switch-profile",),
    "--variant": ("sessions switch-profile",),
    "--new-conversation": ("sessions switch-profile",),
    "--expect-revision": ("sessions switch-profile",),
    "--relays": ("notify",),
    "--questions": ("notify", "report", "todos ask", "todos comment"),
    "--took": ("notify",),
    "--took-as": ("notify",),
    "--close": ("notify",),
    "--status": ("notify", "update", "todos list"),
    "--update": ("notify",),
    "--asked": ("notify",),
    "--what-changed": ("notify",),
    "--decision": ("inbox ack",),
    "--reason": ("secrets request", "secrets lease", "todos drop"),
    "--id": ("secrets lease end",),
    "--site": ("secrets set",),
    "--kind": ("machine cleanup", "todos attach"),
    "--done-when": ("todos create", "todos update"),
    "--parent": ("todos create", "panels create"),
    "--check": ("todos update", "notify"),
    "--uncheck": ("todos update",),
    "--label": ("todos attach",),
    "--no-start": ("todos create",),
    "--escalate": ("todos comment",),
    "--await-reply": ("panels submit",),
    "--no-attachments": ("todos review",),
    "--person-said": ("todos done",),
    "--until": ("todos snooze", "sessions snooze"),
    "--at": ("sessions send-later", "sessions add-trigger"),
    "--why": ("sessions send-later", "sessions add-trigger"),
    "--compact": ("sessions add-trigger",),
    "--compact-message": ("sessions add-trigger",),
    "--trigger": ("sessions remove-trigger",),
    "--description": ("groups create", "groups edit"),
    "--icon": ("groups create", "groups edit"),
    "--color": ("groups create", "groups edit"),
    "--instructions-file": ("groups create", "groups edit"),
    "--before": ("groups move",),
    "--position": ("groups move",),
    "--instructions": ("groups show",),
    "--remind-me": ("todos snooze",),
    "--todo": ("notify", "report", "agents start"),
    "--keep": ("report",),
    "--conversation": ("panels conversation",),
    "--hook": ("panels conversation",),
    "--web": ("links create",),
}
# Commands that can rehearse. Any other refuses --dry-run: ignored, it would let the real thing run.
DRY_RUN_COMMANDS = {
    "install", "update", "repos add", "repos update", "panes create", "panes adopt", "panes archive",
    "panes pin", "panes unpin", "panes rename", "panels close", "machine cleanup",
    # The npm CLI runs this one, and Python says so.
    "handoff",
}
# Commands that pick their computer with --machine. Any other refuses it: ignored, it would let the command run on this one.
MACHINE_COMMANDS = {"handoff", "ask", "models"}
HEAD_PATTERN = re.compile(r"[0-9a-fA-F]{7,40}")
# sessions add-trigger's (and send-later's) and groups' value options, and where each is kept.
GROUP_VALUE_FLAGS = {
    "--at": "at", "--why": "why", "--description": "description", "--icon": "icon", "--color": "color",
    "--instructions-file": "instructionsFile", "--before": "before", "--position": "position",
    "--compact-message": "compactMessage", "--trigger": "trigger",
}


@dataclass
class ParsedArgs:
    command: str
    target: str = DEFAULTS["target"]
    pane_version: str = DEFAULTS["paneVersion"]
    update_scope: str = "both"
    update_status: Optional[str] = None
    update_wait: bool = False
    channel: str = DEFAULTS["channel"]
    format: str = DEFAULTS["format"]
    download_dir: Optional[str] = None
    pane_path: Optional[str] = None
    dry_run: bool = DEFAULTS["dryRun"]
    yes: bool = DEFAULTS["yes"]
    verbose: bool = DEFAULTS["verbose"]
    json: bool = False
    context_command: Optional[str] = None
    pane_dir: Optional[str] = None
    repo: Optional[str] = None
    pane_id: Optional[str] = None
    session_id: Optional[str] = None
    panel_id: Optional[str] = None
    repo_path: Optional[str] = None
    name: Optional[str] = None
    worktree_name: Optional[str] = None
    branch: Optional[str] = None
    base_branch: Optional[str] = None
    folder: Optional[str] = None
    resume: Optional[str] = None
    launch: bool = False
    agent: Optional[str] = None
    tool_command: Optional[str] = None
    chat: bool = False
    # `panels create --chat`: the composer's Full access, permission mode, model and effort, set before the first prompt.
    # --model and --effort keep the names the npm parser gives them (a handoff's receiver there).
    full_access: bool = False
    chat_mode: Optional[str] = None
    handoff_model: Optional[str] = None
    handoff_effort: Optional[str] = None
    agent_farm: Optional[str] = None
    launch_args: Dict[str, str] = field(default_factory=dict)
    # `panels create --parent <token>`: the Agent Farm parent token of a linked agent started with --agent-farm (T-83 P3).
    agent_farm_parent: Optional[str] = None
    title: Optional[str] = None
    url: Optional[str] = None
    file: Optional[str] = None
    placement: Optional[str] = None
    initial_input: Optional[str] = None
    initial_input_file: Optional[str] = None
    as_file_pointer: bool = False
    attachments: List[str] = field(default_factory=list)
    interrupt: bool = False
    panel_input: Optional[str] = None
    panel_input_file: Optional[str] = None
    from_json: Optional[str] = None
    build_script: Optional[str] = None
    run_script: Optional[str] = None
    archive_script: Optional[str] = None
    worktree_folder: Optional[str] = None
    open_ide_command: Optional[str] = None
    system_prompt: Optional[str] = None
    extra_directories: Optional[str] = None
    clear: Optional[List[str]] = None
    # `--env`, repeatable: VAR=NAME for secrets exec, a JSON array of variables for repos update.
    env_args: Optional[List[str]] = None
    env_remove: Optional[List[str]] = None
    # `runpane secrets`: the secret project, exec's --only and --file names and command, and request's reason.
    project: Optional[str] = None
    only: Optional[List[str]] = None
    secret_files: Optional[List[str]] = None
    # secrets lease: the secret names, given as words; secrets lease end --id: the lease to end.
    secret_names: Optional[List[str]] = None
    lease_id: Optional[str] = None
    # secrets set --site: where agents start with the secret.
    secret_sites: Optional[List[str]] = None
    reason: Optional[str] = None
    kind: Optional[str] = None
    exec_command: Optional[List[str]] = None
    timeout_ms: Optional[float] = None
    wait_ready: bool = False
    ready_timeout_ms: Optional[float] = None
    concurrency: Optional[int] = None
    limit: Optional[int] = None
    wait_condition: Optional[str] = None
    contains: Optional[str] = None
    interval_ms: Optional[float] = None
    source: Optional[str] = None
    no_focus: bool = False
    focus: bool = False
    pinned: bool = False
    no_pinned: bool = False
    no_associate: bool = False
    composer_strategy: Optional[str] = None
    force: bool = False
    remove_worktree: bool = False
    merged: bool = False
    closed: bool = False
    watch_as: Optional[str] = None
    watch_since: Optional[int] = None
    watch_epoch: Optional[str] = None
    watch_from: Optional[str] = None
    watch_kinds: List[str] = field(default_factory=list)
    watch_pane_ids: List[str] = field(default_factory=list)
    watch_exclude_pane_ids: List[str] = field(default_factory=list)
    name_contains: Optional[str] = None
    follow: bool = False
    until_event: bool = False
    agents_only: bool = False
    ack_now: bool = False
    include_held_input: bool = False
    watch_format: Optional[str] = None
    heartbeat_seconds: Optional[int] = None
    idle_after_ms: Optional[int] = None
    settle_ms: Optional[int] = None
    blocked_settle_ms: Optional[int] = None
    min_interval_ms: Optional[int] = None
    idle_backoff: bool = False
    expire_after_ms: Optional[float] = None
    all_managed: bool = False
    all_stopped: bool = False
    include_shells: bool = False
    no_held_input: bool = False
    self_test: bool = False
    quiet: bool = False
    report: bool = False
    body_file: Optional[str] = None
    message: Optional[str] = None
    query: Optional[str] = None
    doc: Optional[str] = None
    url: Optional[str] = None
    folder: Optional[str] = None
    keys: Optional[List[str]] = None
    toolsets: Optional[List[str]] = None
    read_only: bool = False
    report_state: Optional[str] = None
    report_pr: Optional[int] = None
    report_head: Optional[str] = None
    summary: Optional[str] = None
    summary_file: Optional[str] = None
    question: Optional[str] = None
    # panels conversation: --conversation, --source (what started it), and --hook.
    conversation_id: Optional[str] = None
    conversation_source: Optional[str] = None
    hook: bool = False
    # links create: print the https://runpane.com/open form of a start link.
    web: bool = False
    expect_report: Optional[bool] = None
    # sessions switch-profile (T-171): the profile, its variant, new-conversation consent and the stale-read guard.
    switch_profile: Optional[str] = None
    switch_variant: Optional[str] = None
    new_conversation: bool = False
    expected_revision: Optional[int] = None
    wait_for_result: bool = False
    wait_timeout_ms: Optional[int] = None
    all: bool = False
    inbox_ids: List[str] = field(default_factory=list)
    # link: the one-time link from another computer's Pane.
    pairing_link: Optional[str] = None
    # inbox ack --decision: the D-n to record on each item.
    inbox_decision: Optional[str] = None
    lock_ttl_ms: Optional[int] = None
    lock_wait_ms: Optional[int] = None
    note: Optional[str] = None
    # `runpane notify`: the question fields as given; JSON ones are parsed and checked when it runs.
    notify_ui: Optional[str] = None
    notify_context: Optional[str] = None
    # `--headline`, `--subhead`: the card's small text, on notify and report --state blocked.
    notify_headline: Optional[str] = None
    notify_subhead: Optional[str] = None
    # `report --state blocked --act-in <panel-id>`: the tab the person must act in.
    report_act_in: Optional[str] = None
    # `report --state done --keep <reason>`: why what the tab still runs stays up.
    report_keep: Optional[str] = None
    notify_choices: Optional[str] = None
    notify_detail: Optional[str] = None
    notify_detail_label: Optional[str] = None
    notify_suggestions: Optional[str] = None
    notify_action: Optional[str] = None
    notify_links: Optional[str] = None
    # `notify --check`: check the card and print it as Pane would post it, posting nothing.
    notify_check: Optional[bool] = None
    notify_relays: Optional[str] = None
    notify_questions: Optional[str] = None
    # `notify --took <id|Q-n> answer|question`: the approval, and the word after it (or `--took-as`).
    notify_took: Optional[str] = None
    notify_took_as: Optional[str] = None
    notify_status: Optional[str] = None
    # `notify --update <id|Q-n> --asked <text> --what-changed <text>`
    notify_update: Optional[str] = None
    notify_asked: Optional[str] = None
    notify_what_changed: Optional[str] = None
    # `notify --close <id|Q-n>`: the asker withdraws its own waiting card.
    notify_close: Optional[str] = None
    # `runpane todos <verb>`: the words after the verb (the to-do, then a title, target, id or text).
    todo_args: List[str] = field(default_factory=list)
    # `runpane reply` and `runpane messages <verb>`: the message id, then reply's text.
    message_args: List[str] = field(default_factory=list)
    await_reply: bool = False
    # todos create|update --done-when, repeatable; a JSON array of lines also works (the MCP tool's input).
    done_when: Optional[List[str]] = None
    todo_parent: Optional[str] = None
    # todos update --check / --uncheck: 1-based done-when lines.
    todo_check: Optional[List[int]] = None
    todo_uncheck: Optional[List[int]] = None
    label: Optional[str] = None
    no_start: bool = False
    escalate: bool = False
    no_attachments: Optional[str] = None
    person_said: Optional[str] = None
    # todos snooze --until <time>, as typed; the CLI reads it in its own zone.
    snooze_until: Optional[str] = None
    # runpane groups <verb>: the words after the verb (the group, then Sessions).
    group_args: List[str] = field(default_factory=list)
    machine_args: List[str] = field(default_factory=list)
    # sessions add-trigger's (and send-later's) and groups' own options, as typed.
    group_flags: Dict[str, Any] = field(default_factory=dict)
    # todos snooze --remind-me: a reminder card for the person instead of waking the agents.
    remind_me: bool = False
    # todos list --status <status>.
    todo_status: Optional[str] = None
    # notify, report and agents start --todo <T-n>: the to-do it belongs to.
    todo: Optional[str] = None
    cron: Optional[str] = None
    help_topic: Optional[str] = None
    remote_setup_args: List[str] = field(default_factory=list)


def main(argv: Optional[List[str]] = None) -> int:
    effective_argv = sys.argv[1:] if argv is None else argv
    # A Claude Code SessionStart hook: silent and exit 0 whatever happens, so it runs before anything that can print.
    hooked = run_conversation_hook_from_argv(effective_argv)
    if hooked is not None:
        return hooked
    telemetry_context = create_initial_telemetry_context(effective_argv)
    try:
        if not effective_argv:
            return run_tracked_command(
                telemetry_context,
                lambda: run_no_args_entrypoint(telemetry_context),
            )

        try:
            parsed = parse_args(effective_argv)
        except Exception as error:
            telemetry_context["failure_stage"] = "parse"
            telemetry_context["failure_category"] = "validation"
            record_failure_cause(telemetry_context, error)
            track_wrapper_event("runpane_wrapper_command_failed", telemetry_context)
            raise
        apply_parsed_args_to_telemetry_context(telemetry_context, parsed)

        if parsed.command == "version":
            return dispatch_parsed_command(parsed, telemetry_context)

        return run_tracked_command(
            telemetry_context,
            lambda: dispatch_parsed_command(parsed, telemetry_context),
        )
    except Exception as error:
        if effective_argv and effective_argv[0] == "watch":
            line = f"WATCH ERROR {type(error).__name__}: {error}"
            print(line, flush=True)
            print(line, file=sys.stderr, flush=True)
            return 2
        own_args = effective_argv[: effective_argv.index("--")] if "--" in effective_argv else effective_argv
        print_failure(error, "--json" in own_args)
        # `runpane run` keeps 1 for the command's own status.
        return EXIT_NOT_RUN if is_run_argv(effective_argv) else 1


def is_run_argv(argv: List[str]) -> bool:
    """Whether argv is a `runpane run`, even when its options do not parse."""
    args = list(argv)
    take_leading_pane_dir(args)
    return args[:1] == ["run"]


def hook_words(argv: List[str]) -> List[str]:
    """The command words of an argv: everything but flags and the `--pane-dir` value."""
    return [arg for index, arg in enumerate(argv) if not arg.startswith("-") and (index == 0 or argv[index - 1] != "--pane-dir")]


def is_conversation_hook_argv(argv: List[str]) -> bool:
    return hook_words(argv)[:2] == ["panels", "conversation"] and "--hook" in argv


def run_conversation_hook_from_argv(argv: List[str], env: Optional[Dict[str, str]] = None) -> Optional[int]:
    """`runpane panels conversation --hook` (or `runpane session-start`, its Agent Farm alias, D-403) straight from argv,
    before telemetry or any output. None for any other command line."""
    # The WSL Session bridge appends `--pane-dir <dir>`, so the alias keeps its other arguments.
    if hook_words(argv)[:1] == ["session-start"]:
        rest = list(argv)
        rest.remove("session-start")
        argv = ["panels", "conversation", "--hook"] + rest
    if not is_conversation_hook_argv(argv):
        return None
    try:
        parsed = parse_args(argv)
        if parsed.command != "panels conversation" or not parsed.hook:
            return 0
        pane_dir = parsed.pane_dir
    except BaseException:
        return 0
    return run_panels_conversation_hook(env, pane_dir=pane_dir)


def print_failure(error: Exception, as_json: bool) -> None:
    """People read stderr; with --json, stdout also carries {ok: false, error: {code, message, next}}."""
    code = getattr(error, "code", None)
    next_step = getattr(error, "next", None)
    failure: Dict[str, str] = {"code": code if isinstance(code, str) else "ERR_RUNPANE_FAILED", "message": str(error)}
    if isinstance(next_step, str):
        failure["next"] = next_step
    if as_json:
        print(json.dumps({"ok": False, "error": failure}, indent=2))
    print(f"{failure['message']}\nNext: {next_step}" if "next" in failure else failure["message"], file=sys.stderr)


def dispatch_parsed_command(parsed: ParsedArgs, telemetry_context: WrapperTelemetryContext) -> int:
    handler = COMMAND_HANDLERS.get(parsed.command)
    if handler is None:
        raise ValueError(f"Unsupported command: {parsed.command}")
    # To-dos is removed: `todos ...` refuses here.
    if not todos_on():
        if is_todo_command(parsed.command):
            raise todos_disabled_error()
        # An older prompt's `--todo` still lets the report, card or agent through, unlinked.
        parsed.todo = None
    return handler(parsed, telemetry_context)


def run_tracked_command(telemetry_context: WrapperTelemetryContext, execute: Callable[[], int]) -> int:
    """Reports real failures only: anything raised, and a non-zero exit from the wrapper's own install or
    update work. Other commands' exit codes are documented results (panels wait not ready, doctor
    findings, watch timeouts) and send nothing."""
    try:
        code = execute()
        telemetry_context["exit_code"] = code
        if code != 0 and telemetry_context.get("resolved_command") in {"install", "update"}:
            telemetry_context.setdefault("failure_stage", infer_failure_stage(telemetry_context))
            telemetry_context.setdefault("failure_category", "process_exit")
            track_wrapper_event("runpane_wrapper_command_failed", telemetry_context)
        return code
    except Exception as error:
        telemetry_context.setdefault("failure_stage", "unknown")
        record_failure_cause(telemetry_context, error)
        track_wrapper_event("runpane_wrapper_command_failed", telemetry_context)
        raise


def infer_failure_stage(telemetry_context: WrapperTelemetryContext) -> str:
    if telemetry_context.get("resolved_command") == "install" and telemetry_context.get("target") == "daemon":
        return "remote_setup"
    return "unknown"


def run_no_args_entrypoint(telemetry_context: WrapperTelemetryContext) -> int:
    if not is_interactive_shell():
        telemetry_context["resolved_command"] = "help"
        print(render_pane_intro(pane_intro(resolve_pane_directory())) + "\n")
        print(help_text(None, todos_on()))
        return 0

    return run_interactive_wizard(telemetry_context)


def is_interactive_shell() -> bool:
    return bool(sys.stdin.isatty() and sys.stdout.isatty() and not os.environ.get("CI"))


def run_interactive_wizard(telemetry_context: WrapperTelemetryContext) -> int:
    print("Pane setup")
    print("Choose what this machine should do. You can rerun setup any time.")
    print("Commands: runpane help, runpane doctor, runpane doctor --json, runpane agent-context --json")
    print()
    print("1) Install Pane desktop app on this machine")
    print("2) Set up this machine as a remote host")
    print("3) Update Pane desktop app")
    print("4) Run diagnostics")
    print()

    action = ask_choice("Choose an action [1]: ", {
        "": "client",
        "1": "client",
        "client": "client",
        "install": "client",
        "desktop": "client",
        "2": "daemon",
        "daemon": "daemon",
        "remote": "daemon",
        "host": "daemon",
        "3": "update",
        "update": "update",
        "4": "doctor",
        "doctor": "doctor",
        "diagnostics": "doctor",
    })

    if action == "client":
        print()
        print("Installing Pane desktop app on this machine...")
        set_setup_selection(telemetry_context, "install", "client")
        return install_or_update(create_parsed_args("install", target="client"), telemetry_context)
    if action == "update":
        print()
        print("Updating Pane desktop app on this machine...")
        set_setup_selection(telemetry_context, "update", "client")
        return run_update(create_parsed_args("update", target="client"))
    if action == "doctor":
        print()
        print("Running runpane diagnostics...")
        set_setup_selection(telemetry_context, "doctor")
        return run_doctor(create_parsed_args("doctor"), SOURCE)

    print()
    print("A remote host runs your repos, terminals, agents, and git state.")
    print("Your desktop Pane or browser client connects with the generated pane-remote:// code.")

    default_label = socket.gethostname() or "Remote Host"
    label = input(f"Remote host label [{default_label}]: ").strip() or default_label

    print()
    print("Pane will install Tailscale if needed and guide you through signing in.")
    print("For SSH or a manual URL, use runpane install daemon --help.")
    remote_setup_args = [
        "--label", label,
        "--prefer-tunnel", "tailscale",
        "--interactive-tailscale-setup",
        "--auto-listen-port",
    ]

    print()
    print("Setting up this machine as a Pane remote host...")
    print("When setup finishes, paste the printed pane-remote:// code into Pane or runpane.com/app.")

    set_setup_selection(telemetry_context, "install", "daemon")
    return install_or_update(create_parsed_args(
        "install",
        target="daemon",
        remote_setup_args=remote_setup_args,
    ), telemetry_context)


ChoiceT = TypeVar("ChoiceT", bound=str)


def ask_choice(prompt: str, choices: Dict[str, ChoiceT]) -> ChoiceT:
    while True:
        answer = input(prompt).strip().lower()
        choice = choices.get(answer)
        if choice:
            return choice
        print(f"Choose one of: {', '.join(key for key in choices.keys() if key)}")


def create_parsed_args(command: str, **overrides: object) -> ParsedArgs:
    parsed = ParsedArgs(command=command)
    for key, value in overrides.items():
        setattr(parsed, key, value)
    return parsed


def take_leading_pane_dir(args: List[str]) -> List[str]:
    # `runpane --pane-dir <dir> <command>` puts the global flag before the command;
    # set those tokens aside so the command matches, then parse them with the flags.
    taken: List[str] = []
    while args and (args[0] == "--pane-dir" or args[0].startswith("--pane-dir=")):
        width = 2 if args[0] == "--pane-dir" else 1
        taken.extend(args[:width])
        del args[:width]
    return taken


def invalid_agent_error(value: str) -> ValueError:
    return ValueError(f"Invalid --agent {value}. Expected one of: {', '.join(sorted(AGENTS))}. With --chat, --agent takes any agent the host can run.")



def loops_removed_error() -> RunpaneError:
    """Loops became Session triggers (Pane moved each loop to a Session): `runpane loops ...` says where they went."""
    return RunpaneError(
        "ERR_RUNPANE_LOOPS_REMOVED",
        "Loops are now Session triggers: Pane moved each loop to a Session when it updated. Nothing was changed.",
        'Add a repeating trigger with `runpane sessions add-trigger --session <id|name> --name <name> --cron "<expr>" --message <text>`; `runpane sessions get --session <id|name>` shows a Session\'s triggers.',
    )

def parse_args(argv: List[str]) -> ParsedArgs:
    args = list(argv)
    leading_pane_dir_args = take_leading_pane_dir(args)
    if not args or args[0] in {"-h", "--help"}:
        return ParsedArgs(command="help")
    first = args[0]
    if first in {"-v", "--version"}:
        return ParsedArgs(command="version")
    if first == "help":
        args.pop(0)
        if args and args[0] == "autopilot":
            raise autopilot_removed_error()
        return ParsedArgs(command="help", help_topic=" ".join(args) or None)

    if first == "loops":
        raise loops_removed_error()

    group_help_topic = match_command_group_help(args)
    if group_help_topic:
        return ParsedArgs(command="help", help_topic=group_help_topic)

    if first == "autopilot":
        raise autopilot_removed_error()
    matched = match_command(args)
    if not matched:
        group = [command["name"] for command in RUNPANE_CONTRACT["commands"] if command["name"].startswith(f"{first} ")]
        if group:
            # After `workspace <computer>`, the word that follows is the wrong one.
            words = args[2:3] if first == "workspace" and args[2:3] and not args[2].startswith("-") else args[1:2]
            problem = f"Unknown {first} command: {words[0]}" if words and not words[0].startswith("-") else f"runpane {first} needs a command."
            commands = help_text(first, todos_on()) if first in RUNPANE_CONTRACT["help"]["pip"] else "\n".join(["Commands:", *(f"  runpane {name}" for name in group)])
            raise ValueError(f"{problem}\n\n{commands}")
        raise ValueError(f"Unknown command: {first}\n\n{help_text(None, todos_on())}")

    command, tokens = matched
    del args[:len(tokens)]

    parsed = ParsedArgs(command=command)
    if parsed.command in {"secrets exec", "run"}:
        parsed.exec_command = take_exec_command(args, parsed.command)
    if parsed.command == "secrets lease":
        parsed.secret_names = take_secret_names(args)
    if parsed.command == "relay":
        # Every word after `relay` is pane-relay's; this package points to npx instead.
        del args[:]
    if parsed.command == "link":
        parsed.pairing_link = next(iter(take_arguments(args, 1)), None)
    if parsed.command.startswith("todos "):
        parsed.todo_args = take_todo_words(args)
    if parsed.command.startswith("machines "):
        parsed.machine_args = take_todo_words(args)
    if parsed.command.startswith("groups "):
        parsed.group_args = take_todo_words(args)
    if parsed.command == "reply" or parsed.command.startswith("messages "):
        parsed.message_args = take_todo_words(args)
    if parsed.command == "inbox ack":
        parsed.inbox_ids = take_arguments(args)
    if parsed.command == "install" and args and not args[0].startswith("-"):
        target = args.pop(0)
        if target not in TARGETS:
            raise ValueError(f'Unknown install target: {target}. Expected "client" or "daemon".')
        parsed.target = target

    if parsed.command == "update":
        parsed.target = "client"

    args[:0] = leading_pane_dir_args
    parse_flags(args, parsed)
    if parsed.agent is not None and parsed.agent not in AGENTS and not parsed.chat:
        raise invalid_agent_error(parsed.agent)
    if parsed.command == "panes archive":
        validate_panes_archive_args(parsed)
    if parsed.command == "watch" and parsed.follow and parsed.timeout_ms == 0:
        raise ValueError("--timeout-ms must be greater than 0 with --follow.")
    if parsed.command == "watch" and parsed.until_event:
        validate_until_event_args(parsed)
    if parsed.command == "watch" and parsed.session_id is not None and parsed.watch_pane_ids:
        raise ValueError(
            "runpane watch accepts either --session or --pane, not both; "
            "--session already follows every Pane in the Session."
        )
    if parsed.command == "watch" and parsed.session_id is not None and parsed.all_managed:
        raise ValueError("runpane watch accepts either --session or --all-managed, not both.")
    if parsed.command == "watch" and parsed.all_managed and parsed.watch_pane_ids:
        raise ValueError("runpane watch accepts either --all-managed or --pane, not both.")
    if parsed.command == "watch" and parsed.json and parsed.watch_format == "lines":
        raise ValueError("runpane watch accepts either --json or --format lines, not both.")
    cadence_value_flag_present = has_cadence_value_flag(parsed)
    if parsed.command == "watch" and not parsed.follow and (cadence_value_flag_present or parsed.expire_after_ms is not None):
        raise ValueError("--ready-settle, --blocked-settle, --min-interval, and --expire-after require --follow.")
    if parsed.command == "watch" and parsed.watch_since is not None and cadence_value_flag_present:
        raise ValueError(
            "runpane watch accepts either --since or --ready-settle/--blocked-settle/--min-interval, not both (cadence needs a named cursor)."
        )
    if parsed.command == "watch" and parsed.watch_epoch is not None and (parsed.watch_since is None or parsed.watch_as):
        raise ValueError("--epoch requires --since and cannot be combined with --as.")
    if parsed.command == "watch":
        apply_watch_defaults(parsed)
    if parsed.command == "report":
        validate_report_args(parsed)
    if parsed.command == "panels conversation":
        validate_conversation_args(parsed)
    validate_wait_for_result_args(parsed)
    if parsed.command == "inbox ack" and not parsed.all and not parsed.inbox_ids:
        raise ValueError("runpane inbox ack needs the item ids to clear, or --all --session <id|name>.")
    if parsed.command == "inbox ack" and parsed.all and parsed.inbox_ids:
        raise ValueError("runpane inbox ack accepts either item ids or --all, not both.")
    return parsed


OPTION_TOKEN_PATTERN = re.compile(r"--?[a-zA-Z][a-zA-Z0-9-]*(?:=.*)?", re.DOTALL)


def is_option_token(arg: str) -> bool:
    return OPTION_TOKEN_PATTERN.fullmatch(arg) is not None


def take_todo_words(args: List[str], is_option: Callable[[str], bool] = is_option_token, limit: Optional[int] = None) -> List[str]:
    """A command's words: every word that is not an option or an option's value, wherever it stands,
    and everything after `--` (for a title that starts with "-"). They leave `args`."""
    words: List[str] = []
    rest: List[str] = []
    index = 0
    while index < len(args):
        arg = args[index]
        if arg == "--":
            after = args[index + 1:]
            room = len(after) if limit is None else limit - len(words)
            words.extend(after[:room])
            # With its `--`, so a word too many is refused instead of read as an option.
            if after[room:]:
                rest.extend(["--", *after[room:]])
            break
        # Only `-x`, `--flag` or `--flag=value` is an option: text such as "- fix the tests" (an MCP tool's positional input) is a word.
        if not is_option(arg):
            (words if limit is None or len(words) < limit else rest).append(arg)
        else:
            rest.append(arg)
            if arg in SPACED_VALUE_FLAGS and index + 1 < len(args):
                index += 1
                rest.append(args[index])
        index += 1
    args[:] = rest
    return words


def take_arguments(args: List[str], limit: Optional[int] = None) -> List[str]:
    """Ids or a link: at most `limit`. Anything that starts with "-" is an option, so a mistyped one is refused."""
    return take_todo_words(args, lambda arg: arg.startswith("-"), limit)


def take_secret_names(args: List[str]) -> Optional[List[str]]:
    """secrets lease takes the names as words before, between or after its options."""
    names: List[str] = []
    index = 0
    while index < len(args):
        if args[index].startswith("-"):
            index += 2 if args[index] in LOCAL_VALUE_FLAGS else 1
        else:
            names.append(args.pop(index))
    return names or None


def take_exec_command(args: List[str], command_name: str) -> Optional[List[str]]:
    """`--` (or else the first word after the command's options) takes the rest of the line, like the npm CLI."""
    if "--" in args:
        separator = args.index("--")
        command = args[separator + 1:]
        del args[separator:]
        return command
    # PowerShell drops `--` before a .ps1 shim sees it, so the first word that is not one of
    # the command's own options (or its value) starts the command line. On `run`, `--wait` is a switch.
    value_flags = LOCAL_VALUE_FLAGS - {"--wait"} if command_name == "run" else LOCAL_VALUE_FLAGS
    start = 0
    while start < len(args) and args[start].startswith("-"):
        start += 2 if args[start] in value_flags else 1
    if start >= len(args):
        return None
    command = args[start:]
    del args[start:]
    return command


# The commands whose `--wait` is a switch: wait for the worker's report or, on `run`, for the command to end.
WAIT_FOR_RESULT_COMMANDS = {"panels submit", "panels create", "panes create", "run"}


def validate_wait_for_result_args(parsed: ParsedArgs) -> None:
    if parsed.await_reply and parsed.wait_for_result:
        raise ValueError("Pass either --wait (the worker's report) or --await-reply (the receiving agent's runpane reply), not both.")
    # --await-reply and `messages wait` bound their wait for a reply.
    if parsed.wait_timeout_ms is not None and not parsed.wait_for_result and not parsed.await_reply and parsed.command != "messages wait":
        raise ValueError("--timeout only applies with --wait or --await-reply.")
    if not parsed.wait_for_result or parsed.command == "run":
        return
    if parsed.expect_report is False:
        raise ValueError("--wait waits for the worker's report, so it cannot be combined with --no-expect-report.")
    parsed.expect_report = True


def parse_watch_duration(flag: str, value: str, bare_unit: int = 1) -> int:
    if value == "off":
        return 0
    match = re.fullmatch(r"([0-9]+)(ms|s|m|h)?", value)
    units = {"ms": 1, "s": 1000, "m": 60000, "h": 3600000}
    duration = int(match[1]) * units.get(match[2], bare_unit) if match else -1
    if duration < 0 or duration > 2147483647:
        raise ValueError(f"{flag} must be a duration such as 30s, 3m, 3h, or 0 (at most 2147483647ms).")
    return duration


def apply_watch_defaults(parsed: ParsedArgs) -> None:
    defaults = RUNPANE_CONTRACT["defaults"]["watch"]
    if parsed.until_event and not parsed.watch_kinds:
        parsed.watch_kinds = list(defaults["untilEvent"]["kinds"])
    if not parsed.follow:
        return
    follow = defaults["follow"]
    if not parsed.watch_kinds:
        parsed.watch_kinds = list(follow["kinds"])
    for field, key in [("settle_ms", "readySettle"), ("blocked_settle_ms", "blockedSettle"),
                       ("min_interval_ms", "minInterval"), ("idle_after_ms", "idleAfter"),
                       ("expire_after_ms", "expireAfter")]:
        if getattr(parsed, field) is None:
            setattr(parsed, field, parse_watch_duration(key, follow[key]))
    if parsed.heartbeat_seconds is None:
        parsed.heartbeat_seconds = parse_watch_duration("--heartbeat", follow["heartbeat"]) / 1000
    parsed.idle_backoff = follow["idleBackoff"]
    if parsed.watch_since is not None:
        parsed.settle_ms = parsed.blocked_settle_ms = parsed.min_interval_ms = 0
        parsed.idle_backoff = False


def validate_until_event_args(parsed: ParsedArgs) -> None:
    if parsed.follow:
        raise ValueError(
            "runpane watch accepts either --until-event or --follow, not both. "
            "Use --until-event to exit on the first event, or --follow to stream until interrupted."
        )
    if parsed.self_test:
        raise ValueError(
            "runpane watch accepts either --until-event or --self-test, not both. "
            "Run --self-test on its own to probe the watch path."
        )
    if parsed.timeout_ms == 0:
        raise ValueError(
            "--timeout-ms must be greater than 0 with --until-event; it is the total deadline. "
            "Leave it out to wait as long as it takes."
        )


def validate_report_args(parsed: ParsedArgs) -> None:
    if not parsed.report_state:
        raise ValueError(f"runpane report requires --state <{'|'.join(REPORT_STATES)}>.")
    if parsed.summary is not None and parsed.summary_file is not None:
        raise ValueError("runpane report accepts either --summary or --summary-file, not both.")
    if parsed.report_state == "working" and not (parsed.summary or "").strip() and not parsed.summary_file:
        raise ValueError('runpane report --state working requires --summary "<progress line>".')
    if parsed.report_state == "blocked" and not (parsed.question or "").strip():
        raise ValueError('runpane report --state blocked requires --question "<what you need answered>".')
    if parsed.report_state != "blocked" and (parsed.notify_choices is not None or parsed.notify_questions is not None):
        raise ValueError("runpane report takes --choices and --questions only with --state blocked: they are the buttons on its question card.")
    if parsed.report_state != "blocked" and (parsed.notify_headline is not None or parsed.notify_subhead is not None):
        raise ValueError("runpane report takes --headline and --subhead only with --state blocked: they are the small text of its question card.")
    if parsed.report_state != "blocked" and parsed.report_act_in is not None:
        raise ValueError("runpane report takes --act-in only with --state blocked: it is the tab the person must act in to answer its question.")
    if parsed.report_state != "done" and parsed.report_keep is not None:
        raise ValueError("runpane report takes --keep only with --state done: it is why what this tab still runs stays up after its work.")


def autopilot_removed_error() -> RunpaneError:
    """`runpane autopilot ...`: Autopilot was removed from Pane; its commands say so instead of "Unknown command"."""
    return RunpaneError(
        "ERR_AUTOPILOT_REMOVED",
        "Autopilot was removed from Pane, so runpane autopilot no longer exists. Nothing was run.",
        "Answer approvals in Pane's Approvals, or ask a Session's orchestrator.",
    )


def validate_conversation_args(parsed: ParsedArgs) -> None:
    if parsed.hook:
        if (parsed.conversation_id is not None or parsed.conversation_source is not None or parsed.panel_id is not None
                or parsed.pane_id is not None or parsed.json):
            raise RunpaneError(
                "ERR_RUNPANE_INVALID_ARGUMENT",
                "runpane panels conversation --hook reads the conversation from the hook's stdin and the panel from PANE_PANEL_ID, "
                "so it takes no --conversation, --source, --panel, --pane or --json. Nothing was recorded.",
                "Run `runpane panels conversation --hook` from a SessionStart hook, or report by hand with `runpane panels conversation --conversation <id>`.",
            )
        return
    if parsed.conversation_id is None:
        raise missing_conversation_error()


def validate_panes_archive_args(parsed: ParsedArgs) -> None:
    if parsed.pane_id and parsed.session_id:
        raise ValueError("runpane panes archive accepts either --pane or --session, not both.")
    if parsed.merged and not parsed.session_id:
        raise ValueError("--merged requires --session.")
    if parsed.closed and not parsed.session_id:
        raise RunpaneError(
            "ERR_RUNPANE_INVALID_ARGUMENT",
            "--closed requires --session: it adds Panes whose PR closed unmerged to a Session sweep. Nothing was archived.",
            "Run `runpane panes archive --session <id|name> --merged --closed`, or archive one Pane with `runpane panes archive --pane <pane-id>`.",
        )
    if parsed.session_id and not parsed.merged:
        raise ValueError("runpane panes archive --session requires --merged.")
    if parsed.session_id and parsed.force:
        raise ValueError(
            "runpane panes archive --session does not accept --force; archive one Pane with --pane to discard its work."
        )


def parse_lock_ttl(value: str) -> int:
    """A lock TTL such as 90s, 30m, or 2h; a bare number is milliseconds."""
    match = LOCK_DURATION_PATTERN.match(value.strip())
    if not match:
        raise ValueError("--ttl must be a duration such as 90s, 30m, or 2h (a bare number is milliseconds).")
    ttl_ms = int(match.group(1)) * LOCK_DURATION_UNIT_MS[match.group(2) or "ms"]
    if ttl_ms < 1_000 or ttl_ms > MAX_LOCK_DURATION_MS:
        raise ValueError("--ttl must be between 1s and 24h.")
    return ttl_ms


def parse_non_negative_int_flag(flag: str, value: str) -> int:
    try:
        parsed = int(value)
    except ValueError as error:
        raise ValueError(f"{flag} must be a non-negative integer.") from error
    if parsed < 0:
        raise ValueError(f"{flag} must be a non-negative integer.")
    return parsed


def split_inline_values(raw_args: List[str]) -> Tuple[List[str], Set[int]]:
    """Split `--flag=value` for runpane's own value flags; such values are literal even if they start with "-"."""
    args: List[str] = []
    literal_values: Set[int] = set()
    for arg in raw_args:
        flag, separator, value = arg.partition("=")
        if separator and flag in INLINE_VALUE_FLAGS:
            args.append(flag)
            literal_values.add(len(args))
            args.append(value)
        else:
            args.append(arg)
    return args, literal_values


def parse_flags(raw_args: List[str], parsed: ParsedArgs) -> None:
    if parsed.command.startswith(("devices ", "browser ")):
        # npm-only: any of its options gets its help and the npm-only message.
        own_args = raw_args[: raw_args.index("--")] if "--" in raw_args else raw_args
        if "-h" in own_args or "--help" in own_args:
            parsed.help_topic = parsed.command
            parsed.command = "help"
        return
    if parsed.command == "watch":
        removed = {
            "--settle": "--ready-settle",
            "--format": "--json (or omit for lines)",
            "--agents-only": "--include-shells to include shells; agents are the default",
            "--all-managed": "omit it; all managed Panes are the default",
            "--quiet": "omit it; heartbeats are off by default",
            "--no-control-lines": "omit it; WATCH OK and errors always print",
            "--idle-backoff": "omit it; backoff is the default",
            "--present": "--follow with individual duration overrides such as --ready-settle 1m --blocked-settle 15s --min-interval 2m",
            "--profile": "--follow with individual duration overrides such as --ready-settle 1m --blocked-settle 15s --min-interval 2m",
        }
        for token in raw_args:
            flag = token.split("=", 1)[0]
            if flag in removed:
                raise ValueError(f"{flag} was removed from runpane watch. Use {removed[flag]}.")
    args, literal_values = split_inline_values(raw_args)
    index = 0
    while index < len(args):
        arg = args[index]
        is_agent_context_command = parsed.command == "agent-context"
        is_local_command = is_runpane_local_command(parsed.command)
        if parsed.command == "update" and arg in {"--pane-only", "--cli-only"}:
            scope = "pane" if arg == "--pane-only" else "cli"
            if parsed.update_scope not in {"both", scope}:
                raise ValueError("--pane-only and --cli-only are mutually exclusive.")
            parsed.update_scope = scope
        elif parsed.command == "update" and arg == "--status":
            index += 1
            parsed.update_status = read_value(args, index, arg, literal_values)
        elif parsed.command == "update" and arg == "--wait":
            parsed.update_wait = True
        elif parsed.command == "update" and arg == "--json":
            parsed.json = True
        elif parsed.command == "update" and arg == "--pane-dir":
            index += 1
            parsed.pane_dir = read_value(args, index, arg, literal_values)
        elif arg in {"-h", "--help"}:
            parsed.help_topic = parsed.command
            parsed.command = "help"
        elif arg == "--dry-run":
            if parsed.command != "help" and parsed.command not in DRY_RUN_COMMANDS:
                raise RunpaneError(
                    "ERR_RUNPANE_NO_DRY_RUN",
                    f"runpane {parsed.command} has no dry run, so it does not take --dry-run. Nothing was changed.",
                    f"Read `runpane help {parsed.command}`, and run it without --dry-run only when you mean to do it.",
                )
            parsed.dry_run = True
        elif arg.startswith("--dry-run="):
            # Setup on a new host passes on flags it doesn't know, so a misread one would let the real thing run.
            raise ValueError("--dry-run takes no value: write it on its own. Nothing was changed.")
        elif arg == "--machine" and parsed.command not in MACHINE_COMMANDS:
            own_form = parsed.command in {"workspace read", "workspace write", "workspace exec"}
            form = parsed.command[len("workspace "):] if own_form else parsed.command
            through_exec = "" if own_form else (
                " A command that runs only on its own computer goes through exec: "
                f"runpane workspace <machine> exec -- runpane {parsed.command}."
            )
            raise RunpaneError(
                "ERR_RUNPANE_INVALID_ARGUMENT",
                f"runpane {parsed.command} does not take --machine. Nothing was changed.",
                f"To use another computer, name it after workspace: runpane workspace <machine> {form}.{through_exec}",
            )
        elif arg in {"--yes", "-y"}:
            parsed.yes = True
        elif arg == "--verbose":
            parsed.verbose = True
        elif is_agent_context_command and arg == "--json":
            parsed.json = True
        elif is_agent_context_command and arg == "--command":
            index += 1
            parsed.context_command = read_value(args, index, arg, literal_values)
        elif (is_agent_context_command or parsed.command == "version") and arg == "--pane-dir":
            # Offline commands accept --pane-dir and ignore it, so one --pane-dir works for every command.
            index += 1
            parsed.pane_dir = read_value(args, index, arg, literal_values)
        elif is_local_command and arg == "--wait" and parsed.command in WAIT_FOR_RESULT_COMMANDS:
            # `lock acquire --wait <ms>` takes a value; on these commands `--wait` is a switch.
            parsed.wait_for_result = True
        elif is_local_command and arg in FLAG_OWNERS and parsed.command not in FLAG_OWNERS[arg]:
            raise ValueError(f"{arg} is only valid with runpane {' or runpane '.join(FLAG_OWNERS[arg])}.")
        elif parsed.command == "notify" and arg == "--check":
            # `todos update --check <n,...>` takes a value; on notify `--check` is a switch.
            parsed.notify_check = True
        elif parsed.command == "notify" and arg == "--took":
            # `notify --took <id|Q-n> answer|question`: the word after the id says how the reply was taken.
            index += 1
            parsed.notify_took = read_value(args, index, arg, literal_values)
            if index + 1 < len(args) and not args[index + 1].startswith("-"):
                index += 1
                set_notify_took_as(parsed, args[index])
        elif is_local_command and arg in LOCAL_BOOLEAN_FLAGS:
            parse_local_boolean_flag(parsed, arg)
        elif is_local_command and arg in LOCAL_VALUE_FLAGS:
            index += 1
            parse_local_value_flag(parsed, arg, read_value(args, index, arg, literal_values))
        elif arg == "--version":
            index += 1
            parsed.pane_version = read_value(args, index, arg, literal_values)
        elif arg == "--download-dir":
            index += 1
            parsed.download_dir = read_value(args, index, arg, literal_values)
        elif arg == "--pane-path":
            index += 1
            parsed.pane_path = read_value(args, index, arg, literal_values)
        elif arg == "--format":
            index += 1
            value = read_value(args, index, arg, literal_values)
            if value not in FORMATS:
                raise ValueError(f"Invalid --format {value}. Expected one of: {', '.join(sorted(FORMATS))}")
            parsed.format = value
        elif arg in REMOTE_VALUE_FLAGS:
            index += 1
            value = read_value(args, index, arg, literal_values)
            if arg == "--channel":
                if value not in CHANNELS:
                    raise ValueError(f"Invalid --channel {value}. Expected stable or nightly.")
                parsed.channel = value
            append_remote_arg(parsed, arg, value)
        elif arg in REMOTE_BOOLEAN_FLAGS:
            append_remote_arg(parsed, arg)
        elif parsed.command == "install" and parsed.target == "daemon":
            parsed.remote_setup_args.append(arg)
            if arg.startswith("-") and index + 1 < len(args) and not args[index + 1].startswith("-"):
                index += 1
                parsed.remote_setup_args.append(args[index])
        else:
            raise ValueError(f"Unknown option for {parsed.command}: {arg.partition('=')[0]}")
        index += 1



def match_command_group_help(args: List[str]) -> Optional[str]:
    if len(args) != 2 or args[1] not in {"-h", "--help"}:
        return None
    return args[0] if args[0] in COMMAND_GROUP_HELP_TOPICS else None


def parse_local_boolean_flag(parsed: ParsedArgs, flag: str) -> None:
    if flag == "--json":
        parsed.json = True
        return
    if flag == "--wait-ready":
        parsed.wait_ready = True
        return
    if flag == "--no-focus":
        parsed.no_focus = True
        return
    if flag == "--focus":
        parsed.focus = True
        return
    if flag in {"--split", "--tab"}:
        placement = flag[2:]
        if parsed.placement and parsed.placement != placement:
            raise ValueError("Use either --split or --tab, not both.")
        parsed.placement = placement
        return
    if flag == "--pinned":
        parsed.pinned = True
        return
    if flag == "--launch":
        parsed.launch = True
        return
    if flag == "--no-pinned":
        parsed.no_pinned = True
        return
    if flag == "--no-associate":
        parsed.no_associate = True
        return
    if flag == "--force":
        parsed.force = True
        return
    if flag == "--interrupt":
        parsed.interrupt = True
        return
    if flag == "--as-file-pointer":
        parsed.as_file_pointer = True
        return
    if flag == "--chat":
        parsed.chat = True
        return
    if flag == "--full-access":
        parsed.full_access = True
        return
    if flag == "--remove-worktree":
        parsed.remove_worktree = True
        return
    if flag == "--merged":
        parsed.merged = True
        return
    if flag == "--closed":
        parsed.closed = True
        return
    if flag == "--follow":
        parsed.follow = True
        return
    if flag == "--until-event":
        parsed.until_event = True
        return
    if flag == "--idle-backoff":
        parsed.idle_backoff = True
        return
    if flag == "--ack-now":
        parsed.ack_now = True
        return
    if flag == "--include-held-input":
        parsed.include_held_input = True
        return
    if flag == "--agents-only":
        parsed.agents_only = True
        return
    if flag == "--all-managed":
        parsed.all_managed = True
        return
    if flag == "--all-stopped":
        parsed.all_stopped = True
        return
    if flag == "--include-shells":
        parsed.include_shells = True
        return
    if flag == "--no-held-input":
        parsed.no_held_input = True
        return
    if flag == "--self-test":
        parsed.self_test = True
        return
    if flag in {"--quiet", "--no-control-lines"}:
        if parsed.command != "watch":
            raise ValueError(f"{flag} is only valid with runpane watch.")
        parsed.quiet = True
        return
    if flag == "--report":
        parsed.report = True
        return
    if flag == "--hook":
        parsed.hook = True
        return
    if flag == "--web":
        parsed.web = True
        return
    if flag == "--fix":
        raise ValueError("runpane doctor --fix updates npm installs of runpane, so it runs only in the npm CLI. Run: npx --yes runpane@latest doctor --fix")
    if flag == "--read-only":
        parsed.read_only = True
        return
    if flag == "--new-conversation":
        parsed.new_conversation = True
        return
    if flag in ("--expect-report", "--no-expect-report"):
        expect_report = flag == "--expect-report"
        if parsed.expect_report is (not expect_report):
            raise ValueError("Pass either --expect-report or --no-expect-report, not both.")
        parsed.expect_report = expect_report
        return
    if flag == "--all":
        parsed.all = True
        return
    if flag == "--compact":
        parsed.group_flags["compact"] = True
        return
    if flag == "--no-start":
        parsed.no_start = True
        return
    if flag == "--escalate":
        parsed.escalate = True
        return
    if flag == "--await-reply":
        parsed.await_reply = True
        return
    if flag == "--remind-me":
        parsed.remind_me = True
        return
    if flag == "--instructions":
        parsed.group_flags["instructions"] = True
        return
    raise ValueError(f"Unknown option for {parsed.command}: {flag}")


def parse_local_value_flag(parsed: ParsedArgs, flag: str, value: str) -> None:
    if flag == "--pane-dir":
        parsed.pane_dir = value
        return
    if flag == "--repo":
        parsed.repo = value
        return
    if flag == "--pane":
        if parsed.command == "watch":
            parsed.watch_pane_ids.append(value)
        else:
            parsed.pane_id = value
        return
    if flag == "--session":
        parsed.session_id = value
        return
    if flag == "--attach":
        parsed.attachments.extend(json_lines(value) if parsed.command == "todos create" else [value])
        return
    if flag == "--done-when":
        parsed.done_when = [*(parsed.done_when or []), *json_lines(value)]
        return
    if flag == "--parent":
        if parsed.command == "panels create":
            parsed.agent_farm_parent = value
        else:
            parsed.todo_parent = value
        return
    if flag in {"--check", "--uncheck"}:
        lines = parse_done_when_lines(flag, value)
        if flag == "--check":
            parsed.todo_check = [*(parsed.todo_check or []), *lines]
        else:
            parsed.todo_uncheck = [*(parsed.todo_uncheck or []), *lines]
        return
    if flag == "--label":
        parsed.label = value
        return
    if flag == "--no-attachments":
        parsed.no_attachments = value
        return
    if flag == "--person-said":
        parsed.person_said = value
        return
    if flag == "--until":
        parsed.snooze_until = value
        return
    if flag in GROUP_VALUE_FLAGS:
        parsed.group_flags[GROUP_VALUE_FLAGS[flag]] = value
        return
    if flag == "--status" and parsed.command == "todos list":
        parsed.todo_status = value
        return
    if flag == "--todo":
        parsed.todo = value
        return
    if flag == "--exclude-pane":
        parsed.watch_exclude_pane_ids.append(value)
        return
    if flag == "--panel":
        parsed.panel_id = value
        return
    if flag == "--path":
        parsed.repo_path = value
        return
    if flag == "--url":
        parsed.url = value
        return
    if flag == "--file":
        if parsed.command == "secrets exec":
            parsed.secret_files = [*(parsed.secret_files or []), value]
        else:
            parsed.file = value
        return
    if flag == "--folder":
        parsed.folder = value
        return
    if flag == "--resume":
        parsed.resume = value
        return
    if flag == "--name":
        parsed.name = value
        return
    if flag == "--worktree-name":
        parsed.worktree_name = value
        return
    if flag == "--branch":
        parsed.branch = value
        return
    if flag in {"--base-branch", "--base"}:
        parsed.base_branch = value
        return
    if flag == "--agent":
        # A chat tab runs any agent the host can run; parse_args refuses it without --chat.
        if value not in AGENTS and not AGENT_ID_PATTERN.match(value):
            raise invalid_agent_error(value)
        parsed.agent = value
        return
    if flag == "--tool-command":
        parsed.tool_command = value
        return
    if flag == "--profile":
        parsed.switch_profile = value
        return
    if flag == "--variant":
        parsed.switch_variant = value
        return
    if flag == "--expect-revision":
        parsed.expected_revision = parse_non_negative_int_flag(flag, value)
        return
    if flag == "--agent-farm":
        parsed.agent_farm = value
        return
    if flag in ("--mode", "--permission-mode"):
        if parsed.chat_mode is not None:
            raise ValueError("Choose one permission mode with --mode or --permission-mode.")
        parsed.chat_mode = value
        return
    if flag == "--model":
        parsed.handoff_model = value
        return
    if flag == "--effort":
        parsed.handoff_effort = value
        return
    if flag == "--arg":
        key, separator, rest = value.partition("=")
        if not separator or not key:
            raise ValueError(f'Invalid --arg "{value}". Expected key=value.')
        parsed.launch_args[key] = rest
        return
    if flag == "--title":
        parsed.title = value
        return
    if flag in {"--initial-input", "--prompt"}:
        parsed.initial_input = value
        return
    if flag == "--text":
        parsed.panel_input = value
        return
    if flag == "--input-file":
        parsed.panel_input_file = value
        return
    if flag in {"--initial-input-file", "--prompt-file"}:
        parsed.initial_input_file = value
        return
    if flag == "--from-json":
        parsed.from_json = value
        return
    if flag == "--build-script":
        parsed.build_script = value
        return
    if flag == "--run-script":
        parsed.run_script = value
        return
    if flag == "--archive-script":
        parsed.archive_script = value
        return
    if flag == "--worktree-folder":
        parsed.worktree_folder = value
        return
    if flag == "--open-ide-command":
        parsed.open_ide_command = value
        return
    if flag == "--extra-directories":
        parsed.extra_directories = value
        return
    if flag == "--system-prompt":
        parsed.system_prompt = value
        return
    if flag == "--clear":
        parsed.clear = [*(parsed.clear or []), *split_list(value)]
        return
    if flag == "--env":
        parsed.env_args = [*(parsed.env_args or []), value]
        return
    if flag == "--env-remove":
        parsed.env_remove = [*(parsed.env_remove or []), *split_list(value)]
        return
    if flag == "--site":
        parsed.secret_sites = [*(parsed.secret_sites or []), *split_list(value)]
        return
    if flag == "--only":
        parsed.only = [*(parsed.only or []), *split_list(value)]
        return
    if flag == "--project":
        parsed.project = value
        return
    if flag == "--kind":
        parsed.kind = value
        return
    if flag == "--reason":
        parsed.reason = value
        return
    if flag == "--id":
        parsed.lease_id = value
        return
    if flag == "--timeout-ms":
        if parsed.command == "watch":
            parsed.timeout_ms = parse_watch_duration(flag, value)
            return
        try:
            timeout_ms = float(value)
        except ValueError as error:
            raise ValueError("--timeout-ms must be a positive number.") from error
        if not math.isfinite(timeout_ms) or timeout_ms < 0 or (timeout_ms == 0 and parsed.command != "watch"):
            raise ValueError("--timeout-ms must be a positive number (watch also accepts 0).")
        parsed.timeout_ms = timeout_ms
        return
    if flag == "--ready-timeout-ms":
        try:
            ready_timeout_ms = float(value)
        except ValueError as error:
            raise ValueError("--ready-timeout-ms must be a positive number.") from error
        if not math.isfinite(ready_timeout_ms) or ready_timeout_ms <= 0:
            raise ValueError("--ready-timeout-ms must be a positive number.")
        parsed.ready_timeout_ms = ready_timeout_ms
        return
    if flag == "--concurrency":
        try:
            concurrency = int(value)
        except ValueError as error:
            raise ValueError("--concurrency must be a positive integer.") from error
        if concurrency <= 0:
            raise ValueError("--concurrency must be a positive integer.")
        parsed.concurrency = concurrency
        return
    if flag == "--limit":
        try:
            limit = int(value)
        except ValueError as error:
            raise ValueError("--limit must be a positive integer.") from error
        if limit <= 0:
            raise ValueError("--limit must be a positive integer.")
        parsed.limit = limit
        return
    if flag == "--for":
        if value not in {"initialized", "ready", "idle", "text", "exit"}:
            raise ValueError("--for must be one of: initialized, ready, idle, text, exit.")
        parsed.wait_condition = value
        return
    if flag == "--contains":
        parsed.contains = value
        return
    if flag == "--interval-ms":
        try:
            interval_ms = float(value)
        except ValueError as error:
            raise ValueError("--interval-ms must be a positive number.") from error
        if not math.isfinite(interval_ms) or interval_ms <= 0:
            raise ValueError("--interval-ms must be a positive number.")
        parsed.interval_ms = interval_ms
        return
    if flag == "--source" and parsed.command == "panels conversation":
        if value not in CONVERSATION_SOURCES:
            raise ValueError(f"--source must be one of: {', '.join(CONVERSATION_SOURCES)}.")
        parsed.conversation_source = value
        return
    if flag == "--source":
        if value not in {"user", "agent"}:
            raise ValueError("--source must be one of: user, agent.")
        parsed.source = value
        return
    if flag == "--strategy":
        if value not in {"auto", "codex-ctrl-enter", "enter"}:
            raise ValueError("--strategy must be one of: auto, codex-ctrl-enter, enter.")
        parsed.composer_strategy = value
        return
    if flag == "--as":
        parsed.watch_as = value
        return
    if flag == "--epoch":
        if not value.strip():
            raise ValueError("--epoch must not be empty.")
        parsed.watch_epoch = value
        return
    if flag == "--since":
        try:
            since = int(value)
        except ValueError as error:
            raise ValueError("--since must be a non-negative integer.") from error
        if since < 0:
            raise ValueError("--since must be a non-negative integer.")
        parsed.watch_since = since
        return
    if flag == "--from":
        if value not in {"now", "earliest"}:
            raise ValueError("--from must be now or earliest.")
        parsed.watch_from = value
        return
    if flag == "--kinds":
        parsed.watch_kinds = [kind.strip() for kind in value.split(",") if kind.strip()]
        unknown = [kind for kind in parsed.watch_kinds if kind not in WATCH_KINDS]
        if unknown:
            quoted = ", ".join(f'"{kind}"' for kind in unknown)
            raise RunpaneError(
                "ERR_RUNPANE_INVALID_ARGUMENT",
                f"Unknown --kinds {quoted}. Valid kinds: {', '.join(WATCH_KINDS)}. Nothing was watched.",
                "Run it again with valid kinds, separated by commas.",
            )
        return
    if flag == "--name-contains":
        parsed.name_contains = value
        return
    if flag == "--format" and parsed.command == "watch":
        raise ValueError("--format was removed from runpane watch. Use --json (or omit for lines).")
    if flag == "--format":
        if parsed.command == "watch":
            if value not in {"lines", "json"}:
                raise ValueError("--format for watch must be lines or json.")
            parsed.watch_format = value
            return
        if value not in FORMATS:
            raise ValueError(f"Invalid --format {value}. Expected one of: {', '.join(sorted(FORMATS))}")
        parsed.format = value
        return
    if flag == "--heartbeat":
        parsed.heartbeat_seconds = parse_watch_duration(flag, value, 1000) / 1000
        return
    if flag == "--expire-after":
        parsed.expire_after_ms = parse_watch_duration(flag, value)
        return
    if flag == "--idle-after":
        parsed.idle_after_ms = parse_watch_duration(flag, value)
        return
    if flag == "--ready-settle":
        parsed.settle_ms = parse_watch_duration(flag, value)
        return
    if flag == "--blocked-settle":
        parsed.blocked_settle_ms = parse_watch_duration(flag, value)
        return
    if flag == "--min-interval":
        parsed.min_interval_ms = parse_watch_duration(flag, value)
        return
    if flag == "--body-file":
        parsed.body_file = value
        return
    if flag == "--message":
        parsed.message = value
        return
    if flag == "--query":
        parsed.query = value
        return
    if flag == "--doc":
        parsed.doc = value
        return
    if flag == "--url":
        parsed.url = value
        return
    if flag == "--folder":
        parsed.folder = value
        return
    if flag == "--keys":
        parsed.keys = [key.strip() for key in value.split(",") if key.strip()]
        return
    if flag == "--toolsets":
        parsed.toolsets = [name.strip() for name in value.split(",") if name.strip()]
        return
    if flag == "--state":
        if value not in REPORT_STATES:
            raise ValueError(f"--state must be one of: {', '.join(REPORT_STATES)}.")
        parsed.report_state = value
        return
    if flag == "--pr":
        if not re.fullmatch(r"[0-9]+", value) or int(value) <= 0 or int(value) > 9007199254740991:
            raise ValueError("--pr must be a positive integer.")
        parsed.report_pr = int(value)
        return
    if flag == "--head":
        if not HEAD_PATTERN.fullmatch(value):
            raise ValueError("--head must be a commit SHA of 7 to 40 hex characters.")
        parsed.report_head = value.lower()
        return
    if flag == "--summary":
        parsed.summary = value
        return
    if flag == "--summary-file":
        parsed.summary_file = value
        return
    if flag == "--question":
        parsed.question = value
        return
    if flag == "--conversation":
        if not CONVERSATION_ID_PATTERN.fullmatch(value):
            raise ValueError('--conversation must be a conversation id: up to 256 letters, digits, ".", "_", ":" or "-", starting with a letter or digit.')
        parsed.conversation_id = value
        return
    if flag == "--ttl":
        parsed.lock_ttl_ms = parse_lock_ttl(value)
        return
    if flag == "--timeout":
        parsed.wait_timeout_ms = parse_watch_duration(flag, value)
        return
    if flag == "--wait":
        wait_ms = parse_non_negative_int_flag(flag, value)
        if wait_ms > MAX_LOCK_DURATION_MS:
            raise ValueError("--wait must be at most 86400000 (24h).")
        parsed.lock_wait_ms = wait_ms
        return
    if flag == "--note":
        parsed.note = value
        return
    if flag == "--took-as":
        set_notify_took_as(parsed, value)
        return
    if flag in NOTIFY_VALUE_FLAGS:
        setattr(parsed, NOTIFY_VALUE_FLAGS[flag], value)
        return
    if flag == "--cron":
        parsed.cron = value
        return
    if flag == "--decision":
        parsed.inbox_decision = value
        return
    raise ValueError(f"Unknown option for {parsed.command}: {flag}")




def json_lines(value: str) -> List[str]:
    """A JSON array of strings (what an MCP tool sends for a repeatable flag) as its items; any other text as itself."""
    if not value.lstrip().startswith("["):
        return [value]
    try:
        items = json.loads(value)
    except ValueError:
        return [value]
    if isinstance(items, list) and all(isinstance(item, str) for item in items):
        return items
    return [value]


def parse_done_when_lines(flag: str, value: str) -> List[int]:
    """`--check 1,3`: 1-based done-when line numbers."""
    items = split_list(value)
    if not items or any(not re.fullmatch(r"[0-9]+", item) or int(item) < 1 for item in items):
        raise ValueError(f"{flag} takes done-when line numbers from 1, such as 2 or 1,3.")
    return [int(item) for item in items]


def split_list(value: str) -> List[str]:
    return [item.strip() for item in value.split(",") if item.strip()]


def append_remote_arg(parsed: ParsedArgs, flag: str, value: Optional[str] = None) -> None:
    if parsed.command == "install" and parsed.target == "daemon":
        parsed.remote_setup_args.append(flag)
        if value is not None:
            parsed.remote_setup_args.append(value)
        return
    raise ValueError(f'{flag} is only valid with "runpane install daemon".')


REPO_SETTING_FLAGS = {"--build-script", "--run-script", "--archive-script", "--worktree-folder", "--open-ide-command", "--system-prompt", "--extra-directories"}


def set_notify_took_as(parsed: ParsedArgs, value: str) -> None:
    if parsed.notify_took_as is not None:
        raise ValueError("Say answer or question once: after --took <id|Q-n>, or as --took-as.")
    parsed.notify_took_as = value


def read_value(args: List[str], index: int, flag: str, literal_values: Set[int]) -> str:
    if index in literal_values:
        return args[index]
    # --site "" clears the saved website.
    if flag == "--site" and index < len(args) and args[index] == "":
        return ""
    # repos update settings take any text, and an empty value clears the setting.
    # A bare long flag (--json) means the value was left out; --flag=value passes one literally.
    clearable = flag in REPO_SETTING_FLAGS
    if clearable and index < len(args) and args[index] == "":
        return ""
    bare_flag = index < len(args) and re.fullmatch(r"--[a-z][a-z-]*", args[index]) is not None
    free_text = (clearable and not bare_flag) or flag in {"--text", "--prompt", "--initial-input", "--title", "--name", "--name-contains", "--reason", "--asked", "--what-changed", "--done-when", "--no-attachments", "--person-said"}
    if index >= len(args) or not args[index] or (not free_text and args[index].startswith("-") and args[index] != "-"):
        raise ValueError(f"{flag} requires a value.")
    return args[index]


def run_daemon_repair(parsed: ParsedArgs) -> int:
    executable = resolve_existing_pane_path(parsed.pane_path)
    if not executable:
        raise RuntimeError("Pane is not installed. Install Pane first, then rerun runpane daemon repair.")
    confirm_daemon_repair(parsed)
    pane_dir = parsed.pane_dir or os.path.join(os.path.expanduser("~"), ".pane_remote")
    args = ["--remote-setup", "--remote-repair-service", "--pane-dir", pane_dir]
    if parsed.json:
        child = spawn_pane_captured(executable, [*args, "--json"])
        try:
            result = json.loads(child.stdout.strip())
        except (TypeError, ValueError) as error:
            raise RuntimeError(
                f"Pane returned an invalid daemon repair result: {child.stderr.strip() or error}"
            ) from error
        if not valid_daemon_repair_result(result):
            raise RuntimeError("Pane returned an invalid daemon repair result: response did not match the contract schema.")
        print(json.dumps(result, indent=2))
        return 0 if child.returncode == 0 and result["ok"] is True else 1
    print(f"runpane: repairing the remote daemon service in {pane_dir}...")
    return spawn_pane(executable, args)


def valid_daemon_repair_result(result) -> bool:
    if not isinstance(result, dict):
        return False
    return (
        type(result.get("ok")) is bool
        and type(result.get("changed")) is bool
        and isinstance(result.get("paneDir"), str)
        and result.get("strategy") in {"systemd-user", "launch-agent", "scheduled-task", "manual", "skipped"}
        and isinstance(result.get("launcherPath"), str)
        and isinstance(result.get("before"), dict)
        and isinstance(result.get("after"), dict)
        and isinstance(result.get("message"), str)
    )


def confirm_daemon_repair(parsed: ParsedArgs) -> None:
    if parsed.yes:
        return
    if parsed.json or not sys.stdin.isatty() or not sys.stdout.isatty():
        raise RuntimeError("runpane daemon repair restarts the remote daemon service. Rerun with --yes to confirm.")
    answer = input("Repair and restart the Pane remote daemon service? [y/N] ").strip().lower()
    if answer not in {"y", "yes"}:
        raise RuntimeError("Daemon repair cancelled.")


def install_or_update(parsed: ParsedArgs, telemetry_context: Optional[WrapperTelemetryContext] = None) -> int:
    target = "client" if parsed.command == "update" else parsed.target
    context = telemetry_context if telemetry_context is not None else create_install_telemetry_context(parsed, target)
    context["target"] = target
    context["pane_version"] = parsed.pane_version
    context["channel"] = parsed.channel
    context["format"] = parsed.format
    context["dry_run"] = parsed.dry_run

    if not parsed.dry_run and should_reuse_existing_pane(parsed, target):
        existing = resolve_existing_pane_path(parsed.pane_path)
        if existing:
            print(f"runpane: using existing Pane executable at {existing}")
            print("runpane: starting remote setup...")
            context["install_kind"] = "existing"
            code = spawn_pane(existing, ["--remote-setup", *parsed.remote_setup_args])
            context["exit_code"] = code
            if code != 0:
                context["failure_stage"] = "remote_setup"
                context["failure_category"] = "process_exit"
            return code

    try:
        platform = detect_platform()
        context["platform"] = platform
    except Exception as error:
        context["failure_stage"] = "resolve_release"
        context["failure_category"] = categorize_failure(error)
        raise

    print(f"runpane: resolving Pane release {parsed.pane_version}...")
    try:
        resolved = resolve_release(
            version=parsed.pane_version,
            channel=parsed.channel,
            source=SOURCE,
            platform=platform,
            format_name=parsed.format,
            target=target,
        )
        context["resolved_format"] = resolved.format
    except Exception as error:
        context["failure_stage"] = "resolve_release"
        context["failure_category"] = categorize_failure(error)
        raise

    if parsed.dry_run:
        print("runpane dry run")
        print(f"Command: {parsed.command}")
        print(f"Target: {target}")
        print(f"Pane release: {parsed.pane_version}")
        print(f"Channel: {parsed.channel}")
        print(f"Format: {parsed.format}")
        print(f"Artifact: {resolved.artifact['name']}")
        print(f"Preferred download: {resolved.preferred_download_url}")
        print(f"GitHub fallback: {resolved.fallback_download_url}")
        if parsed.pane_path:
            print(f"Existing Pane path: {parsed.pane_path}")
        if target == "daemon":
            forwarded = " ".join(parsed.remote_setup_args)
            print(f"Pane command: <pane executable> --remote-setup {forwarded}".strip())
        return 0

    print(f"runpane: selected {resolved.artifact['name']}")
    print(f"runpane: downloading {resolved.artifact['name']}...")
    track_wrapper_event("runpane_wrapper_download_requested", context)

    def on_fallback_used(error: Exception) -> None:
        fallback_context = dict(context)
        fallback_context["used_fallback"] = True
        fallback_context["failure_stage"] = "download"
        fallback_context["failure_category"] = categorize_failure(error)
        track_wrapper_event("runpane_wrapper_github_fallback_used", fallback_context)

    try:
        artifact = download_artifact(
            resolved,
            parsed.download_dir,
            parsed.verbose,
            on_fallback_used=on_fallback_used,
        )
        context["used_fallback"] = artifact.used_fallback
        track_wrapper_event("runpane_wrapper_download_succeeded", context)
    except Exception as error:
        failure_category = categorize_failure(error)
        context["failure_stage"] = "checksum" if failure_category == "checksum" else "download"
        context["failure_category"] = failure_category
        track_wrapper_event("runpane_wrapper_download_failed", context)
        raise

    fallback = " from GitHub fallback" if artifact.used_fallback else ""
    print(f"runpane: downloaded {artifact.file_name}{fallback}")
    print("runpane: installing Pane...")
    try:
        installed = install_pane_artifact(artifact, parsed, platform, resolved.format, target)
        context["install_kind"] = installed.install_kind
    except Exception as error:
        context["failure_stage"] = "install"
        context["failure_category"] = categorize_failure(error)
        raise
    unfinished = unfinished_install_error(installed, resolved.format, target, artifact.file_name)
    if unfinished is not None:
        context["failure_stage"] = "install"
        context["failure_category"] = categorize_failure(unfinished)
        raise unfinished

    if target == "daemon":
        print("runpane: starting remote setup...")
        code = spawn_pane(installed.executable_path, ["--remote-setup", *parsed.remote_setup_args])
        context["exit_code"] = code
        if code != 0:
            context["failure_stage"] = "remote_setup"
            context["failure_category"] = "process_exit"
        return code

    if installed.install_kind == "installed":
        try:
            launch_pane_client(installed.executable_path)
        except Exception as error:
            context["failure_stage"] = "launch"
            context["failure_category"] = categorize_failure(error)
            raise

    print(f"Pane {'found' if installed.install_kind == 'existing' else 'installed'}: {installed.executable_path}")
    return 0


def create_install_telemetry_context(parsed: ParsedArgs, target: str) -> WrapperTelemetryContext:
    return {
        "command": parsed.command,
        "resolved_command": parsed.command if parsed.command in {"install", "update"} else None,
        "target": target,
        "pane_version": parsed.pane_version,
        "channel": parsed.channel,
        "format": parsed.format,
        "dry_run": parsed.dry_run,
    }


def help_text(topic: Optional[str], todos: bool = True) -> str:
    """The help for a topic, or the overview. With To-dos off it carries no to-do text, and a `todos` topic refuses."""
    if not todos and topic is not None and is_todo_command(topic):
        raise todos_disabled_error()
    help_topics = RUNPANE_CONTRACT["help"]["pip"]
    lines = [*help_topics.get(topic or "default", help_topics["default"]), *help_notes(topic)]
    if topic in ("report", "reply"):
        lines.extend([
            "",
            "If your runpane report answers a pending message from your orchestrator, reply with one line.",
            'Use its message id, for example `runpane reply M-12 "Done; see my report."`',
        ])
    return "\n".join(lines if todos else without_todo_lines(lines))


def help_notes(topic: Optional[str]) -> List[str]:
    """The command's agent notes, for a command whose help carries them (the notify tool description's rules)."""
    command = RUNPANE_CONTRACT["agentContext"]["commands"].get(topic or "")
    if not command or not command.get("helpIncludesNotes"):
        return []
    return ["", "Notes:", *("  " + note for note in command["notes"])]


def print_help(parsed: ParsedArgs) -> int:
    # Help notes carry characters such as "\u2192" that a Windows pipe's code page can't encode; npm's runpane prints UTF-8 too.
    reconfigure = getattr(sys.stdout, "reconfigure", None)
    if reconfigure:
        reconfigure(encoding="utf-8")
    if not parsed.help_topic:
        print(render_pane_intro(pane_intro(resolve_pane_directory(parsed.pane_dir))) + "\n")
    print(help_text(parsed.help_topic, todos_on()))
    if not parsed.help_topic or parsed.help_topic == "workspace":
        print("\n".join(["", *read_workspace_summary(parsed.pane_dir)["lines"]]))
    return 0


def run_unsupported_contract(parsed: ParsedArgs, context: WrapperTelemetryContext) -> int:
    print(help_text(parsed.command, todos_on()), file=sys.stderr)
    return 2

COMMAND_HANDLERS: Dict[str, Callable[[ParsedArgs, WrapperTelemetryContext], int]] = {
    "setup": lambda parsed, context: run_no_args_entrypoint(context),
    "version": lambda parsed, context: print_version(parsed.pane_path),
    "doctor": lambda parsed, context: run_doctor(parsed, SOURCE),
    "daemon repair": lambda parsed, context: run_daemon_repair(parsed),
    "agent-context": lambda parsed, context: run_agent_context(parsed),
    "links create": lambda parsed, context: run_links_create(parsed),
    "repos list": lambda parsed, context: run_repos_list(parsed),
    "repos add": lambda parsed, context: run_repos_add(parsed),
    "repos get": lambda parsed, context: run_repos_get(parsed),
    "repos update": lambda parsed, context: run_repos_update(parsed),
    "repos rename": lambda parsed, context: run_repos_rename(parsed),
    "secrets list": lambda parsed, context: run_secrets_list(parsed),
    "secrets set": lambda parsed, context: run_secrets_set(parsed),
    "secrets delete": lambda parsed, context: run_secrets_delete(parsed),
    "secrets exec": lambda parsed, context: run_secrets_exec(parsed),
    "secrets request": lambda parsed, context: run_secrets_request(parsed),
    "secrets lease": lambda parsed, context: run_secrets_lease(parsed),
    "secrets lease end": lambda parsed, context: run_secrets_lease_end(parsed),
    "sessions list": lambda parsed, context: run_sessions_list(parsed),
    "sessions create": lambda parsed, context: run_sessions_create(parsed),
    "sessions get": lambda parsed, context: run_sessions_get(parsed),
    "sessions update": lambda parsed, context: run_sessions_update(parsed),
    "sessions pin": lambda parsed, context: run_sessions_pin(parsed, True),
    "sessions unpin": lambda parsed, context: run_sessions_pin(parsed, False),
    "sessions pause": lambda parsed, context: run_pause(parsed, "session", "pause"),
    "sessions resume": lambda parsed, context: run_pause(parsed, "session", "resume"),
    "sessions set-agent": lambda parsed, context: run_sessions_set_agent(parsed),
    "sessions switch-profile": lambda parsed, context: run_sessions_switch_profile(parsed),
    "sessions reload-profile": lambda parsed, context: run_sessions_reload_profile(parsed),
    "sessions associate": lambda parsed, context: run_sessions_associate(parsed),
    "sessions detach": lambda parsed, context: run_sessions_detach(parsed),
    "sessions overview": lambda parsed, context: run_sessions_overview(parsed),
    "lock acquire": lambda parsed, context: run_lock_acquire(parsed),
    "lock release": lambda parsed, context: run_lock_release(parsed),
    "lock list": lambda parsed, context: run_lock_list(parsed),
    "machines save": lambda parsed, context: run_saved_machine(parsed),
    "machines forget": lambda parsed, context: run_saved_machine(parsed),
    "machine health": lambda parsed, context: run_machine_health(parsed),
    "machine cleanup": lambda parsed, context: run_machine_cleanup(parsed),
    "todos create": lambda parsed, context: run_todos(parsed),
    "todos update": lambda parsed, context: run_todos(parsed),
    "todos attach": lambda parsed, context: run_todos(parsed),
    "todos detach": lambda parsed, context: run_todos(parsed),
    "todos show": lambda parsed, context: run_todos(parsed),
    "todos list": lambda parsed, context: run_todos(parsed),
    "todos assign": lambda parsed, context: run_todos(parsed),
    "todos ask": lambda parsed, context: run_todos(parsed),
    "todos comment": lambda parsed, context: run_todos(parsed),
    "todos review": lambda parsed, context: run_todos(parsed),
    "todos done": lambda parsed, context: run_todos(parsed),
    "todos drop": lambda parsed, context: run_todos(parsed),
    "todos archive": lambda parsed, context: run_todos(parsed),
    "todos start": lambda parsed, context: run_todos(parsed),
    "todos stop": lambda parsed, context: run_todos(parsed),
    "todos snooze": lambda parsed, context: run_todos(parsed),
    "sessions snooze": lambda parsed, context: run_session_timer(parsed),
    "sessions wake": lambda parsed, context: run_session_timer(parsed),
    "sessions send-later": lambda parsed, context: run_session_timer(parsed),
    "sessions add-trigger": lambda parsed, context: run_session_timer(parsed),
    "sessions remove-trigger": lambda parsed, context: run_session_timer(parsed),
    "groups list": lambda parsed, context: run_groups(parsed),
    "groups show": lambda parsed, context: run_groups(parsed),
    "groups create": lambda parsed, context: run_groups(parsed),
    "groups edit": lambda parsed, context: run_groups(parsed),
    "groups delete": lambda parsed, context: run_groups(parsed),
    "groups move": lambda parsed, context: run_groups(parsed),
    "groups add": lambda parsed, context: run_groups(parsed),
    "groups remove": lambda parsed, context: run_groups(parsed),
    "todos wake": lambda parsed, context: run_todos(parsed),
    "panes list": lambda parsed, context: run_panes_list(parsed),
    "panes cost": lambda parsed, context: run_panes_cost(parsed),
    "workspace state": lambda parsed, context: run_workspace_state(parsed),
    "pr watch": lambda parsed, context: run_pr_watch_command(parsed),
    "pr unwatch": lambda parsed, context: run_pr_watch_command(parsed),
    "pr list": lambda parsed, context: run_pr_watch_command(parsed),
    "watch": lambda parsed, context: run_watch(parsed),
    "workspace list": lambda parsed, context: run_unsupported_contract(parsed, context),
    "workspace enable": lambda parsed, context: run_unsupported_contract(parsed, context),
    "theme read": lambda parsed, context: run_unsupported_contract(parsed, context),
    "theme set": lambda parsed, context: run_unsupported_contract(parsed, context),
    "theme reset": lambda parsed, context: run_unsupported_contract(parsed, context),
    "workspace disable": lambda parsed, context: run_unsupported_contract(parsed, context),
    "workspace read": lambda parsed, context: run_unsupported_contract(parsed, context),
    "workspace write": lambda parsed, context: run_unsupported_contract(parsed, context),
    "workspace exec": lambda parsed, context: run_unsupported_contract(parsed, context),
    "devices list": lambda parsed, context: run_unsupported_contract(parsed, context),
    "devices open": lambda parsed, context: run_unsupported_contract(parsed, context),
    "devices screenshot": lambda parsed, context: run_unsupported_contract(parsed, context),
    "devices act": lambda parsed, context: run_unsupported_contract(parsed, context),
    "devices run": lambda parsed, context: run_unsupported_contract(parsed, context),
    "devices close": lambda parsed, context: run_unsupported_contract(parsed, context),
    "devices usage": lambda parsed, context: run_unsupported_contract(parsed, context),
    "devices free": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser open": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser signed-in": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser tabs": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser close": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser snapshot": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser screenshot": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser click": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser type": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser fill": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser press": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser select": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser scroll": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser navigate": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser wait": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser dialog": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser evaluate": lambda parsed, context: run_unsupported_contract(parsed, context),
    "browser upload": lambda parsed, context: run_unsupported_contract(parsed, context),
    "handoff": lambda parsed, context: run_unsupported_contract(parsed, context),
    "ask": lambda parsed, context: run_unsupported_contract(parsed, context),
    "models": lambda parsed, context: run_unsupported_contract(parsed, context),
    "panes create": lambda parsed, context: run_panes_create(parsed),
    "panes archive": lambda parsed, context: run_panes_archive(parsed),
    "panes pin": lambda parsed, context: run_panes_pin(parsed, True),
    "panes unpin": lambda parsed, context: run_panes_pin(parsed, False),
    "panes pause": lambda parsed, context: run_pause(parsed, "pane", "pause"),
    "panes resume": lambda parsed, context: run_pause(parsed, "pane", "resume"),
    "panes rename": lambda parsed, context: run_panes_rename(parsed),
    "panes focus": lambda parsed, context: run_panes_focus(parsed),
    "panels list": lambda parsed, context: run_panels_list(parsed),
    "panels create": lambda parsed, context: run_panels_create(parsed),
    "panels open": lambda parsed, context: run_panels_open(parsed),
    "panels close": lambda parsed, context: run_panels_close(parsed),
    "panels output": lambda parsed, context: run_panels_output(parsed),
    "panels input": lambda parsed, context: run_panels_input(parsed),
    "panels screen": lambda parsed, context: run_panels_screen(parsed),
    "panels submit": lambda parsed, context: run_panels_submit(parsed),
    "reply": lambda parsed, context: run_messages(parsed),
    "messages list": lambda parsed, context: run_messages(parsed),
    "messages show": lambda parsed, context: run_messages(parsed),
    "messages wait": lambda parsed, context: run_messages(parsed),
    "panels submit-composer": lambda parsed, context: run_panels_submit_composer(parsed),
    "panels wait": lambda parsed, context: run_panels_wait(parsed),
    "run": lambda parsed, context: run_command_in_tab(parsed),
    "panels resume": lambda parsed, context: run_panels_resume(parsed),
    "panels pause": lambda parsed, context: run_pause(parsed, "panel", "pause"),
    "panels last-message": lambda parsed, context: run_panels_last_message(parsed),
    "panels conversation": lambda parsed, context: run_panels_conversation(parsed),
    "report": lambda parsed, context: run_report(parsed),
    "notify": lambda parsed, context: run_notify(parsed),
    "inbox": lambda parsed, context: run_inbox(parsed),
    "inbox ack": lambda parsed, context: run_inbox_ack(parsed),
    "agents doctor": lambda parsed, context: run_agents_doctor(parsed),
    "panes adopt": lambda parsed, context: run_panes_adopt(parsed),
    "help": lambda parsed, context: print_help(parsed),
    "install": lambda parsed, context: install_or_update(parsed, context),
    "update": lambda parsed, context: run_update(parsed),
    "mcp": lambda parsed, context: run_unsupported_contract(parsed, context),
    "relay": lambda parsed, context: run_unsupported_contract(parsed, context),
    "link": lambda parsed, context: run_link(parsed),
    "panes git-status": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "panes commit": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "panes push": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "panes pull": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "panes rebase-main": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "panes restore": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "panes squash-rebase": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "panes stash": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "panes stash-pop": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "panes soft-reset": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "panes fetch": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "panes run-script": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "panes stop-script": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "panes move": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "folders list": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "folders create": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "links open": lambda parsed, context: run_daemon_action(parsed, contract_command(parsed.command)["daemonAction"]),
    "docs search": lambda parsed, context: run_unsupported_contract(parsed, context),
    "docs read": lambda parsed, context: run_unsupported_contract(parsed, context),
    "agents start": lambda parsed, context: run_unsupported_contract(parsed, context),
    "agents status": lambda parsed, context: run_agents_status(parsed),
    "agents send": lambda parsed, context: run_unsupported_contract(parsed, context),
}
_contract_commands = {command["name"] for command in RUNPANE_CONTRACT["commands"]}
_missing_handlers = _contract_commands - COMMAND_HANDLERS.keys()
_unexpected_handlers = COMMAND_HANDLERS.keys() - _contract_commands
if _missing_handlers:
    raise RuntimeError(f"Missing command handlers: {', '.join(sorted(_missing_handlers))}")
if _unexpected_handlers:
    raise RuntimeError(f"Unexpected command handlers: {', '.join(sorted(_unexpected_handlers))}")
