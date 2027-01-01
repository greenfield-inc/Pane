# Coordinate Pane workers across machines and shared resources

## Save a worker computer

On the desktop or headless Session host, run `runpane machines save build-box`
with the computer's short Tailscale name. Pane finds it on the current tailnet
and saves the route without asking for a password. Saving the same route again
keeps its credentials. Use `--json` to read the saved computer's `id` and `label`.

Expand the Session in the sidebar or All machines to see each remote Pane,
its computer and whether it is online, unreachable or needs a Pane update.
Overview shows the member cards below an open status page.

After 24 hours offline, the host marks a member stale. To change the timeout,
set `PANE_REMOTE_MEMBER_STALE_MS` to a positive number of milliseconds before
starting the host. Reconnecting clears the mark. In Overview, use **Detach**
on a stale card to remove just that Pane from the Session.

To retire the computer, run `runpane machines forget build-box` on the Session
host. Use the saved id if names overlap. Pane detaches its workers across
Sessions, closes their open approval cards and forgets the saved computer
and its journal position. The workers keep running on their computer.

## Locate the checkout

Use the Session host for `runpane sessions overview --session <id> --json`
and `runpane inbox --session <id> --json`. For work on another machine, use
its saved name and find the repository and feature branch there.

```sh
runpane workspace <machine> repos list --json
runpane workspace <machine> panes list --repo <repo> --json
```

Use the target machine's paths, agent installation and repository ID.
Select a WSL repository for work in WSL. A path on the orchestrator's machine
may be unreadable by a worker. Follow the Session's `runtime-context.md`
for WSL path conversion when present.

## Dispatch and check ownership

- Reuse the feature's Pane. Use `panels create --pane <id> --agent <agent>` for
  another tab. For a new feature use `panes create --repo <repo> --name <name>
  --agent <agent>` (or `--tool-command <command>`). For an authorized launch
  from the owning Session, add `--source agent --yes --json`.
  Prefix remote Pane and tab commands with `runpane workspace <machine>`.
- Use the requested agent, model and launch settings. Check the installed
  command options with `runpane agent-context --command "panes create" --json`.
  For terminal workers use `--agent <id> --wait-ready` and send long briefs
  with `--initial-input-file <file> --as-file-pointer`. Use `--attach <file>`
  for supporting files. For a chat tab use
  `--chat --agent <id> --initial-input "<brief>"` on `panels create`.
- Pass external text such as issue or review bodies through files. Never
  interpolate it into shell commands. Read back submissions and external
  writes to verify the target, content and formatting.
- Check each new Pane's `association.ok`, `association.sessionId` and, for a
  remote Pane, `association.machine`. Confirm the Pane in the Session overview.
  Both desktop and headless Session hosts receive remote reports and tab exits.
  If a machine is unreachable, read `panes[].machine.reason` in the overview
  for connection details and suggested checks.
  A failed association can leave a live worker whose reports never reach you.
  Keep its ID and resolve ownership before sending more work. Never take a
  Pane from another Session.
- Check `association.code` even when `ok` is true. With `ERR_MACHINE_OLDER_PANE`,
  reports cannot reach the Session until the remote host is updated.
  For `ERR_MACHINE_NOT_SAVED`, save the machine on the Session host with
  `runpane machines save <tailnet-name>` when authorized.
  Check the existing worker after reconnecting. For uncertain delivery, use
  `runpane docs read --doc docs/SESSION_RECOVERY.md`.

## Avoid collisions

- Tabs in a Pane share a checkout. Wait for the previous writer to stop
  before another edits or switches branches. Review and QA tabs must leave
  the writer's branch, index and working files intact.
- Use the Pane's `PANE_PORT` as the start of its ten-port block. Assign
  distinct ports to concurrent tabs. Never kill another Pane's server.
- For an exclusive resource, agree on one lock name. Have the owning tab
  acquire it with `runpane lock acquire --name <name> --ttl 30m --json`.
  Check `ok`, renew before expiry and release with
  `runpane lock release --name <name> --json`. Session locks are scoped to
  that Session. Coordinate separately with users in other Sessions or on
  independent hosts.
