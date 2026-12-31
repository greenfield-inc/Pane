/**
 * Per-agent status-detection manifests for Pane's at-a-glance agent status.
 *
 * Each manifest is a priority-ordered rule set consumed by {@link detectAgentState}
 * in manifestEngine. Rules classify a pane's live terminal snapshot as `blocked`
 * (waiting on the human), `working`, or `idle`; `unknown` + skipStateUpdate marks
 * agent-owned viewers (transcript/model picker) so the previously known state is
 * held. Working is also corroborated by PTY byte-activity in the monitor.
 *
 * Rules encode the visible chrome each CLI agent renders (permission prompts,
 * spinners, prompt boxes) so classification is derived from what the user would
 * see on screen, not from process-level guesswork.
 */

import type { AgentManifest } from './manifestEngine';

/**
 * Spinner glyphs agents animate in their OSC title while a turn runs: Braille
 * (Codex, older Claude) and Claude Code 2.1.289's half circles (`✳` when idle).
 */
const SPINNER_TITLE = /^[\u{2800}-\u{28FF}\u{25D0}-\u{25D3}] /u;
const CODEX_SPINNER = /(?:^| )[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏](?: |$)/u;
/** Codex's header while it boots; its composer shows early and may give way to the trust prompt. */
export const CODEX_LOADING_HEADER = /\bmodel:\s+loading\b/;

export const CLAUDE_MANIFEST: AgentManifest = {
  id: 'claude',
  rules: [
    {
      id: 'osc_title_working',
      state: 'working',
      priority: 1100,
      region: 'osc_title',
      visibleWorking: true,
      regex: [SPINNER_TITLE],
    },
    {
      id: 'btw_overlay_working',
      state: 'working',
      priority: 975,
      region: 'bottom_non_empty_lines(5)',
      visibleWorking: true,
      lineRegex: [/^\s*\/btw(?:\s|$)/, /esc to close\s*$/i],
    },
    {
      id: 'high_effort_thinking_working',
      state: 'working',
      priority: 976,
      region: 'bottom_non_empty_lines(5)',
      visibleWorking: true,
      lineRegex: [/^\s*·\s+.+…\s+\([^)]*\bthinking\b[^)]*\)\s*$/iu, /esc to interrupt/i],
    },
    {
      id: 'api_retry_working',
      state: 'working',
      priority: 977,
      region: 'bottom_non_empty_lines(6)',
      visibleWorking: true,
      lineRegex: [
        /(?:Retrying in \d+s?\s*·\s*attempt \d+\/\d+)|(?:(?:API error|Connection (?:lost|dropped)[^·\n]*)\s*·\s*Retrying)/iu,
      ],
    },
    {
      id: 'transcript_viewer',
      state: 'unknown',
      priority: 1000,
      region: 'bottom_non_empty_lines(3)',
      skipStateUpdate: true,
      contains: ['showing detailed transcript'],
      any: [
        { contains: ['ctrl+o', 'to toggle'] },
        { contains: ['ctrl+e', 'show all'] },
        { contains: ['ctrl+e', 'collapse'] },
        { contains: ['↑↓ scroll'] },
        { contains: ['? for shortcuts'] },
      ],
    },
    {
      id: 'live_blocked_form',
      state: 'blocked',
      priority: 980,
      region: 'after_last_horizontal_rule',
      visibleBlocker: true,
      contains: ['enter to select', 'esc to cancel'],
      any: [
        { contains: ['tab/arrow keys to navigate'] },
        { contains: ['arrow keys to navigate'] },
        { contains: ['arrows to navigate'] },
        { contains: ['↑/↓ to navigate'] },
        { contains: ['↑↓ to navigate'] },
      ],
    },
    {
      // Folder-trust prompt; the Session view shows a banner while it is up.
      id: 'workspace_trust_prompt',
      state: 'blocked',
      priority: 1050,
      region: 'after_last_horizontal_rule',
      visibleBlocker: true,
      contains: ['yes, i trust this folder'],
      any: [{ contains: ['accessing workspace:'] }, { contains: ['trust this folder?', 'files here can run code'] }],
      // Live only while its footer is the last thing on screen: after "No, exit"
      // the screen stays in scrollback above a shell prompt.
      regex: [/esc to cancel\s*$/i],
    },
    {
      // The same question for a whole repository (since 2.1.354). Its own id: the Session view's
      // banner calls Pane's own folder safe to trust, which says nothing about a repository around it.
      id: 'repository_trust_prompt',
      state: 'blocked',
      priority: 1050,
      region: 'after_last_horizontal_rule',
      visibleBlocker: true,
      contains: ['trust this repository?', 'yes, i trust this repository'],
      regex: [/esc to cancel\s*$/i],
    },
    {
      // The one-time bypass-permissions warning. Named so the Onboarding
      // Session can answer it in the terminal (TerminalPanelManager).
      id: 'bypass_permissions_warning',
      state: 'blocked',
      priority: 1040,
      region: 'after_last_horizontal_rule',
      visibleBlocker: true,
      contains: ['running in bypass permissions mode', 'yes, i accept'],
      // Live only while its footer is the last thing on screen, as for folder trust.
      regex: [/esc to cancel\s*$/i],
    },
    {
      // Other startup menus ("❯ No, exit" above "Enter to confirm · Esc to
      // cancel"), and first-run theme and login pickers ("❯ 2. Dark mode").
      id: 'live_selection_menu',
      state: 'blocked',
      priority: 980,
      region: 'after_last_horizontal_rule',
      visibleBlocker: true,
      lineRegex: [/^\s*❯\s*\S/],
      any: [{ contains: ['enter to confirm'] }, { lineRegex: [/^\s*❯\s*\d+\.\s/] }],
    },
    {
      id: 'dynamic_workflow_prompt',
      state: 'blocked',
      priority: 980,
      region: 'whole_recent',
      visibleBlocker: true,
      contains: ['run a dynamic workflow?', 'esc to cancel'],
    },
    {
      id: 'live_prompt_box',
      state: 'idle',
      priority: 950,
      region: 'prompt_box_body',
      visibleIdle: true,
      lineRegex: [/^\s*❯/],
      not: [
        { contains: ['enter to select'] },
        { contains: ['esc to cancel'] },
        { contains: ['tab/arrow keys'] },
        { contains: ['arrow keys to navigate'] },
        { contains: ['↑/↓ to navigate'] },
      ],
    },
    {
      id: 'model_picker_menu',
      state: 'unknown',
      priority: 900,
      region: 'whole_recent',
      skipStateUpdate: true,
      contains: ['select model', 'enter to set as default', 'esc to cancel'],
      not: [{ contains: ['do you want to proceed?'] }, { contains: ['enter to select'] }],
    },
    {
      id: 'bash_permission_prompt',
      state: 'blocked',
      priority: 850,
      region: 'whole_recent',
      visibleBlocker: true,
      contains: ['do you want to proceed?'],
      any: [
        { contains: ['bash command'] },
        { contains: ['bash('] },
        { contains: ['contains expansion'] },
        { contains: ['tab to amend'] },
        { contains: ['ctrl+e to explain'] },
      ],
      all: [
        {
          any: [
            { lineRegex: [/^\s*❯?\s*yes\b/i] },
            { lineRegex: [/^\s*1\.\s*yes\b/i] },
            { lineRegex: [/^\s*2\.\s*no\b/i] },
          ],
        },
      ],
    },
    {
      id: 'generic_permission_prompt',
      state: 'blocked',
      priority: 840,
      region: 'after_last_horizontal_rule',
      visibleBlocker: true,
      contains: ['do you want to proceed?', 'esc to cancel'],
      all: [
        {
          any: [
            { lineRegex: [/^\s*❯?\s*1\.\s*yes\b/i] },
            { lineRegex: [/^\s*2\.\s*yes\b/i] },
            { lineRegex: [/^\s*2\.\s*no\b/i] },
            { lineRegex: [/^\s*3\.\s*no\b/i] },
          ],
        },
      ],
    },
    {
      id: 'legacy_no_prompt_blocker',
      state: 'blocked',
      priority: 300,
      region: 'whole_recent',
      any: [
        { contains: ['do you want to'], any: [{ contains: ['yes'] }, { contains: ['❯'] }] },
        { contains: ['would you like to'], any: [{ contains: ['yes'] }, { contains: ['❯'] }] },
        { contains: ['waiting for permission'] },
        { contains: ['do you want to allow this connection?'] },
        { contains: ['tab to amend'] },
        { contains: ['ctrl+e to explain'] },
        { contains: ['do you want to proceed?', 'esc to cancel'] },
        { contains: ['review your answers'] },
        { contains: ['skip interview and plan immediately'] },
        { contains: ['paste code here if prompted'] },
      ],
      not: [{ regex: [/^\s*❯\s*$/m] }],
    },
    {
      id: 'osc_title_idle',
      state: 'idle',
      priority: 250,
      region: 'osc_title',
      visibleIdle: true,
      regex: [/^\u{2733} /u],
    },
    {
      id: 'osc_progress_idle',
      state: 'idle',
      priority: 250,
      region: 'osc_progress',
      regex: [/^4;0/],
    },
  ],
};

export const CODEX_MANIFEST: AgentManifest = {
  id: 'codex',
  rules: [
    {
      id: 'mcp_tool_approval',
      state: 'blocked',
      priority: 1150,
      region: 'bottom_non_empty_lines(20)',
      visibleBlocker: true,
      regex: [/(?:^|\n)\s*\u203a?\s*[234]\.\s+Cancel\s+Cancel this tool call\s+enter to submit(?: answer| all)?\s*\|\s*esc to cancel\s*$/iu],
    },
    {
      id: 'osc_title_blocked',
      state: 'blocked',
      priority: 1100,
      region: 'osc_title',
      visibleBlocker: true,
      contains: ['Action Required'],
    },
    {
      id: 'osc_title_working',
      state: 'working',
      priority: 1050,
      region: 'osc_title',
      visibleWorking: true,
      regex: [CODEX_SPINNER],
    },
    {
      id: 'transcript_viewer',
      state: 'unknown',
      priority: 1000,
      region: 'after_last_prompt_marker',
      skipStateUpdate: true,
      contains: ['↑/↓ to scroll', 'pgup/pgdn to', 'home/end to jump', 'q to quit'],
      any: [{ contains: ['esc to edit prev'] }, { contains: ['esc/← to edit prev'] }],
    },
    {
      id: 'live_strong_blocker',
      state: 'blocked',
      priority: 900,
      region: 'after_last_prompt_marker',
      visibleBlocker: true,
      any: [
        { contains: ['press enter to confirm or esc to cancel'] },
        { contains: ['enter to submit answer'] },
        { contains: ['enter to submit all'] },
        { contains: ['allow command?'] },
        // Folder-trust prompt footer.
        { contains: ['enter continue', 'esc quit'] },
      ],
    },
    // Full-screen startup prompts that hold the composer back. Each is live only while its footer
    // is the last thing on screen, and each has its own id so the next one reads as a new question.
    {
      id: 'update_prompt',
      state: 'blocked',
      priority: 1000,
      region: 'whole_recent',
      visibleBlocker: true,
      contains: ['update available', 'skip until next version'],
      regex: [/enter continue · esc skip\s*$/i],
    },
    {
      id: 'sign_in_prompt',
      state: 'blocked',
      priority: 1000,
      region: 'whole_recent',
      visibleBlocker: true,
      contains: ['sign in with chatgpt'],
      regex: [/press enter to continue\s*$/i],
    },
    {
      // Codex can't use its background server. This menu has no footer: only its options follow, to the end of the screen.
      id: 'daemon_prompt',
      state: 'blocked',
      priority: 1000,
      region: 'whole_recent',
      visibleBlocker: true,
      any: [{ contains: ['cannot use the background server'] }, { contains: ['background server has incompatible'] }],
      regex: [/\d+\. run without daemon this time[ \t]*(?:\n[ \t]*(?:[›>][ \t]*)?\d+\. [^\n]*)*\s*$/i],
    },
    {
      // Folder trust since 0.160 ("esc back"); the 0.156 footer is in live_strong_blocker.
      id: 'folder_trust_prompt',
      state: 'blocked',
      priority: 1000,
      region: 'whole_recent',
      visibleBlocker: true,
      contains: ['trust this folder?'],
      regex: [/enter continue · esc (?:back|quit)\s*$/i],
    },
    {
      // Only a question still open on the last line: a reply that quotes one, such as a script's [y/N], is no question.
      id: 'weak_blocker',
      state: 'blocked',
      priority: 600,
      region: 'bottom_non_empty_lines(1)',
      any: [
        { contains: ['[y/n]'] },
        { contains: ['yes (y)'] },
        { contains: ['do you want to'], any: [{ contains: ['yes'] }, { contains: ['❯'] }] },
        { contains: ['would you like to'], any: [{ contains: ['yes'] }, { contains: ['❯'] }] },
      ],
    },
    {
      id: 'startup_loading',
      state: 'working',
      priority: 550,
      region: 'whole_recent',
      visibleWorking: true,
      regex: [CODEX_LOADING_HEADER],
    },
    {
      id: 'screen_working_fallback',
      state: 'working',
      priority: 500,
      region: 'bottom_non_empty_lines(3)',
      visibleWorking: true,
      lineRegex: [/^[•◦]\s+Working \([^)]*esc to interrupt\)(?: · .*)?$/],
      not: [{ contains: ['■ Conversation interrupted'] }],
    },
    {
      id: 'osc_title_idle',
      state: 'idle',
      priority: 100,
      region: 'osc_title',
      visibleIdle: true,
      regex: [/\S/],
      not: [{ regex: [CODEX_SPINNER] }, { contains: ['Action Required'] }],
    },
  ],
};

/**
 * Universal fallback for any terminal panel without a bespoke manifest — other
 * CLI agents (opencode, aider, ...) and plain shells alike. Blocked requires a
 * LIVE prompt: the last non-empty line must itself end in a prompt shape, so a
 * finished command whose scrollback still shows "[y/n]" text (answered prompts,
 * an apt run above a fresh shell prompt) is not classified blocked. Working and
 * idle come from PTY activity and the idle fallback.
 */
export const GENERIC_MANIFEST: AgentManifest = {
  id: 'generic',
  rules: [
    {
      id: 'generic_live_prompt',
      state: 'blocked',
      priority: 600,
      region: 'bottom_non_empty_lines(1)',
      visibleBlocker: true,
      any: [
        { lineRegex: [/\[y\/n[^\]]*\]\s*:?\s*$/i] },
        { lineRegex: [/\(y\/n[^)]*\)\s*:?\s*$/i] },
        { lineRegex: [/press enter to confirm\.?\s*$/i] },
        { lineRegex: [/(?:do you want|would you like)\b[^?]*\?\s*$/i] },
        { lineRegex: [/allow command\?\s*$/i] },
        { lineRegex: [/waiting for permission\.{0,3}\s*$/i] },
      ],
    },
    {
      // A clack-style prompt still open at the bottom (Agent Farm's variant
      // picker, for one): `◆` heads it, `│` rows follow, `└` closes it.
      // Answered prompts turn `◆` into `◇`.
      id: 'live_choice_prompt',
      state: 'blocked',
      priority: 590,
      region: 'whole_recent',
      visibleBlocker: true,
      regex: [/(?:^|\n)[^\S\n]*◆[^\S\n][^\n]*\n(?:[^\S\n]*│[^\n]*\n)*[^\S\n]*└[^\S\n]*\s*$/u],
    },
  ],
};

/*
 * Distilled from real cursor-agent 2026.08.11-e8db854 screens. Cursor renders
 * inline (no alternate screen) and is fully quiescent when idle; its OSC 0
 * title becomes the chat name after the first exchange, so titles carry no
 * status signal and are deliberately unused here.
 */
export const CURSOR_MANIFEST: AgentManifest = {
  id: 'cursor',
  rules: [
    {
      id: 'workspace_trust_prompt',
      state: 'blocked',
      priority: 1000,
      region: 'whole_recent',
      visibleBlocker: true,
      contains: ['workspace trust required', 'do you trust the contents of this directory?'],
    },
    {
      id: 'live_approval_prompt',
      state: 'blocked',
      priority: 900,
      region: 'after_last_horizontal_rule',
      visibleBlocker: true,
      contains: ['run this command?'],
      any: [{ contains: ['run (once) (y)'] }, { contains: ['esc or n'] }],
    },
    {
      // Resuming an old chat: busy, but at no turn (TerminalPanelManager doesn't count it as work).
      id: 'loading_conversation',
      state: 'working',
      priority: 500,
      region: 'bottom_non_empty_lines(8)',
      visibleWorking: true,
      lineRegex: [/^\s*[⠀-⣿][⠀-⣿\s]*\s*Loading conversation\b/],
    },
    {
      id: 'spinner_status_line',
      state: 'working',
      priority: 500,
      region: 'bottom_non_empty_lines(8)',
      visibleWorking: true,
      lineRegex: [/^\s*[⠀-⣿][⠀-⣿\s]*\s*(Working|Running)\b/],
    },
    {
      id: 'interruptible_composer',
      state: 'working',
      priority: 450,
      region: 'bottom_non_empty_lines(4)',
      visibleWorking: true,
      contains: ['ctrl+c to stop'],
    },
    {
      id: 'idle_composer',
      state: 'idle',
      priority: 300,
      region: 'bottom_non_empty_lines(4)',
      visibleIdle: true,
      any: [
        { contains: ['plan, search, build anything'] },
        { contains: ['add a follow-up'] },
      ],
      not: [{ contains: ['ctrl+c to stop'] }],
    },
  ],
};

/*
 * Distilled from isolated OpenCode v2.0.19 PTY frames. OpenCode keeps its
 * composer visible while work runs, so only the live footer distinguishes
 * working from idle. Prompts are scoped to the bottom live region so matching
 * approval or error text in conversation history cannot keep a pane blocked.
 */
export const OPENCODE_MANIFEST: AgentManifest = {
  id: 'opencode',
  rules: [
    {
      id: 'live_permission_action',
      state: 'blocked',
      priority: 1000,
      region: 'bottom_non_empty_lines(2)',
      visibleBlocker: true,
      // Confirmation controls are current only at the bottom. Support the
      // captured one-line layout and the established split-line fixture.
      any: [
        {
          regex: [
            /(?:^|\n)[^\S\n]*┃[^\S\n]+Allow once[^\S\n]+Always allow[^\S\n]+Reject[^\S\n]+ctrl\+f fullscreen[^\S\n]+⇆ select[^\S\n]+enter confirm[^\S\n]*$/iu,
          ],
        },
        {
          regex: [
            /^[^\S\n]*┃[^\S\n]+Allow once[^\S\n]+Always allow[^\S\n]+Reject[^\S\n]*\n[^\S\n]*┃[^\S\n]+ctrl\+f fullscreen[^\S\n]+⇆ select[^\S\n]+enter confirm[^\S\n]*$/iu,
          ],
        },
      ],
    },
    {
      id: 'interruptible_composer',
      state: 'working',
      priority: 700,
      region: 'bottom_non_empty_lines(4)',
      visibleWorking: true,
      lineRegex: [/\besc(?: again to)? interrupt\b.*\bctrl\+p commands\b/i],
    },
    {
      id: 'idle_composer',
      state: 'idle',
      priority: 500,
      region: 'bottom_non_empty_lines(4)',
      visibleIdle: true,
      contains: ['ctrl+p commands'],
      any: [
        { lineRegex: [/^\s*╹▀{3,}/u] },
        // Transparent themes omit the bottom border; the metadata row still
        // immediately precedes the live footer, separated only by blank rows.
        { regex: [/(?:^|\n)[^\S\n]*┃[^\n]+\n\s*[^\n]*ctrl\+p commands[^\n]*\s*$/u] },
      ],
      not: [
        { lineRegex: [/\besc(?: again to)? interrupt\b.*\bctrl\+p commands\b/i] },
        { contains: ['permission required', 'enter confirm'] },
      ],
    },
  ],
};

/*
 * Distilled from real pi 1.5.0 (@earendil-works/pi-coding-agent) screens. Pi
 * runs full-screen with its composer boxed between two rules and a footer of
 * the working folder and a stats row (`↑30 ↓15 0.0%/128k (auto)  model`).
 * While a turn runs, a braille spinner and its message (`Working`, `Retrying
 * (1/3) in 2s...`, `Auto-compacting...`) sit in the composer's top rule, or on
 * a row of their own with `tuiMode: regular` or an extension editor. Pi never
 * asks before a tool call; its one startup prompt is project trust, shown for
 * a folder with `.pi` settings or project skills it has no saved decision for.
 * The OSC title (`π - <folder>`) carries no status and is unused.
 */
const PI_SPINNER = '[\\u2800-\\u28FF]';
const PI_STATUS_MESSAGE = '(?:Working|Retrying|Compacting|Auto-compacting|Context overflow|Summarizing)';

export const PI_MANIFEST: AgentManifest = {
  id: 'pi',
  rules: [
    {
      id: 'project_trust_prompt',
      state: 'blocked',
      priority: 1000,
      region: 'bottom_non_empty_lines(40)',
      visibleBlocker: true,
      // The question and its "Do not trust" option, with no composer footer below them, so an
      // answered prompt in scrollback does not count. The key hint is not used: pi builds it from
      // the person's keybindings.
      regex: [/(?:^|\n)[^\S\n]*Trust project folder\?[^\n]*\n(?:[^\n]*\n){0,40}?[^\S\n]*(?:[→>❯›][^\S\n]*)?Do not trust\b(?![\s\S]*(?:\d+(?:\.\d+)?%|\?)\/\d+(?:\.\d+)?[kMB]?\b)/u],
    },
    {
      id: 'live_dialog',
      state: 'blocked',
      priority: 1000,
      region: 'whole_recent',
      visibleBlocker: true,
      // Pi draws its dialogs (a selector or confirm, the in-session trust menu, an extension's
      // input or editor) in place of its input box, between two border rows, and keeps the
      // footer and any widgets below. Wherever such a frame shows, the screen is unsafe to type
      // into: a border row, then the highlighted option (`→ `) or the key hint ending in
      // `cancel` (its keys follow the person's keybindings, the word does not), then a border.
      regex: [/(?:^|\n)[^\S\n]*─[^\n]*\n(?:(?![^\S\n]*─{3,})[^\n]*\n)*?(?:[^\S\n]*→ \S[^\n]*|[^\n]*\S[^\S\n]+cancel[^\S\n]*)\n(?:(?![^\S\n]*─{3,})[^\n]*\n)*[^\S\n]*─{3,}/u],
    },
    {
      id: 'status_in_composer',
      state: 'working',
      priority: 700,
      region: 'bottom_non_empty_lines(20)',
      visibleWorking: true,
      any: [
        // `── ⠦ Working ────`; a narrow composer keeps only the spinner.
        { lineRegex: [new RegExp(`^\\s*─{1,3}\\s*${PI_SPINNER}(?:\\s+\\S[^\\n]*?)?\\s*─{2,}`, 'u')] },
        { lineRegex: [new RegExp(`^\\s*${PI_SPINNER}\\s+${PI_STATUS_MESSAGE}\\b`, 'u')] },
      ],
    },
    {
      id: 'idle_composer',
      state: 'idle',
      priority: 500,
      region: 'bottom_non_empty_lines(5)',
      visibleIdle: true,
      // The composer's closing rule, then the footer ending in its stats row.
      regex: [/(?:^|\n)\s*─{3,}\s*\n(?:[^\n]*\n){1,3}[^\n]*(?:\d+(?:\.\d+)?%|\?)\/\d+(?:\.\d+)?[kMB]?\b/u],
      not: [{ contains: ['trust project folder?'] }],
    },
  ],
};

/*
 * Distilled from real Antigravity CLI (agy 1.5.18) PTY captures. Antigravity
 * renders inline (entering the alternate screen only briefly during sign-in or
 * folder trust) and also reports state over OSC 7501; these rules cover screen
 * readiness (`--wait-ready`, held starting messages, `panels submit`) and
 * live TUI overlays (`/model`, `/resume`, workspace trust, sign-in).
 */
export const AGY_MANIFEST: AgentManifest = {
  id: 'agy',
  rules: [
    {
      id: 'workspace_trust_prompt',
      state: 'blocked',
      priority: 1000,
      region: 'whole_recent',
      visibleBlocker: true,
      regex: [/(?:^|\n)[^\S\n]*Do you trust the contents of this project\?[\s\S]*?Yes, I trust this folder\b(?![\s\S]*\n[^\S\n]*─{20,})/iu],
    },
    {
      id: 'sign_in_prompt',
      state: 'blocked',
      priority: 950,
      region: 'whole_recent',
      visibleBlocker: true,
      regex: [/(?:^|\n)[^\S\n]*Welcome to the Antigravity CLI\. You are currently not signed in\.(?![\s\S]*\n[^\S\n]*─{20,})/iu],
    },
    {
      id: 'live_overlay',
      state: 'blocked',
      priority: 900,
      region: 'bottom_non_empty_lines(20)',
      visibleBlocker: true,
      any: [
        { lineRegex: [/^\s*Keyboard:.*\benter\s+(?:Select|Confirm)\b.*\besc\b/iu] },
        {
          contains: ['do you want to proceed?'],
          any: [{ contains: ['allow'] }, { contains: ['yes'] }, { contains: ['esc'] }],
        },
        {
          contains: ['allow once', 'always allow'],
          any: [{ contains: ['reject'] }, { contains: ['deny'] }, { contains: ['esc'] }],
        },
      ],
    },
    {
      id: 'working_tray',
      state: 'working',
      priority: 700,
      region: 'bottom_non_empty_lines(12)',
      visibleWorking: true,
      any: [
        {
          regex: [/(?:^|\n)\s*─{20,}\s*\n\s*>(?:[^\n]*\n){1,6}\s*─{20,}\s*\n(?:[^\n]*\n){1,8}\s*─{20,}\s*\n/u],
        },
        {
          lineRegex: [/^\s*[\u2800-\u28FF●]\s+.*(?:\bGenerating\b|\bThinking\b|\bRunning\b|\bWorking\b|·\s*\d+(?:m\d*s|s)\b)/u],
        },
        {
          lineRegex: [/\besc to (?:interrupt|cancel)\b/iu],
          not: [{ contains: ['tab complete'] }],
        },
      ],
    },
    {
      id: 'idle_composer',
      state: 'idle',
      priority: 500,
      region: 'bottom_non_empty_lines(8)',
      visibleIdle: true,
      regex: [
        /(?:^|\n)\s*─{20,}\s*\n\s*>(?:\s[^\n]*)?\n(?:(?![^\S\n]*─{20,})[^\n]*\n)*\s*─{20,}\s*\n(?:[^\n]*\n){0,2}[^\n]*(?:\? for shortcuts|press ctrl\+[cd] again to exit|(?:default|accept-edits|auto|plan|best-of-n)\s*·\s*\S)[^\n]*\s*$/iu,
      ],
    },
  ],
};

interface AgentManifestLookup {
  [agent: string]: AgentManifest;
}

const MANIFESTS_BY_AGENT: AgentManifestLookup = {
  claude: CLAUDE_MANIFEST,
  codex: CODEX_MANIFEST,
  cursor: CURSOR_MANIFEST,
  opencode: OPENCODE_MANIFEST,
  pi: PI_MANIFEST,
  agy: AGY_MANIFEST,
};

/**
 * Resolve the manifest for a panel's agent type. Known agents get their bespoke
 * manifest; everything else — unrecognized CLI agents and plain shells — gets
 * the generic fallback, so every terminal panel is covered by one status system.
 */
export function getManifestForAgent(agentType: string | undefined | null): AgentManifest {
  if (!agentType) return GENERIC_MANIFEST;
  return MANIFESTS_BY_AGENT[agentType] ?? GENERIC_MANIFEST;
}
