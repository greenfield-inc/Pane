import { createRoot, type Root } from 'react-dom/client';
import { FileCard, OpenWithSystemButton, RemoteFileCard } from '../../frontend/src/components/autopilot/FileCard';
import { PdfDocument } from '../../frontend/src/components/autopilot/PdfDocument';
import { bytesToBase64 } from '../../shared/utils/base64';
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

/** A valid PDF written by hand: one Letter page per entry, each a heading, a line of text and a rule. */
function tinyPdf(pages: string[]): Uint8Array {
  const objects: string[] = [];
  const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(' ');
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  pages.forEach((title, index) => {
    const content = `BT /F1 28 Tf 72 700 Td (${title}) Tj ET\nBT /F1 12 Tf 72 670 Td (Drawn by pdf.js from the file's bytes, page ${index + 1} of ${pages.length}.) Tj ET\n72 650 468 2 re f\n0.2 0.4 0.8 rg 72 420 200 200 re f`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`);
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  let file = '%PDF-1.4\n';
  const offsets = objects.map((body, index) => {
    const offset = file.length;
    file += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(file, (character) => character.charCodeAt(0));
}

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
