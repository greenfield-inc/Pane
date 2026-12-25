#!/usr/bin/env bash
# Claude Code statusLine — powerline-style segments
# Cross-OS: Linux, macOS (bash 3.2), Windows Git Bash / WSL.
# Requires: git.
# Requires a Powerline or Nerd Font in the terminal for the  separator glyph.
#
# Every open agent runs this after each of its messages, and Claude Code cancels
# a run that is still going when the next one is due. So it starts one program,
# git, once: on Windows every $(...), pipe or jq is a new process, and a version
# that used them started 92 per refresh.

IFS= read -r -d '' input || true

# field <json> <key>: puts the key's first string or number in REPLY, empty when absent or null.
field() {
  local re="\"$2\":[[:space:]]*(\"([^\"]*)\"|[^\",}[:space:]]*)"
  REPLY=""
  [[ $1 =~ $re ]] || return 0
  REPLY=${BASH_REMATCH[1]}
  case "$REPLY" in
    \"*) REPLY=${BASH_REMATCH[2]} ;;
    null) REPLY="" ;;
  esac
}

# digits <json> <key>: like field, but only a whole number, or empty. Bash runs commands found in the text of a $(( )).
digits() {
  field "$1" "$2"
  REPLY=${REPLY%%.*}
  case "$REPLY" in *[!0-9]*) REPLY="" ;; esac
}

model=${input#*\"model\":}
model=${model%%\}*}
field "$model" id; model_id=$REPLY
field "$model" display_name; model_short=${REPLY:-${model_id:-unknown}}
model_short=${model_short#Claude }   # "Claude Opus 4.7" -> "Opus 4.7"
field "$input" current_dir; cwd=$REPLY
[ -n "$cwd" ] || { field "$input" cwd; cwd=$REPLY; }
cwd=${cwd//\\\\//}   # JSON writes a Windows path as C:\\repos\\Pane

# Tokens of the last API call; before the first one, the pre-calculated percentage
ctx_window=200000
used_tokens=0
if [[ $input == *'"context_window":'* ]]; then
  context=${input#*\"context_window\":}
  context=${context%%\"rate_limits\":*}   # it has percentages of its own
  digits "$context" context_window_size; ctx_window=${REPLY:-200000}
fi
context_suffix=""
case "$model_id" in
  *"[1m]"*) ctx_window=1000000; context_suffix=" (1M context)" ;;
esac
if [ -n "${context:-}" ]; then
  usage=${context#*\"current_usage\":}
  if [[ $usage == "{"* ]]; then
    usage=${usage%%\}*}
    for key in input_tokens cache_read_input_tokens cache_creation_input_tokens output_tokens; do
      digits "$usage" "$key"
      used_tokens=$((used_tokens + ${REPLY:-0}))
    done
  fi
  if [ "$used_tokens" -eq 0 ]; then
    digits "$context" used_percentage
    used_tokens=$((${REPLY:-0} * ctx_window / 100))
  fi
fi

used_fmt=$used_tokens
if [ "$used_tokens" -ge 1000 ]; then
  tenths=$(((used_tokens + 50) / 100))
  used_fmt="$((tenths / 10)).$((tenths % 10))k"
fi
pct=0
[ "$ctx_window" -gt 0 ] && pct=$((used_tokens * 100 / ctx_window))

# Git branch + clean/dirty + project name (follows worktrees to the main repo root).
# --no-optional-locks: never hold index.lock while the agent runs its own git command.
branch=""
git_mark=""
project=""
if [ -n "$cwd" ] && [ -d "$cwd" ]; then
  status=$(git -C "$cwd" --no-optional-locks status --porcelain=v2 --branch --no-ahead-behind 2>/dev/null)
  re='# branch\.head ([^[:space:]]+)'
  [[ $status =~ $re ]] && branch=${BASH_REMATCH[1]}
  [ "$branch" = "(detached)" ] && branch=""
  if [ -n "$branch" ]; then
    git_mark="✓"
    [[ $'\n'$status == *$'\n'[^#]* ]] && git_mark="●"
    root=$cwd
    while [ ! -e "$root/.git" ] && [ "$root" != "${root%/*}" ]; do root=${root%/*}; done
    if [ -f "$root/.git" ]; then
      # A worktree's .git file names <main repo>/.git/worktrees/<name>, in some setups relative to the worktree
      read -r _ common_dir < "$root/.git"
      common_dir=${common_dir%/worktrees/*}
      cd "$root" && cd "${common_dir%/*}" && root=$PWD
    fi
    project=${root##*/}
  fi
fi

# Fallback: if not in a git repo, use cwd basename for the project slot
[ -n "$project" ] || project=${cwd##*/}
[ -n "$project" ] || project="."

# 256-color palette
model_bg=203   # coral/red
if [ "$pct" -lt 50 ]; then
  ctx_bg=220   # yellow
elif [ "$pct" -lt 75 ]; then
  ctx_bg=214   # orange-yellow
elif [ "$pct" -lt 90 ]; then
  ctx_bg=208   # orange
else
  ctx_bg=196   # red
fi
project_bg=238 # dark gray
branch_bg=34   # green
fg_dark=16     # black
fg_light=252   # light gray

# Powerline glyphs as literal UTF-8 bytes — works in bash 3.2 (macOS) where $'\uNNNN' isn't supported.
SEP=""       # U+E0B0 right-pointing arrow (between segments)
CAP_L=""     # U+E0B6 left rounded cap (pill start)
CAP_R=""     # U+E0B4 right rounded cap (pill end)

ESC=$'\033'
seg() {
  # bg, fg, text
  out="${out}${ESC}[48;5;$1m${ESC}[38;5;$2m $3 ${ESC}[0m"
}
sep_mid() {
  # from_bg (becomes fg of arrow), to_bg (becomes bg of arrow)
  out="${out}${ESC}[48;5;$2m${ESC}[38;5;$1m${SEP}${ESC}[0m"
}
cap() {
  # bg of the first or last segment, drawn as fg on default bg so the curve blends in; glyph
  out="${out}${ESC}[38;5;$1m$2${ESC}[0m"
}

out=""
cap "$model_bg" "$CAP_L"
seg "$model_bg" "$fg_dark" "Model: ${model_short}${context_suffix}"
sep_mid "$model_bg" "$ctx_bg"
seg "$ctx_bg" "$fg_dark" "Ctx: ${used_fmt} (${pct}%)"
sep_mid "$ctx_bg" "$project_bg"
seg "$project_bg" "$fg_light" "${project}"

if [ -n "$branch" ]; then
  sep_mid "$project_bg" "$branch_bg"
  seg "$branch_bg" "$fg_dark" "${git_mark} ${branch}"
  cap "$branch_bg" "$CAP_R"
else
  cap "$project_bg" "$CAP_R"
fi

printf '%s\n' "$out"
