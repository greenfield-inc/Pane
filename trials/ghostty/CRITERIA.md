# Pass criteria, written before any measurement (2026-12-10)

The question: should Terminal settings offer Ghostty's engine as an option while xterm.js stays the default?

Baseline: xterm.js 6.1.0-beta.302 with Pane's patches, addons and options, in Electron 43.8.3.

## Speed

Each number is the median of at least 5 runs, with engines taken in rotating order inside each run.
"No worse" means the candidate's median is inside the stated margin of the baseline's.

| # | Measure | No worse | A win a person could notice |
|---|---|---|---|
| S1 | Key to screen, idle | median within 2 ms, p95 within 8 ms | p95 at least 8 ms lower |
| S2 | Key to screen during heavy output | median within 4 ms, p95 within 16 ms | p95 at least 16 ms lower |
| S3 | Throughput: plain, colour, Unicode, full-screen redraw | at least 0.9x in every type | at least 2x through Pane's own output pipeline, not only with the pipeline removed |
| S4 | Recorded Claude Code and Codex sessions | main-thread time no higher than 1.1x | at least 30% less main-thread time |
| S5 | Resize with full scrollback | median within 5 ms | at least 50 ms faster per resize |
| S6 | Memory per terminal, full 2,500-line scrollback | within 10% + 2 MB | at least 10 MB less per terminal |
| S7 | 10 terminals writing at once | frames drawn within 5%, longest gap within 16 ms | 20% more frames drawn |
| S8 | CPU, 10 terminals idle, then hidden | within 1% of one core | at least 5% of one core less |

## Correctness

Pass or fail, each case compared with the baseline on the same machine.

- Blocking: anything a person hits in normal agent work. Claude Code or Codex draws wrongly, typing (including Korean, Japanese, Chinese, dead keys, Alt keys) is lost or changed, copy, paste or Ctrl+C with a selection does the wrong thing, text widths disagree with the program, crash, memory corruption.
- Minor: everything else.
- A case the baseline also fails is not held against a candidate.

## Decision

- **Offer it as an option**: every "no worse" passes on Windows and macOS, at least one noticeable win, no blocking correctness failure, and the cost is an adapter rather than a second terminal front end.
- **Wait**: there is a noticeable win, but a blocking failure or the cost stands in the way and could plausibly go away upstream.
- **Drop it**: no noticeable win in Pane's own pipeline, or blocking failures with no likely fix.

Linux numbers come from WSLg, which is not a normal Linux desktop. They can support a decision but not make one.
