# Program resume (OSC 7577)

A program running in a Pane terminal tab can tell Pane which command brings it
back. When the tab's shell starts again (Pane restarted, the computer
restarted, or Pane's terminal host was restarted), Pane runs that command in
the tab at the shell's first prompt, so an agent or an editor reopens where it
was.

The sequence is the Program Resume Protocol, revision 0.6, published by
Superlogical, which makes the Rex terminal:
<https://www.superlogical.com/rex/docs/build/program-resume>.

A shell script can report with standard tools. This wrapper reports for the
program it then becomes (`sha256sum` is `shasum -a 256` on macOS):

```sh
#!/bin/sh
# resume-wrap: report `nvim -S Session.vim`, then run it.
[ -n "$OSC7577_TOKEN" ] || exec nvim -S Session.vim
b64() { printf %s "$1" | base64 | tr -d '\n'; }
body="pid=$$:time=$(date +%s):argv=$(b64 nvim),$(b64 -S),$(b64 Session.vim):cwd=$(b64 "$PWD")"
mac=$(printf %s "$body:$OSC7577_TOKEN" | sha256sum | cut -c1-64)
printf '\033]7577;%s:mac=%s\033\\' "$body" "$mac" > /dev/tty
exec nvim -S Session.vim
```

## How it fits with Pane's own restore

Pane already restarts the agents it launched itself: an agent tab reopens with
that agent's own resume flag (`claude --resume <id>`, `codex resume <id>` and
so on) and Pane's settings for the tab. That is unchanged, and it wins: a tab
Pane started with a command restarts with Pane's command, and a resume record
its program left is discarded.

OSC 7577 covers what Pane could not restart before: a program you started by
hand in a plain terminal tab.

| The tab | After a restart |
| --- | --- |
| An agent tab Pane launched (Claude, Codex, Cursor, OpenCode, Pi, Antigravity) | Pane's own resume command, as before. |
| A plain terminal whose program reported, and the program is an agent Pane knows (`claude`, `codex`, `cursor-agent`, `opencode`, `pi`, `agy`) | Pane runs the reported command at the first prompt, and says so in the tab. |
| A plain terminal whose program reported, any other program (`nvim`, `lazygit`, a script) | Pane starts nothing. The tab prints the command and the one line that runs it, and leaves the choice to you. |
| A plain terminal with no report | A shell, as before. |

A record is tried once. Pane removes it from the tab before running it, so a
command that fails, or a crash while it starts, is never retried. A resumed
program reports again when it starts, which makes a new record.

## What Pane accepts

- Each terminal gets its own token in `OSC7577_TOKEN`, 32 random characters,
  new every time the terminal starts. Pane never passes on a token from its
  own environment. Finding `OSC7577_TOKEN` set is how a program knows the
  terminal supports the protocol; there is no query.
- A report changes something only when its `mac` (SHA-256 of the body, a
  colon and the token) matches. Text that only passes through the terminal
  (`cat`, a log, output from `ssh`) cannot make a record.
- Then `time` must be within 60 seconds of this computer's clock and not
  older than the last report from the same `pid`. A report that fails the
  `mac` or `time` check is ignored and changes nothing.
- A signed report that breaks any other rule is rejected, and its owner's
  record is removed: a malformed or repeated pair, a missing `pid` or `time`,
  both or neither of `argv` and `clear`, base64 that does not decode, text
  that is not UTF-8 or holds a control character, a program that is neither a
  command name nor an absolute path, a `cwd` that is not absolute, or a key
  named in `need` that Pane does not implement.
- Paths are read by the system the program runs on: Windows paths (a drive
  letter or a UNC share) in a Windows shell, POSIX paths in WSL and elsewhere.
- Pane reads reports up to 16 KB and 256 arguments (the spec asks for at
  least 2048 bytes and 64). `clear=1` removes the sender's record. Unknown
  keys are ignored. The body `?` is ignored.
- Pane keeps one record per `pid` and resumes the latest one reported.

## When a record ends

- The program sends `clear=1`, or sends a report Pane rejects.
- Its owner exits while the tab's shell runs on. Pane checks every five
  seconds and ends the record when the owner is gone on two checks in a row.
  In WSL, and for a `pid` from an MSYS shell, Pane cannot see the process, so
  the record lasts until the program clears or replaces it.
- You close the tab.
- Pane has tried it once.

Quitting Pane, a crash, losing the terminal host, a full reset (`ESC c`),
clearing the screen and shell prompt marks (OSC 133) leave records alone.
When Pane quits, the shell and its programs end together; that is not the
owner exiting, and the record is what the next start resumes. A record is
saved with the tab the moment it changes, in Pane's database in your data
folder, which only your account can read. Only the code that reads reports
writes it: a tab state saved from an older copy cannot bring back a record
the program cleared or Pane already used.

## How Pane runs the command

No word of a reported command ever becomes shell text. Pane writes the
arguments to a file only your account can read, one per line (a report cannot
hold a line break), and types one line made only of its own paths, under
`shell/resume/` in your Pane data folder:

- bash, zsh, fish, sh, WSL and Git Bash: `sh <helper> <file> <note>`. The
  helper reads the arguments and runs `exec "$@"`.
- PowerShell and cmd: `pane-node <helper> <file> <note>`. The helper finds
  the program on `PATH` (never in the current folder) and starts it without a
  shell. A `.cmd` or `.bat` program is read by cmd, so it runs only when no
  argument holds a character cmd would rewrite (`& | < > ^ % ! " ( )`).

`<note>` is a second file with what Pane has to say: that it is resuming and
what, or why it is not. The helper prints it first, so the message comes from
inside the shell. (A line Pane only draws in its own terminal is lost on
Windows, where the console layer repaints the screen when a tab is resized.)
When Pane starts nothing, the typed line is `<helper> - <note>`: it prints the
note and exits, and the arguments file stays for the line the note names.

The program starts in your shell after its startup files have run, as its
foreground job, with that shell's `PATH`. It starts in the folder the report
named with `cwd`; without one, in the folder the shell starts in. Pane does
not resume when:

| Logged reason | Why |
| --- | --- |
| `pane_launch_command` | The tab restarts with Pane's own command. |
| `not_trusted` | The program is not an agent Pane knows. The tab prints the command and the line that runs it. |
| `dir_gone` | The folder named by `cwd` no longer exists. The tab says so. |
| `other_user` | Another account accepted the report. |
| `shell_unsupported` | This shell cannot be given Pane's two paths unchanged. |
| `program_resume_off` | Pane runs as root or SYSTEM, where it offers no token and resumes nothing. |
| `invalid` | The saved command no longer fits the rules above. |

Each appears in Pane's log as `program_resume_skipped panelId=<id>
reason=<reason>`. The log never holds the command.

## Which programs report

Checked on 4 December 2026:

| Program | Reports OSC 7577 |
| --- | --- |
| Pi 1.8.0 | Yes, on its own, when `OSC7577_TOKEN` is set. |
| Claude Code 2.1.337, Codex 0.172.0, OpenCode 1.19.6, Cursor agent 2026.11.11, Antigravity 1.5.13 | No. In an agent tab Pane restarts them itself. |

The code is `main/src/services/programResume/`.
