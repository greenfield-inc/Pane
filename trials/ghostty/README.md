# Ghostty trial

Measures Ghostty's terminal engine against Pane's current terminal (xterm.js with Pane's patches and
options) in the Electron version Pane ships. Throwaway: Pane itself uses none of it. The criteria were
written first, in [CRITERIA.md](CRITERIA.md).

## Run it

From a checkout with `pnpm install` done:

```
node trials/ghostty/run.mjs
```

It builds on the first run, opens small windows that never take focus, and writes
`results/<system>.json` (windows, macos, linux or linux-wslg). Then:

```
node trials/ghostty/report.mjs        # medians, spreads, load, sample counts, criteria
```

| To | Run |
|---|---|
| Measure typing delay on today's terminal only | `node trials/ghostty/run.mjs --engines xterm --only keys --fresh` |
| Run the pass or fail checks | `node trials/ghostty/run.mjs --correctness` |
| Check that everything works, in a few minutes | `node trials/ghostty/run.mjs --quick --runs 1 --wait 0 --system smoke` |
| Drive a real program (Linux) | `electron live.cjs --engine ghostty-webgl --script scripts/vim.json --out results/live` |
| Short live agent session (uses your own login and a little of its limit) | `electron live.cjs --engine ghostty-webgl-2027 --script scripts/live-claude.json --out results/live` |
| Build the report page from the results | `node report.mjs && node page.mjs` |

The measurements and checks never start a real agent: they replay the Claude Code and Codex sessions in
`recordings/`. Only `live.cjs` starts one, and its agent scripts turn off automatic updates
(`DISABLE_AUTOUPDATER=1` for Claude Code, `check_for_update_on_startup=false` for Codex). Keep both in any new script.

New runs are added to the results already there; `--fresh` starts over. The top of `run.mjs` lists every option.

On a machine without the repository, build here, copy `dist`, `recordings`, `scripts` and the `.mjs` and
`.cjs` files into an empty folder, and run `npm i electron@43.8.3 @lydell/node-pty@1.2.0-beta.18` there.

## Engines

| Name | What it is |
|---|---|
| `xterm` | Pane's terminal today |
| `ghostty-webgl` | libghostty-vt (pinned in `vendor/`) behind xterm.js's own WebGL renderer and input code |
| `ghostty-webgl-2027` | The same with grapheme widths on, so flags and joined emoji take two columns |
| `ghostty-web` | ghostty-web 0.4.0, the last stable release |
| `ghostty-web-next` | ghostty-web 0.4.0-next.25 |
| `t3` | T3 Code's Ghostty terminal, for the pass or fail checks |

## What each number is

- **Key to screen**: from the browser's timestamp on the key press, through an echo from the main process,
  to the time Chromium reports the frame was shown. 60 keys a run.
- **Through Pane's output path**: the same batching, flow control and messages between processes as Pane.
- **A real shell**: `cat` (`type` on Windows) of a 5 MB file in a real PTY, until the last byte is drawn.
- **Memory**: growth of the page's and GPU's private memory for 10 terminals with full scrollback, divided by 10.
  macOS gives no private figure, so its number is memory resident in RAM.
- **Load**: how busy all processors were during the run, from every program on the machine.
