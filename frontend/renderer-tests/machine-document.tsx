import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { NotifyItem } from '../../shared/types/notify';
import { MachineDocument } from '../src/components/approvals/MachineContext';
import '../src/index.css';

// One MachineDocument kept mounted while the approval it shows changes, at the same path (T-181).
// Only the machine read is faked: it records each read, and each approval's read resolves when
// the test says so.
/** What the holding machine answers for a linked page. */
interface DocReply { kind: 'html'; html: string; path: string }
interface Pending { approval: string; resolve: (reply: DocReply) => void }
const pending: Pending[] = [];
const reads: unknown[][] = [];
const read = (machineId: string, channel: string, args: unknown[]) => new Promise((resolve) => {
  reads.push([machineId, channel, args]);
  const options = args[1];
  // SAFETY: readMachineDoc always passes its options object second.
  const approval = String((options as { approval?: string }).approval ?? '');
  pending.push({ approval, resolve: (reply) => resolve({ machineId, data: reply }) });
});
Object.defineProperty(window, 'electronAPI', { configurable: true, value: { machines: { read, retry: async () => undefined } } });

const PATH = '/work/mock/index.html';
const item = (id: string): Pick<NotifyItem, 'id' | 'machineId'> => ({ id: `mini:${id}`, machineId: 'mini' });

declare global {
  interface Window {
    machineDocumentTest: {
      show: (id: string) => void;
      answer: (approval: string, title: string) => void;
      reads: () => unknown[][];
    };
  }
}

let show: (id: string) => void = () => undefined;
function Harness() {
  const [id, setId] = useState('q1');
  show = setId;
  return <MachineDocument item={item(id)} path={PATH} label="Mock-ups" machine="mini" />;
}

window.machineDocumentTest = {
  show: (id) => show(id),
  answer: (approval, title) => {
    const index = pending.findIndex(entry => entry.approval === approval);
    if (index < 0) throw new Error(`no read pending for ${approval}`);
    const [entry] = pending.splice(index, 1);
    entry.resolve({ kind: 'html', html: `<h1>${title}</h1>`, path: PATH });
  },
  reads: () => reads,
};

const root = document.getElementById('root');
if (root) createRoot(root).render(<div style={{ display: 'flex', height: '100vh' }}><Harness /></div>);
