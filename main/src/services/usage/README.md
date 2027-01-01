# Transcript usage indexing

UsageManager scans all JSONL files recursively beneath `~/.claude/projects`
and `~/.codex/sessions`, and beneath `<pane-dir>/agent-logs/claude` and
`<pane-dir>/agent-logs/codex`, where Pane moves agent logs out of folders it
deletes (`archiveRetention.ts`). They are moved, never copied, so no event
counts twice. This includes Claude subagent transcripts and Codex
`year/month/day` directories. Roots are rediscovered on every pass, including
when their parent directories did not exist at startup.

Indexing runs at startup, every four hours, and on manual Refresh from the usage dashboard or Settings → Usage. There are
no native usage watchers or per-transcript watch handles. Unchanged files are
checked by metadata and skipped; changed files resume from their stored cursor.
The four-hour interval is a scheduling cadence, not a maximum freshness
bound: large scans can take longer. The usage page shows the last successful
scan and keeps errors visible until a subsequent successful pass.

Claude writes a streamed message as several lines under one id; the largest
reading is kept. Codex writes a `token_count` event again when only its quota
changed; a repeat, recognised by its unchanged running total, is not counted.
`cacheCreationTokens` is every cache write, and `cacheCreation1hTokens` the part
of it with Anthropic's 1-hour lifetime, which costs more.

All indexing uses a single queue. Requests made while a scan is running coalesce
into one follow-up discovery pass. A manual refresh waits for its requested pass,
including when an earlier pass is still running. Stop clears the polling timer
and invalidates queued and in-flight work. A lifecycle generation check after
asynchronous operations prevents stopped work from updating events, cursors,
quota samples or status. Restart queues fresh discovery after old reads drain.

Tests use generated transcripts in temporary directories and in-memory SQLite.
Run them with Node 22:

```sh
pnpm --filter main exec vitest run src/services/usage
```

Do not reproduce descriptor exhaustion against a user's real transcript trees.
For resource measurements, generate a disposable tree, constrain only child
processes, and delete only fixtures created by that run.

## Report queries

Reports read whole hours from `usage_hourly`, a per hour, provider, model and
cwd rollup of `usage_events` that triggers keep in step with every insert and
delete. Only the partial hours at each end of a range, and hours a custom-date
boundary falls inside, are read from raw events, so results match a scan of
every event. Pane attribution resolves each rollup row once; a row whose
events straddle a pane's creation or archive time rereads those events.
`usageAggregator.rollup.test.ts` holds every report to the per-event queries.

## Accounts and All machines

Each report names the Claude Code and Codex accounts the machine is signed in
to (`usageAccounts.ts`): an id, an email and a plan read from `~/.claude.json`
and `~/.codex/auth.json`, never a token. Usage & Limits reads every linked
machine's report through `machines:read` and opens on All machines: usage
adds up across machines, and each account shows once with the machines that
use it and the newest reading of each limit. A machine that is offline or does
not answer keeps the last report read while Pane is open, marked with its time.

## Dashboard ranges and per-pane summaries

Usage & limits supports rolling 24h/7d/30d/90d presets and custom inclusive
calendar dates in the viewer's local time zone. Applying dates uses the existing
report query; it does not rescan transcripts. Historical reports contain only
indexed data, subject to the 180-day event retention window. Provider limits
continue to show current provider readings, regardless of the report range.

Per-pane usage defaults to an ordinary average across panes with recorded
usage in the selected period and provider filter, including archived panes.
Empty panes and unattributed events are excluded. Tokens per pane counts input,
output and cache-creation tokens, excluding cache reads. Cost includes all token
categories at estimated API rates, not subscription charges; any missing price
in the eligible sample makes the cost summary unavailable. Messages counts
recorded usage events, not human prompts.

The optional Trim 10% mode independently sorts each metric and removes
`floor(paneCount * 0.1)` values from each end before averaging. Fewer than ten
panes means no trimming. The UI shows the original and retained sample counts.
These summaries describe consumption during the selected period, not lifetime
task costs or completed work. They are derived from the existing report without
additional database queries. Leaderboard calculations are unchanged.

Custom-date charts use viewer-local midnight boundaries in a single indexed
range-join query, so day labels and totals remain aligned across daylight-saving
changes and fractional-hour time zones, including remote-daemon use. Calendar
defaults contain exactly the preset's number of inclusive dates.

## Leaderboard snapshot

`usageManager.getLeaderboardSnapshot()` returns this machine's last 30 UTC days, today
included, by day and model, with the machine id and leaderboard secret from
`usageMachineId.ts`. Every Pane install that reads the same home folder gets the
same id and secret. Without an operating-system id, the hostname names the
machine and the secret is a random one saved in Pane's data directory on that
computer. A version change re-reads a file and replaces its events in one
transaction, and only a scan without errors triggers a submission. Its
totals cover exactly those days, unlike a 30d report, which starts at the current
time of day. `LeaderboardService` submits it after each scan,
whatever host the window shows.
