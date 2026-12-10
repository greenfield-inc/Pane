#!/bin/bash
# pane-guardrails.sh
# PreToolUse hook that blocks the Bash commands AGENTS.md says never to run:
#   - `pnpm electron-dev` (its watcher overwrites the bundled preload)
#   - a dev build, headless daemon or Playwright run on the real ~/.pane
#   - `rm` of ~/.pane, or of a /tmp/pane-daemon-* glob (the installed Pane's socket)
#   - publishing: `pnpm release:*`, `npm publish`, `electron-builder --publish always`,
#     `gh release create`
# Tests: node --test scripts/pane-guardrails.test.mjs

# Fast path: this hook runs before every Bash call, and on Windows each
# subprocess costs tens of milliseconds or more. Read stdin and rule out
# unrelated input with shell builtins only. The probe looks at the text from
# the "command" key on (the fields before it hold paths that may contain
# ".pane"), with quote characters removed so a keyword split by empty quotes
# (pn''pm, or pn""pm, which the JSON carries as pn\"\"pm) still matches.
IFS= read -r -d '' INPUT || true
PROBE=${INPUT#*\"command\":}
PROBE=${PROBE//\'/}
PROBE=${PROBE//\\\"/}
# Keep these names in step with the checks below: a command that matches none
# of them is allowed without being checked. *npm* covers pnpm.
case "$PROBE" in
  *electron-dev*|*npm*|*electron-builder*|*gh*|*pane-daemon*|*.pane*) ;;
  *) exit 0 ;;
esac

if command -v jq >/dev/null 2>&1; then
  COMMAND=$(jq -r '.tool_input.command // empty' <<<"$INPUT")
else
  COMMAND=$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).tool_input.command??""))}catch{}})' <<<"$INPUT")
fi
if [ -z "$COMMAND" ]; then
  exit 0
fi

# Unquote quoted text that has no space in it (a path such as "$HOME/.pane"),
# then drop the quoted text that is left (commit messages, echo strings), so a
# command that only mentions a blocked one is allowed. Then collapse whitespace.
# A newline ends a command, so it becomes ';'.
CMD=$(tr '\n\t' '; ' <<<"$COMMAND" | sed -E \
  -e "s/'([^' ]*)'/\1/g" -e 's/"([^" ]*)"/\1/g' \
  -e "s/'[^']*'//g" -e 's/"[^"]*"//g' \
  -e 's/  */ /g' -e 's/^ //' -e 's/ $//')

block() {
  echo "BLOCKED: $1" >&2
  exit 2
}

START='(^|[ ;&|(])'   # where a command or one of its words can begin
END='($|[ ;&|)])'     # where a word ends
HOME_DIR='(~|\$HOME|\$\{HOME\}|/Users/[^/ ]+|/home/[^/ ]+|/root)'
REAL_PANE="$HOME_DIR/\\.pane"   # ~/.pane itself, not ~/.pane_test or ~/.pane-qa

if [[ $CMD =~ ${START}pnpm\ (run\ )?electron-dev$END ]]; then
  block "'pnpm electron-dev' starts a watcher that overwrites the bundled preload. Run 'PANE_DIR=~/.pane_test pnpm dev' instead."
fi

if [[ $CMD =~ PANE_DIR=$REAL_PANE/?$END ]]; then
  block "PANE_DIR points at the real ~/.pane, the installed Pane's data. Use an isolated directory, for example PANE_DIR=~/.pane_test."
fi

# These two checks read one command at a time, in order, so a PANE_DIR or a
# --dry-run on one command never excuses another. A PANE_DIR counts for a launch
# when it is in the hook's environment, exported by an earlier command, or set
# on the launch itself (the check above already refused the real ~/.pane).
ENV_PANE_DIR=${PANE_DIR%/}
if [ -n "$ENV_PANE_DIR" ] && [ "$ENV_PANE_DIR" != "${HOME%/}/.pane" ]; then
  ISOLATED=1
else
  ISOLATED=
fi
IFS=';&|' read -r -a SEGMENTS <<<"$CMD"
for SEG in "${SEGMENTS[@]}"; do
  if [[ $SEG =~ ${START}export\ PANE_DIR=[^\ ] ]]; then
    ISOLATED=1
  fi
  if [ -z "$ISOLATED" ] && ! [[ $SEG =~ PANE_DIR=[^\ ] ]] && [[ $SEG =~ ${START}pnpm\ (run\ )?(dev|daemon:headless|test)$END ]]; then
    SCRIPT=${BASH_REMATCH[3]}
    block "'pnpm $SCRIPT' launches Pane, and no isolated PANE_DIR is set. Prefix the command with one, for example 'PANE_DIR=~/.pane_test pnpm $SCRIPT'."
  fi
  if [[ $SEG =~ ${START}p?npm(\ --filter\ [^\ ]+|\ -[^\ ]+)*\ publish$END ]] && ! [[ $SEG =~ --dry-run ]]; then
    block "'npm publish' publishes a package. Never publish unless asked; when asked, ask the person to run it ('--dry-run' is allowed)."
  fi
done

if [[ $CMD =~ ${START}rm\ ([^\;\&\|]*\ )?$REAL_PANE(/\*?)?$END ]]; then
  block "this rm deletes the real ~/.pane, the installed Pane's data. Delete only a test instance's own PANE_DIR (for example ~/.pane_test)."
fi

if [[ $CMD =~ ${START}rm\ [^\;\&\|]*pane-daemon[^\ \;\&\|/]*[*?[] ]]; then
  block "an rm of a pane-daemon-* glob also removes the installed Pane's daemon socket. Quit the test instance (that removes its socket) and delete its own PANE_DIR."
fi

if [[ $CMD =~ ${START}pnpm\ (run\ )?release: ]]; then
  block "'pnpm release:*' builds and publishes a release. Never release unless asked; when asked, ask the person to run it."
fi

if [[ $CMD =~ ${START}electron-builder[^\;\&\|]*\ (--publish|-p)[\ =]always ]]; then
  block "'electron-builder --publish always' uploads a release. Build with '--publish never'."
fi

if [[ $CMD =~ ${START}gh\ release\ create$END ]]; then
  block "'gh release create' publishes a release. Never release unless asked; when asked, ask the person to run it. ('gh release upload pr-assets-2 <file>' for PR screenshots is allowed.)"
fi

exit 0
