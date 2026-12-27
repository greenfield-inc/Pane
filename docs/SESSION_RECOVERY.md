# Recover a Pane Session

After an interruption, check what actually ran before sending anything.
On the Session host, use the ID in the Session's instructions.

```sh
runpane sessions overview --session <id> --json
runpane inbox --session <id> --json
```

Match the Pane, tab and latest report to the work in question. Check for an
answer already delivered to the worker. Acknowledge handled reports with
`runpane inbox ack <item>`. For answers, include `--decision <D-n>` as in
the Session's approval instructions. For a remote worker, prefix commands
for its tabs with `runpane workspace <machine>` in place of `runpane`.

## An agent hit its usage limit

When the lead reaches a plan limit, check **Approvals**. Pane offers to
continue with another installed agent whose signed-in account it recognizes.
Switching gives that agent the transcript in a new chat. The Session keeps
its Panes and Approvals. The new agent may have different tools and skills.

**Wait for reset** keeps the conversation where it is. **Always switch
automatically** applies to future limits on this computer. In **Settings >
AI & Agents**, choose which agents can take over and whether to ask, switch
automatically or stay put. Switch-back has its own setting. Pane offers to
restore the original profile only when it knows the reset time.

Pane checks the account the Session uses for that agent. Choosing another
account for the limited agent in the Session's **Account** menu clears its limit.

Hover over **Limit** beside the Session name to see which agent is limited
and when it resets, if known. Worker limits also appear here. A worker
reaching a limit leaves the lead in place.

Handoffs require Chat tabs and Profiles on a native Session. WSL Sessions
are excluded. Ask also requires Approvals. Pane asks before acting on a
message it cannot confirm, even in Auto. For a terminal lead, Pane first
moves the identified conversation to chat. If it cannot identify the
conversation, check the terminal history before using **Switch to chat**
and **Switch profile** yourself.

## A launch or message looks stuck

- **Setup pending or queued** means the Pane may start later. Keep its ID.
  Find the tab with `runpane panels list --pane <id> --json` before considering
  another launch.
- **Taken or queued** in `initialInput.delivery.state` means Pane accepted the
  brief. Never resend it. For unknown delivery, inspect
  `runpane panels screen --panel <id> --json` once. If it shows a trust or
  permission prompt, get the person's decision. Pane can still deliver the
  held brief when the prompt clears.
- **In the composer** on a terminal tab, save any input you didn't write
  before clearing or replacing it. Verify the text belongs to this task
  before using `runpane panels submit-composer --panel <id> --strategy auto --yes --json`
  once. Chat tabs have no terminal composer. Use `panels submit` for a new
  message only after ruling out an outstanding delivery.

## A worker goes quiet

- **Ready** marks the end of a turn. A **missing report** can also mean
  the worker exited. Check the latest report,
  `lastOutput` or `runpane panels last-message --panel <id> --json` and the
  actual work. Ask the same worker for a missing `runpane report` if needed.
- **Stopped** after a restart can leave the conversation intact. For unfinished,
  authorized work, resume just that tab with
  `runpane panels resume --panel <id> --wait-ready --yes --json`. Check its
  state before continuing. A bulk resume can restart finished workers.
- **Paused** workers stay paused unless the person asks. An idle chat tab
  that sleeps without a pause event wakes on a message.
- **Exited or gone** warrants checking the branch and outstanding work before
  replacing anything. Report unresolved state instead of starting a second writer.

## Updates stop arriving

Silence alone is normal. After a reset, dropped events or a reconnect, refresh
the overview and inbox. Replayed events describe state, not new completions.
Follow the Session's delivery instructions. If Pane starts your turns, do not
add a watcher. If a manual watch was superseded, keep its replacement. For
other watch failures, retry once with the same named cursor after reconciling.
If it fails again, run `runpane doctor --json` and report the error.
