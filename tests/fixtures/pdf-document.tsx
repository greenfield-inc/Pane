import { createRoot, type Root } from 'react-dom/client';
import { FileCard, OpenWithSystemButton, RemoteFileCard } from '../../frontend/src/components/documents/FileCard';
import { PdfDocument } from '../../frontend/src/components/documents/PdfDocument';
import { bytesToBase64 } from '../../shared/utils/base64';
import { tinyPdf } from './tinyPdf';
import '../../frontend/src/index.css';

// The PDF viewer (?view=pdf: a real two-page PDF; ?view=bad: bytes pdf.js can't read) and the file
// cards (?view=cards), as the phone web app and another machine's document show them.
// ?theme=dark shows them dark; ?share=1 gives the browser a share sheet that takes files.
// Every download lands in window.qaDownloads, every share in window.qaShares.
// Vite can evaluate this module twice (a hot update after it prepares pdf.js): one listener and one
// root however often it runs, so a download is counted once.
declare global { interface Window { qaDownloads: string[]; qaShares: string[]; qaRoot?: Root; qaListening?: boolean } }
window.qaDownloads = [];
window.qaShares = [];

const params = new URLSearchParams(location.search);
document.documentElement.classList.add(...(params.get('theme') === 'dark' ? ['dark'] : ['light', 'light-rounded']));
if (params.has('share')) {
  Object.assign(navigator, {
    canShare: (data: { files?: File[] }) => Boolean(data.files?.length),
    share: async (data: { files?: File[] }) => { window.qaShares.push(...(data.files ?? []).map((file) => `${file.name} ${file.type} ${file.size}`)); },
  });
}
// A click on a download link is recorded, not followed.
if (!window.qaListening) document.addEventListener('click', (event) => {
  const link = event.target instanceof HTMLAnchorElement ? event.target : null;
  if (!link?.download) return;
  event.preventDefault();
  window.qaDownloads.push(link.download);
});
window.qaListening = true;

const MIB = 1024 * 1024;
const machine = 'Parsas-MacBook-Pro';
Object.assign(window, { electronAPI: { openExternal: async () => ({ success: true }) } });

function Fixture() {
  const view = params.get('view');
  if (view === 'cards') {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <RemoteFileCard label="The build" path="/work/out/build-2026-12-05.zip" size={3 * MIB} machine={machine} read={async () => bytesToBase64(Uint8Array.from([80, 75, 3, 4]))} />
        <RemoteFileCard label="report.zip" path="/work/out/report.zip" size={14 * MIB} machine={machine} read={async () => undefined} />
        <RemoteFileCard label="Budget for the quarter, with every line item" path="/work/out/budget.xlsx" size={220 * 1024} machine={machine} read={async () => { throw new Error('offline'); }} />
        <FileCard label="notes.docx" path="/work/notes.docx" size={48 * 1024}><OpenWithSystemButton path="/work/notes.docx" /></FileCard>
      </div>
    );
  }
  const data = view === 'bad' ? bytesToBase64(Uint8Array.from('%PDF-1.4 not a real file', (character) => character.charCodeAt(0))) : bytesToBase64(tinyPdf(['First page', 'Second page']));
  return <PdfDocument data={data} label="Q3 report" path="/work/out/q3-report.pdf" size={data.length} machine={machine} />;
}

(window.qaRoot ??= createRoot(document.getElementById('root')!)).render(
  <div className="flex h-screen flex-col bg-surface-primary text-text-primary"><Fixture /></div>,
);
