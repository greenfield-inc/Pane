# Dependency patches

pnpm applies these through `patchedDependencies` in `pnpm-workspace.yaml`.

## @agentclientprotocol/claude-agent-acp

1. A chat reopened with a background command unfinished stayed "working" for
   good. Claude Code notes the command in a turn of its own that calls no model
   (a result with `num_turns: 0`, then `idle`), and the adapter never ended the
   turn it had announced, so Pane held every message back. This is upstream's
   own fix, first in 0.119.3-preview.12.
2. When Claude Code stops by itself, the adapter exits too (`exitWithClaude` in
   `dist/v1/acp-agent.js`). Unpatched it stays up, tells nobody, and fails or
   blankly ends every later prompt. A chat tab has one adapter, so its exit is
   how Pane learns that the agent is gone.
   `ChatTabRuntime` also stops the tab when a live adapter says it lost the
   session, but a clean exit mid-turn is only caught here.

`main/src/services/chatTabs/claudeAdapterPatch.test.ts` runs the patched adapter
with a stub `claude`. On a new version, drop the first part from 0.119.3 on and
reapply the second unless that test passes without it.

## @greenfieldco/agent-farm

Agent Farm runs Codex in a private home it builds per profile and folder, with
the person's `auth.json` linked in. The home didn't depend on the account, so a
second account in the same folder failed on the first one's links, and an
account with no login could run on the login linked before. The patch, in
`dist/runtime.js` (`codexHome`), acts only when `AGENT_FARM_CODEX_ACCOUNT` is
set, which Pane does for an account the person added
(`main/src/services/agentAccounts.ts`):

1. The account is part of the home's identity, so each account has its own.
2. A start whose account has no `auth.json` is refused.

Claude reads the person's own MCP servers only from `~/.claude.json`, so a
launch that asks for them (MCP mode `inherit`) lost them on an added account. In
`command`, `AGENT_FARM_CLAUDE_MCP_CONFIG` names that file for such a launch; a
strict one, the default, still gets none. Nothing is copied.

`main/src/services/agentFarm/accountPatch.test.ts` runs the patched
functions. Drop the patch once a release has all three.

## @xterm/addon-search

Find in a terminal searches a soft-wrapped line (a long log line, minified
JSON) as one string. Unpatched, every wrapped row of that line walked back to
its first row, recursively, and re-read every earlier row's cells to place the
search start. A 500,000-character line (2,500 rows) took about 625 million
cell reads per keystroke for a query with no match, seconds of frozen UI, and
overflowed the stack. The patch, in both `lib/` bundles:

1. Skips soft-wrapped continuation rows in the forward search loops (`find`
   and `findNextWithSelection`), because the search from the line's first row
   already covered them. Whole-word search keeps the old path, since it stops
   at the first non-whole-word hit in a line.
2. Takes a wrapped row's string offset from the line cache's row offsets
   instead of re-walking the cells of every earlier row.
3. Walks back to a wrapped line's first row in a loop instead of one
   recursive call per row.
4. Lower-cases a line once per search instead of once per match: highlighting
   calls `find` for each of up to 1,000 matches, and each call lower-cased the
   whole joined line (about 100 ms per keystroke on that 500,000-character
   line).

`frontend/src/components/terminal/searchAddonWrappedLines.test.ts` runs the
patched addon over such a line. When bumping the addon, run that test against
the new version unpatched first; if it passes, drop the patch. Otherwise
regenerate it with `pnpm patch @xterm/addon-search@<version>` and reapply the
four edits.

## @xterm/addon-webgl

Output that keeps changing 24-bit colors, such as Claude Code's animated
shimmer, adds a new glyph to the texture atlas for every color. Atlas pages
merge and double up to the GPU's `MAX_TEXTURE_SIZE` (16384 px on most desktop
GPUs, 1 GiB per page), and merged or evicted page canvases free their memory
only when garbage collected. The patch, in both `lib/` bundles:

1. Caps `TextureAtlas.maxTextureSize` and `_deviceMaxTextureSize` at 4096 px,
   the addon's intended `FORCED_MAX_TEXTURE_SIZE`.
2. Sets merged-away and evicted page canvases to 0x0 so their memory frees
   right away.

4096 px is the largest cap that keeps the GPU process near 2 GB under a
never-repeating truecolor shimmer: 8192 px peaks near 7 GB and 16384 px near
17 GB, with longer merge stalls. At 4096 px the atlas resets a few times a
minute under that worst case, with no visible glyph flashes in canvas
recordings, and never resets under normal agent output.

Measure with `scripts/benchmark-webgl-atlas.js`. After bumping the addon,
check whether upstream now clamps the texture size (search the bundle for
`Math.min(4096`); if not, regenerate with `pnpm patch @xterm/addon-webgl@<version>`,
reapply the two edits above, and `pnpm patch-commit <dir>`.

## @xterm/xterm

Find in a terminal (`@xterm/addon-search`) adds a decoration per match, each
tied to a marker on its buffer line. When the line goes away first (the
activation refresh's `terminal.reset()`, Cmd+K, `clear`, or scrollback
trimming), the marker's line becomes -1 before the decoration is disposed.
`SortedList.delete` looks decorations up by that line, misses, and the
decoration service never drops it, so its highlight stays painted on screen
for the life of the terminal.

The patch, in both `lib/` bundles:

1. Renames `SortedList.delete` to `_deleteByKey` and makes `delete` fall back
   to finding the value by identity when the keyed lookup misses.
2. Makes `buffer.getLine(y)` return undefined for a row outside the buffer,
   as its typings say. It read the circular list's backing array without a
   bounds check, so after `clear` it returned stale rows from earlier output,
   and the search addon joined a stale soft-wrapped row onto the last line
   (find showed "0 of N" after wrapping past the last match).
   `frontend/src/components/terminal/xtermBufferBounds.test.ts` covers it.
3. Describes a Ctrl, Alt or Meta shortcut by the key's US position when the
   keyboard layout types a letter of a non-Latin script there (Russian,
   Greek, Hebrew), in the two encoders that read the typed character. Every
   other key is left as xterm sends it: a Latin-script letter (German ü,
   French é, Spanish ñ, Turkish ı) and a symbol (Swedish §, French ²,
   Spanish ¡). The test is the one Pane's own key policy uses,
   `/^(?!\p{Script=Latin})\p{L}$/u` (`layoutKey` in
   `shared/utils/keyboardChords.ts`). xterm's classic encoder
   already goes by position, so Ctrl+C interrupted on a Russian layout only
   while neither of these was on; Pane turns win32-input-mode on for every
   Windows terminal, and agents turn the kitty protocol on.
   - Kitty protocol (`KittyKeyboard`, new `_paneBaseKey`): without "report
     alternate keys", Ctrl+С on the C key is sent as `CSI 99;5u`, as on a US
     layout, instead of `CSI 1089;5u`. With it, the layout's key is kept and
     the base-layout key the protocol defines is added: `CSI 1089::99;5u`.
     A program that asks for alternate keys must read that third sub-field
     to see the position; one that ignores it still sees "Ctrl plus с".
     AltGr (Ctrl+Alt) and plain typing are left alone.
   - win32-input-mode (`Win32InputMode._getUnicodeChar`): Ctrl with a
     non-Latin letter sends what a US layout sends for the position: the
     control character for a letter key (3 for the C key), the US character
     for a punctuation key (91 for the "[" key, where Russian types the
     letter х), instead of the typed letter's code point.
4. Drops mouse reports with missing or non-finite coordinates. After a
   finger lifts, a touch scroll can keep gliding without a position.
   Programs that read mouse events received `NaN;NaNM` as typed text.
   `MouseCoordsService.getMouseReportCoords` checks the position before
   clamping it to the screen, where infinity would become an edge click.
   `MouseStateService.restrictMouseEvent` checks the resulting cell and,
   for pixel reports, the pixel coordinates before encoding.

`frontend/src/components/terminal/xtermLayoutKeys.test.ts` covers 3 and 4.
`tests/remote-pwa-view-state.spec.ts` checks the position before clamping
by sending wheel events to the browser terminal.

When bumping `@xterm/xterm`, first check whether upstream fixed each:
`SortedList.delete` (or `DecorationService`'s dispose path),
`BufferApiView.getLine`, the key code in `KittyKeyboard._getKeyCode` and
`Win32InputMode._getUnicodeChar` for a non-ASCII `ev.key`, and the position
of the gesture events `touch.ts` makes in `_inertia`. Run the three tests
named above against the new version unpatched; drop the edits that pass.
Regenerate the rest the same way as the WebGL patch.
