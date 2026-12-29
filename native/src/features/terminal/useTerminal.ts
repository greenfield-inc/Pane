import { useIsFocused } from 'expo-router';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { WebViewMessageEvent } from 'react-native-webview';

import { CONNECTION_GRACE_MS } from '@shared/remoteClient';
import type { MissionControlSnapshotResult } from '@shared/types/missionControl';
import { SCREEN_ANNOUNCE_MS } from '@shared/types/terminalSize';

import { isReadOnlyProfile } from '@/auth/access';
import { invokeChannel, useDaemon, useDaemonEvent, useReadOnlyHost } from '@/daemon';
import { useDisplayPreferences, useTheme } from '@/theme';
import type { WebView } from '@/ui/WebView';

import { connectionMark, perfMark } from '../perf/perfMarks';

import { parsePageEvent, type TerminalCommand } from './bridge';
import { HeldOutput, HOLD_MAX_MS } from './heldOutput';
import { TerminalSession, type SizeOwner, type TerminalSize } from './terminalSession';
import { keepScreen, keptScreen as keptScreenOf } from './keptScreens';
import { lastTerminalSize, rememberTerminalSize } from './terminalSize';

/** Keyboard and rotation animations resize the view every frame; tell the PTY once it settles. */
const RESIZE_SETTLE_MS = 150;
/** A watched terminal's owner may resize it at any time, and a host from before `terminal:size` doesn't say so. */
const OWNER_SIZE_CHECK_MS = 10_000;
/** After a fold or a turn reaches the computer, how long the screen stays covered for its redraw. */
const REDRAW_WAIT_MS = 400;
/** The computer says an agent is ready when it first draws, or after 10 s regardless. */
const AGENT_READY_LIMIT_MS = 12_000;

/** `stopped`: not running on the host, and this phone only watches, so it can't start it. */
export type TerminalStatus = 'loading' | 'ready' | 'error' | 'stopped';

/**
 * Connects one terminal panel to the xterm WebView. Render the WebView with
 * `key={panelId}` so switching tabs starts a fresh terminal. `onHostLink` gets the address of a
 * page on the computer the person tapped.
 */
export function useTerminal(panelId: string, sessionId: string, onHostLink: (url: string) => void) {
  const { client, connection, profile } = useDaemon();
  const readOnly = useReadOnlyHost();
  // The rows this terminal showed last time it was open, painted until its screen is read again.
  const [keptScreen] = useState(() => keptScreenOf(profile.id, panelId));
  // Set when this screen starts the panel: its agent is launching until the computer says it's ready.
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [agentReady, setAgentReady] = useState(false);
  const theme = useTheme();
  const webView = useRef<WebView>(null);
  const [status, setStatus] = useState<TerminalStatus>('loading');
  const [error, setError] = useState<unknown>(null);
  // Whether the page shows a screen from the host, which stays up while it reloads.
  const [hasContent, setHasContent] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  // Read by the page's messages: a screen scrolled back is not kept, since a revisit opens at the bottom.
  const scrolledBack = useRef(false);
  const [screenText, setScreenText] = useState('');
  // A fold or a turn narrows or widens the view, and the old screen shows cut off until the computer
  // redraws: covered from the first change until output follows the settled size, or REDRAW_WAIT_MS passes.
  const [refitting, setRefitting] = useState(false);
  const awaitingRedraw = useRef(false);
  // Starts from the size the last page measured, so the screen is read while this page loads.
  const [size, setSize] = useState<TerminalSize | null>(lastTerminalSize);
  // The page can take commands; until then a screen read waits here, and output after it waits in `pending`.
  const pageReady = useRef(false);
  const pageLoads = useRef(0);
  // The last restore found the tab not running, with nothing this phone may start.
  const notRunning = useRef(false);
  // While another screen sets the terminal's size, or this phone only watches: the size to draw at.
  const ownerSize = useRef<TerminalSize | null>(null);
  const [sizeOwner, setSizeOwner] = useState<SizeOwner | null>(null);
  const pendingScreen = useRef<string | null>(null);
  // Points of the page a native notice covers at the bottom, sent again when the page reloads.
  const bottomInset = useRef(0);

  // Output arrives in bursts of small events; hand it to xterm once per frame (heldOutput.ts).
  const pending = useRef<HeldOutput | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectionWait = useRef<Promise<void> | null>(null);
  const frame = useRef<number | null>(null);
  // Covered by a sheet or a screen over it: output is acked as it arrives but
  // drawn at most once a second, and at once when back in view, so a covered terminal barely repaints.
  const focused = useIsFocused();
  const covered = !focused;
  const coveredNow = useRef(covered);

  const send = (command: TerminalCommand) => {
    if (!pageReady.current) return;
    webView.current?.injectJavaScript(`window.paneTerminal.receive(${JSON.stringify(command)});true;`);
  };
  const flush = () => {
    frame.current = null;
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    if (!pending.current?.waiting || !pageReady.current) return;
    send({ type: 'write', data: pending.current.take() });
    if (awaitingRedraw.current) {
      awaitingRedraw.current = false;
      setRefitting(false);
    }
  };

  /** Draws a screen read from the host: the terminal now matches the computer. */
  const showScreen = (data: string) => {
    send(ownerSize.current ? { type: 'grid', cols: ownerSize.current.cols, rows: ownerSize.current.rows } : { type: 'fit' });
    send({ type: 'reset', data });
    // A screen read after a return, open or switch.
    connectionMark('terminal-screen', { repeat: true });
    perfMark('terminal', 'screen', { repeat: true });
    setHasContent(true);
    setStatus(notRunning.current ? 'stopped' : 'ready');
    setError(null);
  };

  /** The terminal's size on its computer; null when it isn't running or the computer didn't answer. */
  const readOwnerSize = async (): Promise<TerminalSize | null> => {
    const answer = await invokeChannel<MissionControlSnapshotResult>(client, 'mission-control:snapshots', [{ panelIds: [panelId], maxLines: 1 }]).catch(() => null);
    const found = answer?.snapshots.find(snapshot => snapshot.panelId === panelId);
    return found?.cols && found.rows ? { cols: found.cols, rows: found.rows } : null;
  };

  const [session] = useState(() => new TerminalSession({
    invoke: (channel, args) => client.invoke(channel, args),
    panelId,
    sessionId,
    viewerId: `pane-native-${Math.random().toString(36).slice(2)}`,
    sink: {
      reset: data => {
        // Output buffered for the old screen is replaced, but the host still needs its ack.
        pending.current?.discard();
        notRunning.current = false;
        if (pageReady.current) showScreen(data);
        else pendingScreen.current = data;
      },
      write: data => {
        pending.current ??= new HeldOutput(units => session.ack(units));
        if (pending.current.add(data, coveredNow.current, Date.now())) frame.current ??= requestAnimationFrame(flush);
        else holdTimer.current ??= setTimeout(flush, HOLD_MAX_MS);
      },
    },
    // The output only lines up at the owner's size, which a phone that only watches never changes.
    // A host that returns the snapshot's grid says it below; only an older one needs this lookup.
    beforeSnapshot: async () => {
      if (isReadOnlyProfile(profile) && !session.announcesSizes) ownerSize.current = await readOwnerSize() ?? ownerSize.current;
    },
    onSnapshotGrid: grid => {
      if (isReadOnlyProfile(profile)) ownerSize.current = grid;
    },
    onSizeOwner: owner => {
      ownerSize.current = owner;
      setSizeOwner(owner);
    },
    onStart: () => setStartedAt(Date.now()),
    onNotRunning: () => {
      notRunning.current = true;
      setStartedAt(null);
      setStatus('stopped');
    },
    onError: cause => {
      // A restore cut short by a reconnect is retried once the connection is back.
      if (client.getState().status !== 'connected') return;
      setError(cause);
      setStatus('error');
    },
  }));

  useDaemonEvent('terminal:output', event => {
    session.receiveOutput(event.args[0]);
    // Someone started the tab on its computer: read its screen.
    if (notRunning.current && (event.args[0] as { panelId?: unknown } | undefined)?.panelId === panelId) {
      notRunning.current = false;
      if (size) void session.restore(size);
    }
  });
  useDaemonEvent('terminal:size', event => session.receiveSize(event.args[0]));
  useDaemonEvent('terminal:cliReady', event => {
    if ((event.args[0] as { panelId?: unknown } | undefined)?.panelId !== panelId) return;
    perfMark('terminal', 'agent-ready');
    setAgentReady(true);
  });
  useEffect(() => {
    if (startedAt === null) return undefined;
    const timer = setTimeout(() => setAgentReady(true), AGENT_READY_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [startedAt]);

  // Uncovered: what arrived meanwhile is drawn on the next frame.
  useEffect(() => {
    coveredNow.current = covered;
    if (!covered && pending.current?.waiting) frame.current ??= requestAnimationFrame(flush);
  }, [covered]);

  const restore = useEffectEvent(() => {
    if (size) void session.restore(size);
  });

  useEffect(() => client.onRestore(async signal => {
    if (signal.aborted || !size) return;
    if (!isReadOnlyProfile(profile)) {
      await session.restore(size);
      return;
    }
    // The owner's size can only be read once connected. A screen not drawn yet restores there anyway (below).
    if (session.isLive) void client.whenConnected(CONNECTION_GRACE_MS).then(() => session.restore(size), () => undefined);
  }, 'terminal'), [client, profile, session, size]);

  // Restore once the page has measured itself. A connection that comes back, after a drop or a
  // return to the app, restores through the listener above: the event stream does not replay
  // output missed while away, so the screen is read again once it is open, and only then.
  // A screen opened during another restore (a tab switch right after a return) missed those
  // listeners, so it restores when the connection turns live and it still shows nothing.
  const measured = size !== null;
  useEffect(() => {
    if (!measured) return undefined;
    let status = client.getState().status;
    if (status === 'connected') restore();
    return client.onStatus(state => {
      if (state.status === 'connected' && status !== 'connected' && !session.isLive) restore();
      status = state.status;
    });
  }, [measured, client, session]);

  useEffect(() => {
    const keepAlive = setInterval(() => session.keepAlive(), SCREEN_ANNOUNCE_MS);
    // Only a real trip to the background detaches. Notification Center, Face ID and permission
    // prompts pass through 'inactive' and leave the screen live. The client reconnects on return,
    // and its restore listener reads the screen again.
    const appState = AppState.addEventListener('change', state => {
      if (state === 'background') session.detach();
    });
    return () => {
      clearInterval(keepAlive);
      appState.remove();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      if (holdTimer.current !== null) clearTimeout(holdTimer.current);
      session.detach();
    };
  }, [session]);

  const checkOwnerSize = useEffectEvent(async () => {
    if (session.announcesSizes) return;
    const shown = ownerSize.current;
    const now = await readOwnerSize();
    if (now && size && session.isLive && (now.cols !== shown?.cols || now.rows !== shown.rows)) await session.restore(size);
  });
  const watching = readOnly && status === 'ready' && connection.status === 'connected';
  useEffect(() => {
    if (!watching) return undefined;
    const timer = setInterval(() => void checkOwnerSize(), OWNER_SIZE_CHECK_MS);
    return () => clearInterval(timer);
  }, [watching]);

  // Settle resizes before telling the host.
  useEffect(() => {
    if (!size || status !== 'ready') return;
    const timer = setTimeout(() => {
      session.resize(size);
      // A fold or a turn changes the space every terminal gets, so the next one opens at this size.
      rememberTerminalSize(size);
      awaitingRedraw.current = true;
    }, RESIZE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [session, size, status]);
  useEffect(() => {
    if (!refitting) return undefined;
    // A shell at its prompt doesn't redraw; uncover once the redraw had its time.
    const timer = setTimeout(() => {
      awaitingRedraw.current = false;
      setRefitting(false);
    }, RESIZE_SETTLE_MS + REDRAW_WAIT_MS);
    return () => clearTimeout(timer);
  }, [refitting, size]);

  // Settings › Display › Terminal font size: a change refits the page, which resizes the PTY once it settles.
  const fontSize = useDisplayPreferences(state => state.terminalFontSize);
  const themeCommand: TerminalCommand = { type: 'theme', theme: theme.terminal, fontSize };
  const themeJson = JSON.stringify(themeCommand);
  useEffect(() => {
    webView.current?.injectJavaScript(`window.paneTerminal&&window.paneTerminal.receive(${themeJson});true;`);
  }, [themeJson]);

  const onMessage = (event: WebViewMessageEvent) => {
    const message = parsePageEvent(event.nativeEvent.data);
    if (!message) return;
    switch (message.type) {
      case 'ready': {
        pageReady.current = true;
        send(themeCommand);
        if (bottomInset.current > 0) send({ type: 'inset', bottom: bottomInset.current });
        const next = { cols: message.cols, rows: message.rows };
        rememberTerminalSize(next);
        if (++pageLoads.current > 1) {
          pending.current?.pageReloaded();
          // A page that loads again (after iOS reclaimed it) starts blank.
          pendingScreen.current = null;
          setHasContent(false);
          if (size && connection.status === 'connected') {
            setStatus('loading');
            void session.restore(next);
          }
        } else if (pendingScreen.current !== null) {
          // The screen was read while this page loaded; output after it follows.
          showScreen(pendingScreen.current);
          pendingScreen.current = null;
          flush();
        }
        setSize(next);
        break;
      }
      case 'resize':
        setSize(current => current?.cols === message.cols && current.rows === message.rows
          ? current
          : { cols: message.cols, rows: message.rows });
        break;
      case 'input':
        // The page only generates input: replies to the agent's terminal queries and
        // scroll reports. One that cannot be sent while reconnecting is dropped; a
        // broken connection shows in the header, not over the terminal.
        // A phone that only watches sends nothing: the computer's own screens answer the agent.
        if (!readOnly) void session.sendInput(message.data).catch(() => undefined);
        break;
      case 'written':
        if (pending.current) pending.current.drawn(message.units);
        else session.ack(message.units);
        break;
      case 'scrolled':
        setAtBottom(message.atBottom);
        scrolledBack.current = !message.atBottom;
        if (scrolledBack.current) keepScreen(profile.id, panelId, null);
        break;
      case 'screen':
        setScreenText(message.text);
        keepScreen(profile.id, panelId, scrolledBack.current ? null : message.text);
        break;
      case 'link':
        onHostLink(message.url);
        break;
    }
  };

  return {
    webView,
    onMessage,
    /** iOS may reclaim the page's process under memory pressure; load it again. */
    reload: () => {
      session.detach();
      pageReady.current = false;
      webView.current?.reload();
    },
    status,
    hasContent,
    /** The view's width changed and the computer hasn't redrawn yet. */
    refitting,
    /** The view's width changed: cover the screen until the computer redraws it at the new size. */
    coverRefit: () => {
      if (!hasContent) return;
      awaitingRedraw.current = false;
      setRefitting(true);
    },
    keptScreen,
    /** This screen started an agent's panel and the agent hasn't drawn yet (up to 12 s). */
    agentStarting: startedAt !== null && !agentReady,
    error,
    atBottom,
    screenText,
    rows: size?.rows ?? 0,
    retry: () => {
      setStatus('loading');
      if (size) void session.restore(size);
    },
    // Typed while the connection comes back: wait for it, up to the grace window, then send once.
    // Keys typed meanwhile share one wait, so they all go out in order or none do.
    sendInput: (data: string) => {
      session.claimSize(size ?? undefined);
      const wait = connectionWait.current ??= client.whenConnected(CONNECTION_GRACE_MS).finally(() => { connectionWait.current = null; });
      return wait.then(() => session.sendInput(data));
    },
    /** The screen that sets the terminal's size while it isn't this phone. */
    sizeOwner,
    /** Fits the terminal to this phone again; nothing to do while it already does. */
    // With the page's latest size: a tap right after a turn mustn't claim the size from before it.
    fitToPhone: () => session.claimSize(size ?? undefined),
    /** Clears the scrollback on the host, then redraws the screen from the host's copy. */
    clearScrollback: async () => {
      await invokeChannel(client, 'terminal:clearScrollback', [panelId]);
      if (size) await session.restore(size);
    },
    /** Opens the page on the computer whose address is at this point of the terminal, if one is. */
    tap: (x: number, y: number) => send({ type: 'tap', x, y }),
    scrollLines: (lines: number) => send({ type: 'scroll', lines }),
    /** A native notice covers `bottom` points of the terminal's foot; another screen's grid pans past it. */
    setBottomInset: (bottom: number) => {
      if (bottomInset.current === bottom) return;
      bottomInset.current = bottom;
      send({ type: 'inset', bottom });
    },
    /** Moves the view over another screen's grid. */
    pan: (dx: number, dy: number) => send({ type: 'pan', dx, dy }),
    scrollToBottom: () => send({ type: 'scrollToBottom' }),
  };
}
