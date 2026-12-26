import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioLines, ExternalLink, Film } from 'lucide-react';
import type { LinkedDocument } from '../../../../shared/types/linkedDocument';
import { SHARED_BROWSER_PARTITION } from '../../../../shared/constants/browserPartitions';
import { guestColorSchemeScript } from './guestColorScheme';
import { Bone, Skeleton, SkeletonSwap, LoadingStatus } from '../ui/Skeleton';
import { cn } from '../../utils/cn';
import { formatBytes } from '../../../../shared/utils/formatBytes';
import { documentFileSize, documentFileType } from '../../../../shared/utils/documentFile';
import { FileCard, OpenWithSystemButton } from './FileCard';
import { PdfDocument } from './PdfDocument';
import { isPdfSentAsText, outdatedPdfLine } from './documentFiles';
import { useExpandId } from '../expand/expandContext';
import { useGuestEscape } from '../expand/guestEscape';
import { reportActionFailure } from '../../stores/errorStore';

/**
 * A page shown in a stack tab keeps Pane's scrollbars (D-70): the theme's own scrollbar tokens,
 * so they are dark in dark mode whatever the page itself styles.
 */
function scrollbarCss(): string {
  // Tokens can hold var(...) chains the page can't resolve, so read each as a real colour.
  const probe = document.createElement('div');
  document.body.appendChild(probe);
  const token = (name: string, fallback: string) => {
    probe.style.backgroundColor = fallback;
    probe.style.backgroundColor = `var(${name})`;
    return getComputedStyle(probe).backgroundColor || fallback;
  };
  const track = token('--color-scrollbar-track', 'transparent');
  const thumb = token('--color-scrollbar-thumb', 'rgb(110 118 129 / 0.5)');
  const hover = token('--color-scrollbar-thumb-hover', thumb);
  probe.remove();
  return `::-webkit-scrollbar{width:10px;height:10px;background:${track}}`
    + `::-webkit-scrollbar-track{background:${track}}`
    + `::-webkit-scrollbar-thumb{background:${thumb};border-radius:8px;border:2px solid transparent;background-clip:padding-box}`
    + `::-webkit-scrollbar-thumb:hover{background:${hover};background-clip:padding-box}`
    + `::-webkit-scrollbar-corner{background:${track}}`;
}

/**
 * A live page (an HTML document or the app's URL) in the stack. `partition`: the browser session it
 * loads in (an approval's page loads walled off in its own, D-680). `onGuestMessage`: what the page's
 * Pane preload reports (`ipc-message`), where its session gives it one. `onWebview`: the page's own
 * element, for a caller that drives its history.
 */
export function WebPage({ src, title, partition, onGuestMessage, onWebview }: { src: string; title: string; partition?: string; onGuestMessage?: (channel: string, args: unknown[]) => void; onWebview?: (webview: Electron.WebviewTag | null) => void }) {
  const ref = useRef<Electron.WebviewTag>(null);
  // Shown in an expandable region (an approval's page, T-161): Esc the page leaves alone collapses it.
  const [webview, setWebview] = useState<Electron.WebviewTag | null>(null);
  useGuestEscape(webview, useExpandId() ?? '');
  const attach = useCallback((element: Electron.WebviewTag | null) => {
    ref.current = element;
    setWebview(element);
    onWebview?.(element);
  }, [onWebview]);
  useEffect(() => {
    const webview = ref.current;
    if (!webview) return;
    let ready = false;
    let inserted: Promise<string | undefined> = Promise.resolve(undefined);
    // Replaces the page's scrollbar CSS with the current theme's, and gives the page Pane's light or
    // dark (D-163: a guest otherwise follows the Mac's): on load, and whenever Pane's theme changes.
    const apply = () => {
      if (!ready) return;
      const root = document.documentElement.classList;
      const scheme = root.contains('dark') || root.contains('oled') ? 'dark' : 'light';
      void webview.executeJavaScript(guestColorSchemeScript(scheme)).catch(() => undefined);
      const css = scrollbarCss();
      inserted = inserted.then(async (key) => {
        if (key) await webview.removeInsertedCSS(key).catch(() => undefined);
        return webview.insertCSS(css).catch(() => undefined);
      });
    };
    const onReady = () => { ready = true; inserted = Promise.resolve(undefined); apply(); };
    webview.addEventListener('dom-ready', onReady);
    // The theme is a class on the root element (light, dark, oled); focus classes change there too, so compare the theme only.
    const themeOf = () => ['light', 'dark', 'oled'].filter(name => document.documentElement.classList.contains(name)).join(' ');
    let theme = themeOf();
    const themeWatch = new MutationObserver(() => { const next = themeOf(); if (next !== theme) { theme = next; apply(); } });
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => { themeWatch.disconnect(); webview.removeEventListener('dom-ready', onReady); };
  }, [src]);
  const onMessage = useRef(onGuestMessage);
  onMessage.current = onGuestMessage;
  useEffect(() => {
    if (!webview) return;
    const listener = (event: Event) => {
      // SAFETY: only ipc-message events are listened for here.
      const { channel, args } = event as Electron.IpcMessageEvent;
      onMessage.current?.(channel, args);
    };
    webview.addEventListener('ipc-message', listener);
    return () => { webview.removeEventListener('ipc-message', listener); };
  }, [webview]);
  return (
    <webview
      ref={attach}
      src={src}
      title={title}
      partition={partition ?? SHARED_BROWSER_PARTITION}
      className="min-h-0 w-full min-w-0 flex-1 border-0"
      style={{ display: 'flex', width: '100%' }}
      data-testid="linked-webview"
      data-find-webview=""
    />
  );
}

/**
 * An image shown big (a to-do's screenshot, an approval's image): fitted to the space, centered on
 * a neutral backdrop; a click shows it at its actual size, scrolling, and another fits it again.
 */
export function FittedImage({ src, label, onOpen }: { src: string; label: string; onOpen?: (src: string) => void }) {
  const [actual, setActual] = useState(false);
  // In an approval, a click opens Pane's image viewer instead (D-680); elsewhere it switches size in place.
  const toggle = () => (onOpen ? onOpen(src) : setActual((current) => !current));
  return (
    <div className="relative min-h-0 flex-1 bg-surface-secondary" data-testid="linked-image-doc" data-fit={actual ? 'actual' : 'contain'}>
      {/* A div, not a <button>: at actual size it is the scroll box. */}
      <div
        role="button"
        tabIndex={0}
        onClick={toggle}
        onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); } }}
        aria-pressed={onOpen ? undefined : actual}
        aria-label={onOpen ? `Open ${label} full screen` : actual ? `Fit ${label} to the space` : `Show ${label} at actual size`}
        title={onOpen ? 'Open full screen' : actual ? 'Fit' : 'Actual size'}
        className={cn('absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive', actual ? 'cursor-zoom-out overflow-auto' : 'cursor-zoom-in overflow-hidden')}
      >
        {actual ? (
          <span className="grid min-h-full w-max min-w-full place-items-center p-4">
            <img src={src} alt={label} className="block max-w-none" draggable={false} />
          </span>
        ) : (
          <span className="flex h-full w-full items-center justify-center p-4">
            <img src={src} alt={label} className="block max-h-full max-w-full object-contain" draggable={false} />
          </span>
        )}
      </div>
    </div>
  );
}

/** Line widths (percent) of the text a document opens to; 0 is a blank line. */
const DOC_LINES = [38, 0, 92, 86, 71, 0, 88, 94, 63, 0, 45, 90, 82, 57, 0, 91, 76];

/** Why a document shows nothing, and a way to open it outside Pane. */
function DocumentNotice({ path, label, message }: { path: string; label: string; message: string }) {
  return (
    <div className="m-auto max-w-sm text-center text-[13px] text-text-secondary" role="status" data-testid="linked-doc-missing">
      <p>{message}</p>
      {/* oxlint-disable-next-line pane/no-file-url-open-external -- known dead end: main refuses file: URLs and has no IPC yet that opens a file with its own app; the refusal now shows */}
      <button type="button" onClick={() => void reportActionFailure('Could not open the file', window.electronAPI.openExternal(`file://${path}`))} className="mt-2 inline-flex items-center gap-1 text-text-tertiary hover:text-text-primary">
        Open {label} outside Pane <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/** "0:20", "4:05", "1:02:09": a player's length as its own controls show it. */
function formatDuration(seconds: number): string {
  const whole = Math.round(seconds);
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60), whole % 60];
  const pad = (value: number) => String(value).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/**
 * An audio or video file linked from a card or a to-do: at the top, under a header naming the file with its
 * format, length and size, then the player across the width. One that won't play here says so and opens outside Pane.
 */
function DocumentMedia({ doc, label }: { doc: Extract<LinkedDocument, { kind: 'media' }>; label: string }) {
  const [failed, setFailed] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  const [loop, setLoop] = useState(false);
  if (!doc.url || failed) {
    return <DocumentNotice path={doc.path} label={label} message={`${label} won't play here: Pane can't read this codec or file. Open it with a system app.`} />;
  }
  const audio = doc.mediaKind === 'audio';
  const Icon = audio ? AudioLines : Film;
  // From the file itself: the link's label may be a name like "Take 1".
  const name = doc.path.split(/[\\/]/u).pop() ?? '';
  const extension = name.includes('.') ? name.split('.').pop()?.toUpperCase() : undefined;
  const details = [extension ? `${extension} ${doc.mediaKind}` : audio ? 'Audio' : 'Video', duration !== null && formatDuration(duration), formatBytes(doc.size)].filter(Boolean).join(' · ');
  const player = {
    src: doc.url, controls: true, loop, preload: 'metadata', 'aria-label': label,
    onError: () => setFailed(true),
    onLoadedMetadata: (event: { currentTarget: HTMLMediaElement }) => {
      if (Number.isFinite(event.currentTarget.duration)) setDuration(event.currentTarget.duration);
    },
  };
  return (
    <div className="px-5 py-4" data-testid="linked-media-doc" data-media-kind={doc.mediaKind}>
      <div className="overflow-hidden rounded-xl border border-border-secondary bg-surface-secondary">
        <div className="flex items-center gap-3 px-4 pt-4">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-surface-tertiary text-text-secondary">
            <Icon className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-medium text-text-primary" title={label}>{label}</p>
            <p className="truncate text-[12.5px] text-text-tertiary" data-testid="linked-media-details">{details}</p>
          </div>
          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[12.5px] text-text-secondary">
            <input type="checkbox" checked={loop} onChange={(event) => setLoop(event.target.checked)} />Loop
          </label>
        </div>
        <div className="p-4">
          {/* Local media has no caption file to supply, so no empty track is made up. */}
          {audio
            ? <audio {...player} className="block w-full" />
            : <video {...player} className="block max-h-[70vh] w-full rounded-lg bg-surface-tertiary object-contain" />}
        </div>
      </div>
    </div>
  );
}

/** A file on this computer that Pane shows as a card: its type and size, and "Open with the system app". */
function LocalFileCard({ path, label, size, line }: { path: string; label: string; size?: number; line?: string }) {
  return <FileCard label={label} path={path} size={size} line={line}><OpenWithSystemButton path={path} /></FileCard>;
}

/**
 * A PDF on this computer, in Chromium's own viewer, streamed from `pane-media:` (as the file preview
 * embeds one). One the viewer can't show is a file card that opens with the system app.
 */
function LocalPdf({ doc, label }: { doc: Extract<LinkedDocument, { kind: 'pdf' }> & { url: string }; label: string }) {
  const [failed, setFailed] = useState(false);
  const card = <LocalFileCard path={doc.path} label={label} size={doc.size} line={`Pane can't show ${label} here. Open it with the system app.`} />;
  if (failed) return card;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="linked-pdf-doc">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border-secondary px-3 text-[12.5px] text-text-tertiary">
        <span className="min-w-0 flex-1 truncate">{documentFileType(doc.path).words} · {documentFileSize(doc.size)}</span>
        {/* oxlint-disable-next-line pane/no-file-url-open-external -- known dead end: main refuses file: URLs and has no IPC yet that opens a file with its own app; the refusal now shows */}
        <button type="button" onClick={() => void reportActionFailure('Could not open the file', window.electronAPI.openExternal(`file://${doc.path}`))} className="inline-flex shrink-0 items-center gap-1 text-text-secondary hover:text-text-primary" data-testid="autopilot-pdf-open">
          Open with the system app <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      <object data-find-empty="" data={doc.url} type="application/pdf" aria-label={label} onError={() => setFailed(true)} className="min-h-0 w-full flex-1">{card}</object>
    </div>
  );
}

/** A PDF or another file that isn't text, on this computer: the PDF in a viewer, anything else as a card that opens with the system app. */
export function LocalFileDocument({ doc, label }: { doc: Extract<LinkedDocument, { kind: 'pdf' | 'file' }>; label: string }) {
  if (doc.kind === 'pdf') {
    const { url, data } = doc;
    if (url) return <LocalPdf doc={{ ...doc, url }} label={label} />;
    // Not how this computer's own desktop is answered, but a PDF that came as bytes still shows.
    if (data) return <PdfDocument data={data} label={label} path={doc.path} size={doc.size} machine="this computer" />;
  }
  return <LocalFileCard path={doc.path} label={label} size={doc.size} />;
}

/**
 * A document tab: an HTML file renders as a page, an image fits the space, audio and video play, a PDF opens in a
 * viewer, and text shows as text. Any other file is a card, never its bytes as text.
 */
/**
 * `goneLine` replaces the missing-file message when the file isn't there at all (a to-do's attachment whose Pane
 * was archived, D-442): one line, and nothing to open outside.
 */
export function DocumentView({ path, label, goneLine, onOpenImage }: { path: string; label: string; goneLine?: string; onOpenImage?: (src: string) => void }) {
  const [content, setContent] = useState<LinkedDocument | null>(null);
  useEffect(() => {
    let live = true;
    setContent(null);
    void window.electronAPI.documents.readDoc(path)
      .then((result) => { if (live) setContent(result); })
      .catch((error: Error) => { if (live) setContent({ kind: 'missing', path, message: error.message }); });
    return () => { live = false; };
  }, [path]);

  // `readDocument` words a file that isn't there this way; too large or not allowed reads differently.
  if (content?.kind === 'missing' && goneLine && content.message.startsWith('There is no file at ')) {
    return <p className="m-auto max-w-sm text-center text-[13px] text-text-secondary" role="status" data-testid="linked-doc-gone">{goneLine}</p>;
  }
  if (content?.kind === 'missing') return <DocumentNotice path={content.path} label={label} message={content.message} />;
  if (content?.kind === 'media') return <DocumentMedia key={content.path} doc={content} label={label} />;
  if (content?.kind === 'pdf' || content?.kind === 'file') return <LocalFileDocument key={content.path} doc={content} label={label} />;
  if (content?.kind === 'text' && isPdfSentAsText(content.text)) {
    return <LocalFileCard path={content.path} label={label} line={outdatedPdfLine(label, 'this computer')} />;
  }
  return (
    <SkeletonSwap loading={!content} skeleton={
      <>
        <LoadingStatus label={`Opening ${label}`} />
        <Skeleton className="min-h-0 flex-1 px-5 py-4">
          {DOC_LINES.map((width, index) => (
            <div key={index} className="flex h-[20.3px] items-center">{width > 0 && <Bone className="h-2.5" style={{ width: `${width}%` }} />}</div>
          ))}
        </Skeleton>
      </>
    }>
      {content?.kind === 'html' ? <WebPage src={content.url} title={label} /> : content?.kind === 'image' ? (
        <FittedImage src={content.dataUrl} label={label} onOpen={onOpenImage} />
      ) : content?.kind === 'text' && (
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words px-5 py-4 font-mono text-[12.5px] leading-relaxed text-text-primary" data-testid="linked-text-doc">
          {content.text}
        </pre>
      )}
    </SkeletonSwap>
  );
}
