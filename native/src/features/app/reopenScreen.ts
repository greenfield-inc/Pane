/**
 * The screens to reopen when Android restarts the app's screen in the same process, as a fold
 * that changes density does. The app's JavaScript keeps running through that restart, but the
 * navigator starts again on Home. Kept in memory only: a new process starts on Home.
 */

export interface NavigationState {
  index?: number;
  routes: { name: string; key?: string; params?: object; state?: NavigationState }[];
}

export interface ScreenToReopen {
  pathname: string;
  params: Record<string, string>;
}

// Routes presented as sheets or modals in `app/_layout.tsx`, and New, which covers the screen: they sit over the open screen and are not one themselves.
const SHEETS = new Set([
  'connect', 'open', 'scan', 'pair', 'new', 'menu', 'sort-approvals', 'recent', 'machine/connect', 'settings/shortcut', 'hosts/add',
  'pane/[paneId]/permission', 'pane/[paneId]/new-panel',
]);
// Of those, the ones presented as a sheet over the screen under it (`presentation: 'formSheet'`): that screen steps back.
const FORM_SHEETS = new Set([
  'menu', 'sort-approvals', 'recent', 'share', 'snooze', 'machine/connect',
  'pane/[paneId]/permission', 'pane/[paneId]/new-panel',
]);
// Never replayed: the signed-out screen, the camera, a pairing prompt (its code works once) and the link router.
const NOT_REOPENED = new Set(['connect', 'scan', 'pair', 'open']);
const PANE_PATH = '/pane/[paneId]';

let remembered: { hostId: string; screens: ScreenToReopen[] } | null = null;

/** How many screens the stack holds, its root included and sheets left out. */
export function screenCount(root: NavigationState | undefined): number {
  return stackRoutes(root).filter(route => !SHEETS.has(route.name)).length;
}

/** A route that sits over a screen (a sheet or a modal) rather than being one. */
export function isOverlayRoute(name: string): boolean {
  return SHEETS.has(name);
}

/** Whether a sheet or modal route (New Session, a menu) is on top of the stack. */
export function overlayOnTop(root: NavigationState | undefined): boolean {
  return SHEETS.has(stackRoutes(root).at(-1)?.name ?? '');
}

/** The key of the screen a sheet is open over (it steps back behind the sheet), or null with no sheet on top. */
export function screenUnderSheet(root: NavigationState | undefined): string | null {
  const routes = stackRoutes(root);
  if (!FORM_SHEETS.has(routes.at(-1)?.name ?? '')) return null;
  return routes.findLast(route => !SHEETS.has(route.name))?.key ?? null;
}

/** Whether a screen or sheet in `before` is gone from `after`. */
export function closedAny(before: NavigationState | undefined, after: NavigationState | undefined): boolean {
  const open = new Set(stackRoutes(after).map(route => route.key));
  return stackRoutes(before).some(route => !open.has(route.key));
}

/** The screen on top of the stack, under any sheet, unless that is Home. */
export function topScreen(root: NavigationState | undefined): ScreenToReopen | null {
  const top = stackRoutes(root).findLast(route => !SHEETS.has(route.name));
  if (!top || top.name === 'index') return null;
  return screenOf(top);
}

/** The most screens an alert leaves under the one it opens: each is still running. */
const UNDER_ALERT = 4;

/** Whether the open screen nearest the top with `target`'s route shows the target too, or something else; undefined with no such screen. */
export function nearestIs(root: NavigationState | undefined, target: { pathname: string; params: object }): boolean | undefined {
  return nearestShows(stackRoutes(root).map(screenOf), target);
}

/** `nearestIs` for what opens a screen from outside a component: on the screens open now, as last noted. */
export function nearestOpenIs(target: { pathname: string; params: object }): boolean | undefined {
  return nearestShows(remembered?.screens ?? [], target);
}

function nearestShows(screens: ScreenToReopen[], target: { pathname: string; params: object }): boolean | undefined {
  const nearest = screens.findLast(screen => screen.pathname === target.pathname);
  return nearest && showsSame(nearest, target);
}

/** Whether two routes name the same Pane, Session or approval, on whichever tab. */
function showsSame(screen: ScreenToReopen, target: { pathname: string; params: object }): boolean {
  const wanted = stringParams(target.params);
  return screen.pathname === target.pathname && [...target.pathname.matchAll(/\[(\w+)\]/g)].every(([, id]) => screen.params[id] === wanted[id]);
}

/**
 * How an alert about this computer opens `target` when screens are open under the `/open` route, so that
 * Back returns to them: `over` them, or `there` when one of them is the target, since two copies of a chat
 * would each write its draft. Null starts from Home: with a sheet or another `/open` over them, with too many
 * screens, or with the target under another screen of its kind, where the router can't go back to it.
 */
export function openOverScreens(root: NavigationState | undefined, target: { pathname: string; params: object }): 'over' | 'there' | null {
  const routes = stackRoutes(root);
  const under = routes.slice(0, -1);
  if (routes.at(-1)?.name !== 'open' || under[0]?.name !== 'index' || under.length > UNDER_ALERT) return null;
  if (under.some(route => SHEETS.has(route.name) || FORM_SHEETS.has(route.name))) return null;
  if (!under.some(route => showsSame(screenOf(route), target))) return 'over';
  return nearestIs(root, target) ? 'there' : null;
}

/** Notes every screen and sheet over Home for the computer the app is on. Call it on every navigation change. */
export function rememberScreen(hostId: string, root: NavigationState | undefined): void {
  const screens = stackRoutes(root).filter(route => route.name !== 'index' && !NOT_REOPENED.has(route.name)).map(screenOf);
  remembered = screens.length > 0 ? { hostId, screens } : null;
}

/** The person is leaving the app: its next start opens on Home. */
export function forgetScreen(): void {
  remembered = null;
}

/**
 * The remembered screens and sheets, bottom first, once, when they are on this computer. A Pane
 * that is gone ends the list: its screen, its sheets and whatever was over them stay closed.
 */
export function takeScreensToReopen(hostId: string, paneExists: (paneId: string) => boolean): ScreenToReopen[] {
  const saved = remembered;
  remembered = null;
  if (!saved || saved.hostId !== hostId) return [];
  const gone = saved.screens.findIndex(screen => screen.pathname.startsWith(PANE_PATH) && !paneExists(screen.params.paneId ?? ''));
  return gone < 0 ? saved.screens : saved.screens.slice(0, gone);
}

function screenOf(route: NavigationState['routes'][number]): ScreenToReopen {
  return { pathname: `/${route.name.replace(/\/index$/, '')}`, params: stringParams(route.params) };
}

/** The flat stack's routes: Expo Router's root route holds them. */
function stackRoutes(state: NavigationState | undefined): NavigationState['routes'] {
  if (!state) return [];
  const focused = state.routes[state.index ?? state.routes.length - 1];
  return focused?.state ? stackRoutes(focused.state) : state.routes;
}

function stringParams(params: object | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(params ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}
