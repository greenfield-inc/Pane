import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Globe, type LucideIcon } from 'lucide-react';
import type { LinkedPageRead } from '../../../../shared/types/approvalPage';
import type { NotifyItem } from '../../../../shared/types/notify';
import { cn } from '../../utils/cn';
import { WebPage } from '../documents/DocumentView';
import { FIND_SKIP_ATTRIBUTE } from '../find/surfaceFind';
import { Bone, LoadingStatus, Skeleton } from '../ui/Skeleton';
import { ApprovalPageFrame, pageSafetyWords, walledOffHere } from './ApprovalPageFrame';
import type { WebState } from './cardWebPages';
import { EMPTY_TRAIL, linkName, PageTrailContext, pageTrailReducer, readLinkedPage, type PageStep } from './pageTrail';

export const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };

/**
 * An approval's page (its Explainer or a linked file) under a bar naming it. A link clicked in the
 * page opens in the same place, with Back and Forward in the bar once there is somewhere to go
 * (pageTrail.ts).
 */
export function ApprovalPageArea({ item, label, icon: Icon, machine, testIds, children }: {
  item: NotifyItem;
  label: string;
  icon: LucideIcon;
  /** The computer the approval is from, when it isn't this one. */
  machine: string | undefined;
  testIds: { area: string; label?: string; machine: string };
  children: ReactNode;
}) {
  const [trail, dispatch] = useReducer(pageTrailReducer, EMPTY_TRAIL);
  const [webview, setWebview] = useState<Electron.WebviewTag | null>(null);
  const [web, setWeb] = useState<WebState | null>(null);
  /** Linked pages the holding machine wouldn't open, by step: their bar says nothing of how a page runs. */
  const [refused, setRefused] = useState<readonly number[]>([]);
  const step = trail.at === 0 ? undefined : trail.steps[trail.at - 1];
  const shownWeb = step?.kind === 'web' ? web ?? { title: '', host: hostOf(step.url), canGoBack: false, canGoForward: false } : undefined;
  // Clicks inside the web page are part of the same Back and Forward.
  const back = () => (shownWeb?.canGoBack ? webview?.goBack() : dispatch({ type: 'back' }));
  const forward = () => (shownWeb?.canGoForward ? webview?.goForward() : dispatch({ type: 'forward' }));
  const canGoForward = trail.at < trail.steps.length || shownWeb?.canGoForward === true;
  const name = !step ? label : step.kind === 'page' ? linkName(step.href) : shownWeb ? shownWeb.title || shownWeb.host : 'Link not opened';
  const ShownIcon = shownWeb ? Globe : Icon;
  return (
    <PageFrame testId={testIds.area} bar={<>
      {trail.steps.length > 0 && <HistoryButtons canGoBack={step !== undefined} canGoForward={canGoForward} onBack={back} onForward={forward} />}
      <ShownIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate font-medium text-text-secondary" data-testid={testIds.label ?? 'approval-page-name'}>{name}</span>
      {shownWeb
        ? shownWeb.title && <span className="min-w-0 shrink truncate" data-testid="approval-page-host">· {shownWeb.host}</span>
        : step?.kind !== 'refused' && !(step && refused.includes(step.id)) && <>
          {machine && <span className="min-w-0 shrink truncate" data-testid={testIds.machine}>· on {machine}</span>}
          <span className="shrink-0">· {pageSafetyWords()}</span>
        </>}
    </>}>
      <Layer place={0} shown={trail.at === 0} dispatch={dispatch}>{children}</Layer>
      {trail.steps.map((entry, index) => (
        <Layer key={entry.id} place={index + 1} shown={trail.at === index + 1} dispatch={dispatch}>
          {entry.kind === 'page' ? <LinkedPage item={item} step={entry} machine={machine ?? 'this computer'} onRefused={() => setRefused((ids) => [...ids, entry.id])} />
            : entry.kind === 'web' ? <LinkedWebPage url={entry.url} shown={trail.at === index + 1} onWebview={setWebview} onState={setWeb} />
              : <Refused message={entry.message} />}
        </Layer>
      ))}
    </PageFrame>
  );
}

/** A page's frame in the card: the bar naming it, and the page under it. */
export function PageFrame({ testId, bar, children }: { testId: string; bar: ReactNode; children: ReactNode }) {
  return (
    <div className="absolute inset-0 flex flex-col p-3" data-testid={testId}>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border-secondary">
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border-secondary bg-surface-tertiary px-3 text-[12.5px] text-text-tertiary">{bar}</div>
        <div className="relative min-h-0 flex-1">{children}</div>
      </div>
    </div>
  );
}

export function HistoryButtons({ canGoBack, canGoForward, onBack, onForward }: { canGoBack: boolean; canGoForward: boolean; onBack: () => void; onForward: () => void }) {
  return (
    <span className="-ml-1 flex shrink-0 items-center gap-1">
      <HistoryButton label="Back" icon={ArrowLeft} disabled={!canGoBack} onClick={onBack} />
      <HistoryButton label="Forward" icon={ArrowRight} disabled={!canGoForward} onClick={onForward} />
    </span>
  );
}

/** Pane's browser tab's own Back and Forward buttons. */
function HistoryButton({ label, icon: Icon, disabled, onClick }: { label: string; icon: LucideIcon; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={label} aria-label={label} data-testid={`approval-page-${label.toLowerCase()}`}
      className={cn('rounded p-1 transition-colors enabled:hover:bg-surface-hover', disabled && 'cursor-not-allowed opacity-30')}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
}

/** One page of the area. Left by a link or by Back, it stays loaded at its size, out of sight and out of reach. */
function Layer({ place, shown, dispatch, children }: { place: number; shown: boolean; dispatch: React.Dispatch<Parameters<typeof pageTrailReducer>[1]>; children: ReactNode }) {
  const layer = useMemo(() => ({ open: (step: PageStep) => dispatch({ type: 'open', from: place, step }) }), [dispatch, place]);
  return (
    <div className={cn('absolute inset-0 flex flex-col', !shown && 'invisible')} inert={!shown} data-testid="approval-page-layer" {...(shown ? {} : { [FIND_SKIP_ATTRIBUTE]: '' })}>
      <PageTrailContext.Provider value={layer}>{children}</PageTrailContext.Provider>
    </div>
  );
}

function Refused({ message }: { message: string }) {
  return <p className="m-auto max-w-sm px-6 text-center text-[13px] text-text-secondary" role="status" data-testid="approval-page-refused">{message}</p>;
}

/** Another local page, read from the machine that holds the approval and walled off as the first one is. */
function LinkedPage({ item, step, machine, onRefused }: { item: NotifyItem; step: Extract<PageStep, { kind: 'page' }>; machine: string; onRefused: () => void }) {
  const [read, setRead] = useState<LinkedPageRead | null>(null);
  const { id, machineId } = item;
  const reportRefused = useRef(onRefused);
  reportRefused.current = onRefused;
  useEffect(() => {
    let live = true;
    // The web app can't wall a page off, so it follows no link to another one.
    const reading = walledOffHere() ? readLinkedPage({ id, machineId }, step, machine) : Promise.resolve<LinkedPageRead>({ kind: 'refused', message: 'Links to other pages open only in the Pane desktop app.' });
    void reading.then((result) => {
      if (!live) return;
      setRead(result);
      if (result.kind === 'refused') reportRefused.current();
    });
    return () => { live = false; };
  }, [id, machineId, step, machine]);
  const name = linkName(step.href);
  if (!read) {
    return (
      <>
        <LoadingStatus label={`Opening ${name}`} />
        <Skeleton className="flex min-h-0 w-full flex-1 flex-col gap-3 bg-surface-primary p-6">
          <Bone className="mb-2 h-6 w-1/2" />
          <Bone className="h-3.5 w-full" /><Bone className="h-3.5 w-11/12" /><Bone className="h-3.5 w-3/5" />
        </Skeleton>
      </>
    );
  }
  if (read.kind === 'refused') return <Refused message={read.message} />;
  const hash = new URL(step.href, 'file:///').hash;
  return <ApprovalPageFrame item={item} html={read.html} title={name} tabKey={LINKED_TAB_KEY} tabLabel={name} source={step.source} testId="approval-linked-page" linked={{ path: read.path, hash }} />;
}

/** No tab of the approval's: a picture clicked in a linked page opens after the approval's own. */
const LINKED_TAB_KEY = 'linked-page';

/** A web page, in the in-app browser's session as an approval's own web links are: nothing of the walled page's reaches it. */
function LinkedWebPage({ url, shown, onWebview, onState }: { url: string; shown: boolean; onWebview: (webview: Electron.WebviewTag | null) => void; onState: (state: WebState | null) => void }) {
  const [webview, setWebview] = useState<Electron.WebviewTag | null>(null);
  const attach = useCallback((element: Electron.WebviewTag | null) => {
    setWebview(element);
    onWebview(element);
  }, [onWebview]);
  useWebState(webview, shown, onState);
  return <WebPage src={url} title={hostOf(url)} onWebview={attach} />;
}

/** Tells `onState` what the browser says of a web page as it changes, and mutes the page while it isn't shown. */
export function useWebState(webview: Electron.WebviewTag | null, shown: boolean, onState: (state: WebState | null) => void): void {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!webview) return;
    const note = () => onState({ title: webview.getTitle(), host: hostOf(webview.getURL()), canGoBack: webview.canGoBack(), canGoForward: webview.canGoForward() });
    const onReady = () => { setReady(true); note(); };
    webview.addEventListener('dom-ready', onReady);
    webview.addEventListener('did-navigate', note);
    webview.addEventListener('did-navigate-in-page', note);
    webview.addEventListener('page-title-updated', note);
    return () => {
      webview.removeEventListener('dom-ready', onReady);
      webview.removeEventListener('did-navigate', note);
      webview.removeEventListener('did-navigate-in-page', note);
      webview.removeEventListener('page-title-updated', note);
      onState(null);
    };
  }, [webview, onState]);
  // A video left playing isn't heard behind what the person went to.
  useEffect(() => { if (ready) webview?.setAudioMuted(!shown); }, [webview, ready, shown]);
}
