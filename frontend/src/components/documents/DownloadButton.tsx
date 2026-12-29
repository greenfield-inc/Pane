import { Download, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { hasFileProtocol } from '../../../../shared/utils/browserUrl';
import { DOCUMENT_BYTES_LIMIT, documentFileName } from '../../../../shared/utils/documentFile';
import { usePausableDismiss } from '../../hooks/usePausableDismiss';
import type { FileBytesSource } from './useFileSave';
import { downloadBytes, downloadFile, fileFromBase64 } from './documentFiles';

function DownloadError({ message, dismiss }: { message: string; dismiss: () => void }) {
  const handlers = usePausableDismiss(dismiss, 6000);
  return createPortal(
    <div role="alert" {...handlers} className="pane-glass fixed bottom-4 left-1/2 z-50 max-w-[90vw] -translate-x-1/2 break-words px-3 py-2 text-sm text-text-primary">
      {message}
    </div>, document.body,
  );
}

/** Fetch on every click so saving again picks up edits on the host. */
export function DownloadButton({ path, read }: { path: string; read: FileBytesSource }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const name = documentFileName(path);
  if (!name) return null;
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const reply = await read();
      if (reply === undefined) {
        setError(name + ' exceeds the ' + DOCUMENT_BYTES_LIMIT / 1024 / 1024 + ' MiB download limit.');
        return;
      }
      downloadFile(fileFromBase64(reply, name, 'application/octet-stream'));
    } catch {
      setError('Could not download ' + name + '. Check the file and the host connection.');
    } finally {
      setBusy(false);
    }
  };
  return <>
    <button type="button" aria-label={'Download ' + name} title={'Download ' + name} disabled={busy}
      className="needs-full-access inline-flex h-7 w-7 shrink-0 items-center justify-center self-center rounded text-text-secondary enabled:hover:bg-surface-hover enabled:hover:text-text-primary disabled:opacity-50"
      onClick={() => void save()}>
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
    </button>
    {error && <DownloadError message={error} dismiss={() => setError('')} />}
  </>;
}

export function WorktreeDownload({ sessionId, filePath }: { sessionId: string; filePath: string }) {
  return <DownloadButton path={filePath} read={() => window.electronAPI.invoke('file:download', { sessionId, filePath }).then(downloadBytes)} />;
}

export function BrowserDownload({ panelId, url, read }: { panelId: string; url?: string; read?: (url: string) => Promise<string | undefined> }) {
  if (!url || !hasFileProtocol(url)) return null;
  let path: string;
  try { path = decodeURIComponent(new URL(url).pathname); } catch { return null; }
  return <DownloadButton path={path} read={() => read ? read(url) : window.electronAPI.invoke('panels:read-browser-file', panelId, url).then(downloadBytes)} />;
}
