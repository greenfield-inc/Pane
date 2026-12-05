# Program status (OSC 7501)

Any program running in a Pane terminal tab can tell Pane what it is doing by
printing one escape sequence. Pane shows that state as the tab's status cue
(the dot on the tab and in the sidebar), the same cue it reads from an agent's
screen. A build, a deploy script or an
agent that prints the sequence shows working, blocked or done in Pane with no
Pane-specific rules.

A program can also tell Pane how to bring it back after a restart:
[Program resume (OSC 7577)](PROGRAM_RESUME.md).

The sequence is the Program Status Protocol, revision 0.4, published by
Superlogical, which makes the Rex terminal:
<https://www.superlogical.com/rex/docs/build/program-status>. The example below
is the spec's own and needs bash or zsh (`\e` is not POSIX `printf`).

```sh
status() {
  printf '\e]7501;state=%s:msg=%s\e\\' "$1" "$(printf '%s' "$2" | base64 | tr -d '\n')"
}
status working "Syncing photos"
rsync -a ~/Photos backup:/photos && status done "Photos synced" || status error "rsync failed"
```

## What Pane shows

| `state` | Tab status cue |
| --- | --- |
| `working` | Working. |
| `blocked` | Blocked: a red dot. When the tab becomes blocked, a desktop alert while Pane is in the background and a phone alert (at most one a minute per tab). In an agent tab, also `agent.blocked` in the Session journal. `msg` is the prompt line; when a report has none (Codex sends none), Pane reads the prompt off the agent's screen. `kind` (`permission`, `question`, `auth`) is in the status reason. |
| `done`, `error` | Finished. While you're looking at another Pane, it shows the done cue until you open it. The record itself ends when you type in the tab. |
| `idle` | Idle. |
| `clear` | Removes the record, and the tab goes back to reading its screen. |

The status reason is `program_status:<state>`, with `:<kind>` for blocked
(for example `program_status:blocked:auth`).

A program can report several records with `id` (`build`, `build/test`). The tab
shows the most urgent: blocked, then working, then error, done and idle; the
latest one wins within a state. `app` is inherited from the nearest parent
record.

## Precedence and lifetime

A report outranks Pane's screen parsing and its output heuristics while the
record lasts, with one exception: when the screen shows an agent waiting on
you (a permission or trust prompt) and the report isn't `blocked`, the tab
shows blocked. Blocked is the most urgent state from either source. When no
record is left, the tab reads its screen again.

- `working`, `blocked` and `idle` end when the program exits (Pane's own shell
  is back in the foreground) or when an agent Pane recognizes takes the
  foreground after the report, as when a wrapper reports and then starts
  Claude. A full reset (`ESC c`) or a new shell prompt (OSC 133 `A`) ends them
  too.
- `done` and `error` stay after the program exits and end when you type in the
  tab.
- On Windows, Pane cannot name a terminal's foreground process. There the
  program has exited when the tab's shell is running nothing (Git Bash's own
  second `bash.exe` counts as the shell). Pane looks five seconds after the
  tab goes quiet, then less and less often, up to once a minute; in testing
  the record ended 6 to 17 seconds after the program did.
- In WSL, Pane's bash startup file marks each prompt with OSC 133 `A`, which
  is how the records end there.
- With the separate PTY host setting on (macOS and Linux), Pane cannot see
  the foreground process, so `working`, `blocked` and `idle` end only at a
  shell prompt mark, a full reset, or when the program replaces or clears
  them.

## Rules Pane follows

- Pane reads reports in a terminal's own output only, so a program can change
  only the tab it prints in.
- A malformed pair is skipped. A report without a known `state`, with a bad
  `id`, with base64 that does not decode, with control characters in `msg` or
  `title`, or over the spec's size limits changes nothing.
- Pane removes format characters (direction overrides, zero-width and tag
  characters) and line separators from `msg` and `title` before showing them.
- A sequence may end with `ESC \` or BEL. Claude Code ends its reports with
  BEL, Codex with `ESC \`.
- Pane answers the feature-detection query `ESC ] 7501 ; ? ESC \` with
  `ESC ] 7501 ; ? ESC \`. The reply repeats the query, as the spec defines;
  Pane does not add the optional `states` and `kinds` lists, because it
  supports exactly the spec's own.
- On Windows the reply goes to the program as key presses
  (win32-input-mode), because the Windows console layer drops an escape
  sequence it does not know when a terminal writes one. See
  [Windows](#windows) for what still cannot work there.
- `progress` is accepted and not shown.
- Once a program has reported, Pane stops reading its OSC 9;4 progress for
  the tab's status until a full reset.

## Which agents report

Captured from each program's raw output on 4 December 2026:

| Agent | Asks first | Reports |
| --- | --- | --- |
| Claude Code 2.1.335 | Yes | `idle`, `working` (with `msg`), `blocked` with `kind=permission` and the prompt as `msg`, `done`, and `clear` on exit. `app=claude-code`. |
| Codex 0.172.0 | No | `idle`, `working`, `blocked` with `kind=permission` and no `msg`, `done`. `app=codex`. |
| Antigravity 1.5.13 | Yes | `blocked` with `kind=auth` and `kind=permission`, and `msg`. `app=antigravity`. |
| Pi 1.8.0 | Yes | `working`, `blocked`, `done`, `error`, `idle`, with `msg`. |
| OpenCode 1.18.14 and 1.19.6, Cursor agent 2026.11.11 | | Nothing. Pane reads their screens. |

## Windows

A program that asks first sends the query and then a device-attributes
request (`CSI c`), and takes the protocol as unsupported when that second
answer arrives first, as the spec suggests. On Windows the console layer
(ConPTY) answers `CSI c` itself, at once, before any terminal's reply can
arrive. So Claude Code, Antigravity and Pi never report in a Windows terminal,
in Pane or any other, and that includes WSL tabs on Windows. Pane reads their
screens there, as it did before the protocol existed. Pi can be told to
report anyway with `PI_PROGRAM_STATUS=1`. Programs that report without asking
(Codex, a script) work on Windows.

The parser is `main/src/services/agentStatus/programStatus.ts`.
