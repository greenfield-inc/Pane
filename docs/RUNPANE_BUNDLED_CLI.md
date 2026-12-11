# Bundled runpane on terminal PATH

Every terminal Pane launches (Session orchestrators, agent panels, plain
terminals, and run scripts) can call `runpane` without a global install. The
command always matches the running Pane build. The installed app also adds the
same command to the end of your own `PATH`, so it works in any terminal.

## How it works

- `pnpm build:main` bundles `packages/runpane/src/cli.ts` into
  `main/dist/runpane/runpane.cjs` (`main/build-runpane-cli.js`). It ships
  inside the app with the rest of `main/dist`, and `pnpm dev` builds it
  through `pnpm build:main`. The bundle embeds its version and docs search
  index, so both still work after the single file is copied out of the app.
- At startup (`createPaneDaemonHost`, which both the desktop app and the
  headless daemon use), Pane copies that file to `<PANE_DIR>/bin/runpane.cjs`
  and writes a `<PANE_DIR>/bin/runpane` shim (plus `runpane.cmd` on Windows).
  The shim runs the CLI with Pane's own Electron binary as Node
  (`ELECTRON_RUN_AS_NODE=1`) and defaults `PANE_DIR` to that Pane data
  directory. Files are rewritten only when their content changes. Pane never
  follows a symbolic link there or overwrites a file it did not write.
- On macOS and Linux, Pane registers its MCP server with Claude Code, Codex
  and Cursor as `<PANE_DIR>/bin/runpane mcp`, so the server runs through this
  shim ([Pane MCP Server](PANE_MCP.md#automatic-registration)).
- If that Electron binary is gone (a failed update, or the app was moved), the
  shim runs the CLI with `node` from `PATH` instead. Without `node`, it prints
  one line: reinstall Pane from https://runpane.com, or install Node.js and
  run `npx --yes runpane@latest update`. It exits 127 (`runpane.cmd`: 1). When Pane is not running,
  `runpane update` installs the latest release instead of updating in place,
  so it works in this state.
- Beside it, `<PANE_DIR>/bin/pane-node` (plus `pane-node.cmd` on Windows)
  runs any script with the same binary as Node, or `node` from `PATH` when the
  binary is gone, so bundled skill scripts such as the Session status page
  renderer work on a machine without Node. In WSL it starts the Windows binary
  through interop and converts path arguments to Windows paths. On Linux, both
  shims use `$APPIMAGE` when Pane runs as an AppImage, since its `execPath` is
  a per-launch mount.
- While Settings › Advanced › *Profiles* is on, `<PANE_DIR>/bin/agent-farm`
  (plus `agent-farm.cmd` on Windows) runs the Agent Farm bundled with this build through its launcher `agent-farm.cjs`, with
  the same binary as Node and `--config-root <PANE_DIR>/agent-farm` added before
  any `--`; see [CHAT_TABS.md](CHAT_TABS.md#agent-farm-profiles). The launcher
  gives Agent Farm the shim as its CLI, so the child launches it prints into a
  profile's Launch links read `<PANE_DIR>/bin/agent-farm run …` (on Windows
  `<PANE_DIR>\bin\agent-farm-launch\agent-farm`, a folder whose only command
  is `agent-farm.cmd`) and run in any terminal. It has no `node`
  fallback, since that copy sits inside `app.asar`, and it uses Pane's own
  binary even after a CLI-only update. In WSL it starts the Windows binary
  through interop, as `pane-node` does. Pane leaves an `agent-farm` file it did
  not write in place. Turning Profiles off removes Pane's copy at once, so
  `agent-farm` in Pane's terminals is the one on your `PATH` again, even in
  an open terminal: zsh looks again by itself, and Pane's bash startup files
  turn on `checkhash` so bash does too.
- The shim checks only that the binary exists and is executable. If the
  binary exists but crashes on launch, `runpane` fails with it; run
  `npx --yes runpane@latest update` to reinstall Pane.
- Terminal launches put `<PANE_DIR>/bin` first on `PATH` and export
  `PANE_RUNPANE_BIN` with the shim's absolute path. User startup files can
  rebuild `PATH`, so supported shells re-apply it afterwards:
  - **zsh:** `ZDOTDIR` points at `<PANE_DIR>/shell/zsh`. Each wrapper file
    sources the user's matching file from their own `ZDOTDIR` (or `$HOME`),
    then the last one moves `<PANE_DIR>/bin` to the front and restores the
    user's `ZDOTDIR`. A `precmd` hook keeps it first when tools such as direnv
    or nvm edit `PATH` before a prompt. History stays in the user's
    `.zsh_history`.
  - **bash:** `--rcfile <PANE_DIR>/shell/bash/rcfile` sources
    `/etc/bash.bashrc` and `~/.bashrc` (what an interactive non-login bash
    normally reads), then moves the directory to the front and adds a
    `PROMPT_COMMAND` hook.
  - **fish:** `--init-command` runs after the user's config and adds a
    `fish_prompt` handler.
  - **Other shells, Windows, run scripts, and `runpane workspace <machine> exec`:**
    `PATH` is prepended only. For exec this matters most: the command runs
    with Pane's own environment, which can predate the user `PATH` entry Pane
    adds at startup, and remote daemon hosts never get that entry (see
    [Every other terminal](#every-other-terminal)).
  - **WSL terminals:** see below.

## WSL terminals

On Windows, WSL shells use the same `<PANE_DIR>/bin/runpane` shim, read
from the distro as `/mnt/c/...`. Nothing is installed in the distro. Pane's
WSL terminals put it first on `PATH`; in other WSL shells it comes from the
Windows `PATH` (see [Every other terminal](#every-other-terminal)).

- The daemon listens on a Windows named pipe, which Linux processes cannot
  open (a distro `node` gets `ENOENT`). So inside WSL (`WSL_DISTRO_NAME` is
  set) the shim runs Pane's Windows Electron binary through WSL interop, with
  `ELECTRON_RUN_AS_NODE` and `PANE_DIR` added to `WSLENV`. The CLI is then a
  Windows process on the same pipe as Windows terminals. A call takes about
  0.4 s.
- Pane already lists the terminal's `PANE_*` variables in `WSLENV`, so they
  reach the CLI. Its working directory is the Windows form of the shell's
  (`\\wsl.localhost\<distro>\...`, or `C:\...` under `/mnt/c`).
- The shim converts Linux paths to Windows paths with `wslpath -w`: an
  absolute `PANE_DIR`, the values of path flags such as `--file`,
  `--prompt-file` and `--pane-dir` (also in `--flag=value` form), and a
  path-like `--repo` value. Arguments after `--` pass through unchanged. The
  flag list is shared with the WSL Session bridge (`RUNPANE_PATH_FLAGS` in
  `main/src/utils/wslUtils.ts`).
- WSL terminals start bash with `--rcfile <PANE_DIR>/shell/bash/wsl-rcfile`
  instead of `--login`. The rcfile reads the files a login bash reads
  (`/etc/profile`, then the first of `~/.bash_profile`, `~/.bash_login`,
  `~/.profile`), then puts the bin directory (via `/bin/wslpath -u`) first on
  `PATH`, exports `PANE_RUNPANE_BIN`, and adds a `PROMPT_COMMAND` hook. The
  shell is interactive but not a login shell, so use `exit`, not `logout`. If
  the distro cannot read the rcfile, the terminal starts `bash --login` as
  before.
- With interop off, `runpane` prints how to turn it back on (`[interop]
  enabled=true` in `/etc/wsl.conf`) and exits 126.
- If Pane's Electron binary is gone, `runpane` prints one line asking you to
  reinstall Pane and exits 127. There is no `node` fallback in WSL, because a
  distro `node` cannot open the named pipe.
- A Windows command line is limited to 32,767 characters. Pass long text with
  a file flag such as `--prompt-file` instead of inline.
- WSL Sessions keep their own `.pane-runtime/runpane` bridge, which runs the
  CLI through PowerShell and pins it to the Session
  ([SESSIONS.md](SESSIONS.md)).

## Every other terminal

At startup, the installed Pane appends `<PANE_DIR>/bin` (normally
`~/.pane/bin`) to the end of your own `PATH`. It appends rather than prepends,
so a `runpane` you installed with npm comes first outside Pane; when it is the
older one, it runs Pane's CLI instead (see
[Existing global installs](#existing-global-installs)).

- **macOS and Linux:** Pane appends a block marked `pane-runpane-path v1` to
  the startup files of your login shell. The block adds the directory only if
  `PATH` does not already contain it.
  - zsh: `.zshenv`, which zsh reads in every shell, in your `ZDOTDIR` (as
    zsh reports it after `/etc/zshenv`) or else `~` (created if missing)
  - bash: `~/.bashrc`, plus on macOS the login file bash reads: the first of
    `~/.bash_profile`, `~/.bash_login` and `~/.profile` that exists. Pane
    creates `~/.bash_profile` only when none exists, because a new
    `~/.bash_profile` would stop bash reading the others.
  - fish: `$XDG_CONFIG_HOME/fish/conf.d/pane.fish` (default `~/.config`)
  - On macOS, that existing bash login file also gets the block when your
    login shell is not bash.

  Pane skips a file that is a symbolic link or already has the block, and
  keeps a file's permissions. If a file cannot be written, Pane logs it, tries
  the others, and retries it at the next start. New terminals pick it up; run
  `exec $SHELL -l` in an open one.
- **Windows:** Pane appends the directory to your user `PATH`
  (`HKCU\Environment\Path`, no administrator rights), keeping the value's
  type (`REG_EXPAND_SZ` or `REG_SZ`), and broadcasts `WM_SETTINGCHANGE`.
  Terminals opened afterwards find `runpane`; already open ones keep their
  old `PATH`.
- **WSL:** Pane writes nothing into the distro. WSL appends the Windows
  `PATH` by default, so every WSL shell finds Pane's shim at
  `/mnt/c/Users/<you>/.pane/bin/runpane`, and it reaches Windows Pane as
  described in [WSL terminals](#wsl-terminals). A `runpane` installed in the
  distro comes first on `PATH` there. When it is older than Windows Pane's
  CLI, it runs that shim; otherwise it runs itself and cannot reach Windows
  Pane.
- **Remote daemon hosts** (`runpane install daemon`): unchanged. Only the
  desktop app edits `PATH`; on a server, install `runpane` with npm.

Pane changes each file, and the Windows `PATH`, at most once, and records
what it changed in `<PANE_DIR>/bin/user-path.json`. Pane skips all of this when
`PANE_DISABLE_OS_INTEGRATION=1` is set, when it runs with a non-default data
directory (`--pane-dir`, `PANE_DIR` or `FOOZOL_DIR`), and in development
builds.

To remove it, delete the lines from `# pane-runpane-path v1` through
`# end pane-runpane-path v1` (or delete `pane.fish`). On Windows, remove the
`.pane\bin` entry under Settings > System > About > Advanced system settings >
Environment Variables > User variables > Path. Pane does not add it again.

## Existing global installs

A globally installed `runpane` (`npm i -g runpane`) comes first in other
terminals, because Pane appends its directory after it. Inside Pane terminals, Pane's shim resolves first because it
matches the running build's local-control contract. Use `$PANE_RUNPANE_BIN`
to call it by absolute path.

An npm `runpane` older than Pane's CLI hands each invocation to Pane's CLI,
with the same arguments, stdin, stdout, stderr and exit code
(`packages/runpane/src/managedCli.ts`):

- Pane's CLI is the one in `<dir>/bin`, where `<dir>` is the invocation's
  `--pane-dir` (before any `--`), else `PANE_DIR`: the version pinned by
  `runpane update` in `runpane-override.json`, else the version line
  (`// runpane-version <version>`) that `main/build-runpane-cli.js` writes at
  the top of `runpane.cjs`. A pin whose runtime or entry point is gone does
  not count (Windows paths seen from WSL are left to the shim). Without `--pane-dir` or `PANE_DIR`, the npm CLI also
  looks for a Pane-managed shim on `PATH`, which is how a distro `runpane`
  finds Windows Pane's under WSL.
- On macOS, Linux and WSL it runs the `runpane` shim with `/bin/sh`. On
  Windows it runs the pinned runtime and entry point directly, or
  `runpane.cjs` with its own Node, so no argument passes through `cmd.exe`.
- The npm CLI runs itself when there is no Pane install, when it is the same
  version or newer, or when the hand-off cannot start.
- The hand-off sets `RUNPANE_NO_HANDOFF=1` for the CLI it runs, so it happens
  at most once. Set it yourself to run a specific npm version. `runpane
  update` sets it for the version checks of the CLI it stages and installs.
- Signals sent to the npm CLI's pid reach Pane's CLI once. From a terminal,
  Ctrl-C and Ctrl-\ reach both through their shared process group; without a
  terminal on stdin, Pane's CLI runs in its own process group and the npm CLI
  forwards every signal.

`runpane doctor` lists every `runpane` on `PATH` in resolution order, with its
version and origin (Pane-managed, npm global with its prefix, or other), under
`cliInstalls` in `--json`. It warns, with the command that fixes it in `fix`:

- `RUNPANE_STALE_INSTALL`: an npm install is older than Pane's CLI. Fix:
  `npm i -g --prefix <prefix> runpane@<version>`.
- `RUNPANE_STALE_UNMANAGED`: a `runpane` that neither npm nor Pane installed
  comes before Pane's CLI and is older or of unknown version. Fix: remove it.
- `RUNPANE_STALE_MANAGED`: another Pane-managed `runpane` on `PATH` is older
  than Pane's CLI. Fix: `<its dir>/bin/runpane update --pane-dir <its dir>`.
- `RUNPANE_MANAGED_BEHIND`: an npm install or another Pane-managed `runpane`
  is newer than Pane's CLI. Fix: `<PANE_DIR>/bin/runpane update --pane-dir
  <PANE_DIR>`, which updates Pane's CLI (`runpane update` updates the CLI
  that runs it).

`runpane doctor --fix` runs the `RUNPANE_STALE_INSTALL` fixes, reports each
under `fixed`, then checks again. It never removes a file. The Python CLI
points `--fix` at the npm CLI.

Several Pane builds that share one `PANE_DIR` (for example a dev build and
the installed app, both on `~/.pane`) rewrite the same shim at startup; the
most recently started build wins. Use `PANE_DIR=~/.pane_test pnpm dev` to keep
them apart.
