# Appearance

Pane can follow the operating system or stay on a fixed palette. **System** remembers one light palette and one dark palette and selects between them as the OS appearance changes. **Fixed** uses a third, independent palette. Switching modes never replaces any remembered selection.

New installations default to System with Folio for the light slot and Dusk (OLED) for the dark slot; the remembered Fixed palette is Folio. The phone app starts with Graphite for dark instead. A saved appearance keeps whatever it holds, including the earlier defaults (Light (rounded) and Dark (sharp)); only missing or invalid fields take the new defaults. Existing configurations that only contain `theme` migrate to Fixed so their current palette remains exact. The legacy palette also seeds the matching System slot, while the opposite slot keeps its default.

Either System slot accepts any palette: each picker lists every theme, so a dark palette can follow a light OS and the reverse. Slots are named for the OS appearance they follow, not for the palette's own base. Palettes are validated at load, renderer, IPC, and persistence boundaries; invalid stored fields are repaired independently and reported by the main process.

## Theme list and palettes

The shipped themes, their picker order, labels, families and corners (sharp or rounded) live in `shared/theme/themeCatalog.ts`, for every picker on every platform. A theme is sharp when its card corners (`--card-radius` in `frontend/src/styles/tokens/effects.css`) are 6 px or less, and `themeCorners.test.ts` fails, naming the theme, when the two disagree. The desktop's window base follows them (below). Colours are written in `colors.css`; `pnpm generate-theme-palettes` resolves them into `shared/theme/generatedThemePalettes.ts` ([scripts/README.md](../scripts/README.md#generate-theme-palettesmjs)). The phone draws every shipped theme from that file: `native/src/theme/themePalettes.ts` says which desktop token feeds each phone colour, and moves a colour only where a theme needs it for 4.5:1: secondary, muted, link and error text toward the main text colour, code colours likewise, and a button's or badge's fill away from its label. The pressed surface is the desktop's hover overlay drawn over the raised surface, so it is opaque.

## Window base

The desktop draws the window's frame one of two ways, named by the theme's corners and stamped as `data-pane-base` on `<html>`:

- **Layers** (`layers`, rounded themes): the sidebar and the content area are rounded platforms on the window base, with a faint wash of the theme's accent from two corners. On black themes (OLED, Dusk (OLED), Night Owl (OLED)) the base is plain black, with no wash.
- **Hybrid** (`hybrid`, sharp themes): flat blocks edge to edge, told apart by tone.

Neither draws a line between the sidebar and the content, under the title bar or under a tab bar; High contrast and High Legibility draw those borders back. This is the only look: there is no switch back to the bordered one, and an upgraded install opens in it in the theme it had. The terminal stays a solid block in the theme's terminal colour on both. Four colour tokens shape the base, each derived from the theme's own colours and set per theme where the default reads badly: `--color-window-base` (behind the platforms), `--color-window-wash` (the accent tint of the wash), `--color-platform` (the sidebar's block) and `--color-platform-edge` (a platform's faint edge). `windowBase.test.ts` checks that neighbouring regions differ by a tone step in every theme, and `tests/glass-base.spec.ts` checks every theme draws the base its corners name. Switching theme, or the system flipping between a sharp light theme and a rounded dark one, swaps the base at once. A Custom theme takes its base theme's corners unless it sets its own (`corners` below), and its CSS still wins over the frame's. The first frame after launch already carries the right base: `frontend/index.html` stamps it from the same snapshot as the theme classes (First paint).

## Inside the window

The surfaces inside the frame follow the base, and none of them draws a dividing line: a neutral line on one side of a block (under a header or a tab row, between columns, between list rows) is not drawn anywhere in the window, and a resize handle's rule shows only while it is pointed at, dragged or focused. Full outlines (cards, chips) and coloured lines (the selected tab, errors, focus) keep theirs; the menus and dialogs over the window follow Floating glass below. High contrast and High Legibility draw every line back.

- **Approvals**: the sidebar and the open approval are platforms, and the list column between them has none of its own. On Layers its rows sit on the window base and its wash, between two rounded platforms; on the Hybrid it is a flat block in the base's tone. On black themes the open approval is told apart by its edge.
- **Settings** takes the whole window: on Layers its list and its page are two rounded platforms; on the Hybrid the list is a side column.
- **Side columns** (a Pane's details) are a tone step from the content beside them. A Pane's details tabs are chips, with no line under the row.
- **Text fields** are filled with a tint instead of outlined; focus draws their focus border, an error its red border.

Four more colour tokens, derived from each theme's own colours: `--color-column` (a side column), `--color-field` (a field's tint), and `--color-text-secondary-on-base` and `--color-text-tertiary-on-base` (text straight on the window base, moved toward the main text colour so it keeps 4.5:1 over the wash). `windowBase.test.ts` checks the regions inside the window differ by a tone step, `themeContrast.test.ts` checks text on platforms, side columns and both ends of the wash, and `tests/glass-inside.spec.ts` finds any dividing line left in Approvals, Home, Settings, a chat tab and a diff, in a sharp and a rounded theme, light and dark.

## Floating glass

The command palette, menus, dropdowns, context menus, popovers, dialogs and toasts float over the window as glass on both bases: a blur of what is behind them under a tint of the theme's raised surface, with a faint edge of their own and no lines inside (groups are told apart by space). On Layers they take its rounded corners; on the Hybrid, the theme's own. Two colour tokens shape it: `--color-glass` (the tint, mostly opaque so primary, secondary and tertiary text keep 4.5:1 over the lightest and the darkest region that can sit behind it; `glassContrast.test.ts` checks every theme; muted text such as placeholders takes the tertiary colour on glass) and `--color-glass-edge`. Only an open overlay blurs, so nothing blurred sits over a terminal at rest. Notify cards stay solid.

**Reduce transparency** (Settings > Appearance, or the system's own setting where Chromium reports it as `prefers-reduced-transparency`) draws every floating surface in the solid raised colour, and a dialog's scrim at 92%. High contrast and High Legibility do the same, and draw the edge and inner lines back. `tests/glass-overlays.spec.ts` sweeps every theme with the palette, a menu and a dialog open.

## Motion

Floating glass fades in and out with its blur, 160 ms in and 110 ms out (`--duration-glass-in`, `--duration-glass-out`). The fade starts one frame in, so the palette already shows on the frame after its shortcut, and its input has focus at once. A dialog its caller unmounts while open fades out as an inert copy (`components/ui/glassExit.ts`); `Modal`'s `instant` (the controller's sheets) skips the fade. A menu built on `Dropdown` fades out when dismissed, and goes at once when an item is chosen or Tab moves on; a closing dialog or menu is no longer a dialog to shortcuts or focus, which go back where they were as it starts to fade. Hand-built menus and popovers (the snooze menu, the machine switcher and others not on `Dropdown`) fade in and close at once. The sidebar docks: opening, it slides in from the window's edge over 0.22 s and the content moves over beside it; closing takes 0.17 s. It never covers content. The content keeps its wide width while it moves and changes width once, so a terminal beside it refits once behind its loading overlay: at the end of an open, at the start of a close (`hooks/useSidebarDock.ts`). With Reduce Motion the fades take 120 ms (`--duration-crossfade`) and the sidebar crossfades the whole window in 120 ms instead of sliding. `tests/motion.spec.ts` checks the timings and that no frame of the dock puts the sidebar over the content.

Chat, the remote terminal input, approval replies and New Session share composer motion tokens in `styles/tokens/agentChat.css`. A press takes 90 ms and a tooltip appears over 110 ms. Menus open from the edge nearest their trigger in 140 ms, in step with the chevron. The card border and focus ring ease together over 200 ms. New attachment and mode chips unfold over 220 ms with a slight spring. Reduce Motion makes these changes instant, including the menus.

## First paint

At startup the persisted config selects Electron's `nativeTheme` source. Main passes the four-field appearance snapshot through an argv argument and selects a cached, theme-specific BrowserWindow background colour. The preload decodes the snapshot synchronously; the HTML bootstrap resolves System against `prefers-color-scheme` and stamps the full class chain and the window base before React mounts. The provider then owns live OS updates, persistence, rollback, window controls, terminal, and editor updates. A versioned local cache and legacy `localStorage.theme` are fallback-only.

On Linux, System depends on the desktop environment and Chromium exposing `prefers-color-scheme`. Desktops that do not publish an appearance preference may remain on their reported default slot.

## Local pages

A local HTML page in a browser tab or an approval gets dark scroll bars, checkboxes and fields when Pane is dark, if it has a `prefers-color-scheme: dark` rule and never declares `color-scheme` (`shared/localPageScheme.ts`). A page that declares it anywhere, in CSS or a `<meta>`, keeps its own. Pages with no dark rule and web sites are unchanged.

## Custom theme

An agent can restyle Pane when the person asks ("Tone down Pane's borders"). It writes one Custom theme, `custom-theme.json` in Pane's data folder beside `config.json`, through `runpane theme set` or the `theme_set` MCP tool. Pane restyles the main window and notify cards within a second, terminal colours included, with no restart.

```json
{
  "base": "dusk",
  "name": "Quiet Dusk",
  "colors": { "--color-border-primary": "#262b33" },
  "css": "[data-pane-part=\"tab\"] { border-radius: 8px !important; }",
  "corners": "rounded"
}
```

- `base` is one of the 28 shipped themes. The Custom theme takes its light or dark family and fills every token it doesn't set.
- `colors` sets `--color-*` tokens to hex, `rgb()` or `rgba()` values. `runpane theme read` lists every token with its current value.
- `css` is up to 20,000 characters (the file up to 32 KB), applied after Pane's own styles.
- `name` is optional and shows in Settings.
- `corners` is optional: `sharp` draws the Hybrid window base, `rounded` draws Layers. Without it the Custom theme takes its base theme's. `runpane theme read` reports the shape on screen as `corners`.

`runpane theme set` merges colours into the current Custom theme (`null` removes one), replaces the CSS when `--css` is given, sets the shape with `--corners sharp|rounded` (kept until set again; a Pane too old for corners saves the rest, and the CLI then fails with `THEME_PANE_TOO_OLD` instead of reporting success), and selects Custom where the person sees it now: as the Fixed theme, or in the System slot of the base's family. `runpane theme set --theme <id>` switches to another theme and keeps the file. High contrast still wins over Custom colours for the tokens it sets.

`runpane theme read` lists every colour token with its value, the new look's included: the base's (`--color-window-base`, `--color-window-wash`, `--color-platform`, `--color-platform-edge`, `--color-column`, `--color-field`, `--color-text-secondary-on-base`, `--color-text-tertiary-on-base`) and the glass's (`--color-glass`, `--color-glass-edge`). Its guide (`shared/types/themeGuide.ts`) tells an agent what each is for, which themes are sharp, to keep `--color-glass` mostly opaque, and that Reduce transparency, High contrast and High Legibility draw glass solid, so `--color-glass` has no effect while one of them is on. Setting `--color-glass` restyles the palette, menus and dialogs within a second; setting `--corners` swaps the base.

**Stable selectors.** CSS should target only `[data-pane-part="<name>"]`: `app`, `sidebar`, `sidebar-pane`, `main`, `tab-bar`, `tab`, `panel`, `terminal`, `chat-message`, `chat-composer`, `button`, `input`, `dialog`, `settings`, `notify-card`. These stay across releases (a test keeps them). Tailwind classes, DOM shape and `data-testid` may change in any release. Terminal text is drawn on a canvas, so it takes colour tokens only.

**No remote files.** Pane refuses CSS with `@import`, `src()`, `image-set()` or a `url()` that isn't a `data:` or `#id` address, and writes nothing. The renderer filters the parsed rules again and drops any declaration that could still fetch, such as an escaped `url(`.

**Hand edits.** Pane reloads the file when it changes. An invalid file is ignored whole: Pane shows the base theme, and Settings > Appearance and `runpane theme read` give the reason.

**Reset.** Each of these deletes the Custom theme and returns to its base: Settings > Appearance > Custom theme > Reset, View > Reset Custom Theme (macOS), `runpane theme reset` from any shell, or deleting the file. There is no readability check, so use one of these when a theme makes Pane hard to read.

A setup export carries Custom as its base theme. Remote clients and the phone apps don't use the Custom theme.

## App icon

`pnpm generate-icons` renders the general app assets from
`main/assets/icon-source.svg` and the macOS Dock assets from
`main/assets/icon-macos-source.svg`. The macOS Dock PNG and bundle ICNS use the
black-sky landscape artwork inside a transparent 1024px canvas so its visible size
matches neighboring Dock icons. The simpler PNG, ICO, and favicons continue to
serve Linux, Windows, and small web sizes. `pnpm dev` copies an updated Dock PNG
into the main-process build before launching Electron.
