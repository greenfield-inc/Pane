import type { AgentChatConfigOption } from '@shared/types/agentChat';
import type { LinkedDocument } from '@shared/types/linkedDocument';
import type { NotifyItem } from '@shared/types/notify';
import type { SessionFilePreview } from '@shared/types/sessionFiles';

import { isPdfFile } from '@shared/utils/documentFile';

import { DEMO_BINARY_DOCS } from './demoBinaryDocs';
import { DEMO_PICTURES, DEMO_TEXTS } from './demoSessionFiles';

const MINUTE = 60_000;

/** How many bytes a base64 string holds. */
function base64Size(data: string): number {
  return Math.floor((data.length * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
}
const PLAN_FOLDER = '/Users/you/code/storefront/tmp/plans/dark-mode';

/** The sample Session (DEMO_SESSION in demoData.ts). */
interface DemoSessionRef { id: string; name: string; paneId: string }

/** The sample Session's approvals: two from its planner. */
export function demoSessionItems(now: number, session: DemoSessionRef): NotifyItem[] {
  const fromPlanner = { panelId: `${session.id}claude`, paneId: session.paneId, name: 'planner', agent: 'Claude', session: { ...session, orchestrator: true } };
  return [
    {
      id: 'demo-ap-q14', ui: 'options', state: 'waiting', createdAt: now - 12 * MINUTE,
      title: 'Q-14 Approve the dark-mode plan (r3)?',
      context: 'Three packages, about a week. Package 1 swaps the 41 hard-coded colors for tokens and can ship alone.',
      detail: 'The plan keeps the storefront\'s current light theme exactly as it is. Package 1 only touches color values, so it can ship before the sale.',
      choices: [
        { label: 'Approve', detail: 'Build starts with package 1 (2 days, reversible)', recommended: true },
        { label: 'Request changes', detail: 'The planner revises the cover sheet first' },
      ],
      links: [
        { label: 'cover-sheet.html', path: `${PLAN_FOLDER}/cover-sheet.html` },
        { label: 'Color terms PDF', path: `${PLAN_FOLDER}/color-terms.pdf` },
        { label: 'Brand assets', path: `${PLAN_FOLDER}/brand-assets.zip` },
        { label: 'Test build', url: 'http://localhost:5173/' },
      ],
      source: fromPlanner,
    },
    {
      id: 'demo-ap-q5', ui: 'options', state: 'waiting', createdAt: now - 10 * MINUTE,
      title: 'Q-5 Toggle placement: where should the dark-mode switch go?',
      context: 'Shoppers look for it in the account menu; the design system puts it in the footer.',
      choices: [
        { label: 'Account menu', detail: 'Where most shoppers look first', recommended: true },
        { label: 'Footer', detail: 'Matches the design system; easy to miss' },
        { label: 'Both', detail: 'Two places to keep in sync' },
      ],
      links: [{ label: 'options.html', path: `${PLAN_FOLDER}/options.html` }],
      source: fromPlanner,
    },
  ];
}

const PAGE_STYLE = '<meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{color-scheme:light dark;--fg:#1f2328;--muted:#5d656e;--line:rgba(31,35,40,.14);--chip:#dafbe1;--chipfg:#1a7f37;--bg:#fafaf7}@media (prefers-color-scheme:dark){:root{--fg:#e6edf3;--muted:#8b949e;--line:rgba(240,246,252,.14);--chip:rgba(63,185,80,.18);--chipfg:#3fb950;--bg:#0d1117}}body{font:16px/1.55 -apple-system,system-ui,sans-serif;color:var(--fg);background:var(--bg);margin:0;padding:20px}h1{font-size:24px;line-height:1.25;margin:0 0 6px}h2{font-size:19px;margin:28px 0 8px}.chip{display:inline-block;background:var(--chip);color:var(--chipfg);border-radius:999px;padding:1px 10px;font-size:14px;font-weight:600}.sum{color:var(--muted);margin:10px 0 0}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid var(--line);padding:9px 6px;text-align:left;vertical-align:top}</style>';

/** The demo's documents, by file name. */
const DEMO_DOCS: Record<string, string> = {
  'cover-sheet.html': `<!doctype html>${PAGE_STYLE}<h1>Dark mode for the storefront <span class="chip">ready for approval · r3</span></h1><p class="sum">A dark theme for the storefront, on phones and computers, before the spring sale.</p><p><a href="#checks">How we will know it works</a> · <a href="https://example.com/">Design system</a></p><h2>Packages</h2><table><tr><th>#</th><th>Outcome</th><th>Size</th></tr><tr><td>1</td><td>Swap 41 hard-coded colors for tokens</td><td>2 days</td></tr><tr><td>2</td><td>The dark-mode switch</td><td>2 days</td></tr><tr><td>3</td><td>Product images on dark</td><td>1 day</td></tr></table><h2 id="checks">How we will know it works</h2><table><tr><td>J1</td><td>Checkout reads well in dark on a phone</td></tr><tr><td>J2</td><td>The switch remembers your choice</td></tr><tr><td>J3</td><td>Light mode is unchanged, pixel for pixel</td></tr></table>`,
  'options.html': `<!doctype html>${PAGE_STYLE}<h1>Where the switch goes</h1><p class="sum">Trade-offs, recommendation first.</p><table><tr><th>Option</th><th>Gets you</th><th>Costs</th></tr><tr><td><b>Account menu</b></td><td>Found first</td><td>One more menu row</td></tr><tr><td>Footer</td><td>Design-system default</td><td>Easy to miss</td></tr><tr><td>Both</td><td>Everyone finds it</td><td>Two places to keep in sync</td></tr></table>`,
};

/** The sample Claude's model and effort, as a chat shows them and New Session lists them. */
export const DEMO_CHAT_CONTROLS: readonly AgentChatConfigOption[] = [
  { id: 'model', name: 'Model', category: 'model', currentValue: 'sonnet', options: [{ value: 'opus', name: 'Opus 5.6' }, { value: 'sonnet', name: 'Sonnet 5.6 (recommended)' }, { value: 'haiku', name: 'Haiku 5.5' }, { value: 'fable', name: 'Fable 5.2' }, { value: 'opus-1m', name: 'Opus 5.6 (1M context)' }, { value: 'sonnet-1m', name: 'Sonnet 5.6 (1M context)' }, { value: 'opus-5', name: 'Opus 5' }, { value: 'sonnet-5', name: 'Sonnet 5' }] },
  { id: 'effort', name: 'Effort', category: 'effort', currentValue: 'medium', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
];

/** The demo draws no pages: a picture is its own preview, and everything else shows its icon. */
export function demoDocPreview(path: string): SessionFilePreview {
  const dataUrl = DEMO_PICTURES[path.split('/').pop() ?? path];
  return dataUrl ? { kind: 'image', dataUrl } : { kind: 'none' };
}

/** A linked file as a computer answers `autopilot:read-doc` for it. */
export function demoReadDoc(path: string, bytes: boolean): LinkedDocument {
  const name = path.split('/').pop() ?? path;
  const data = DEMO_BINARY_DOCS[name];
  if (data) {
    const size = base64Size(data);
    // As a computer answers: a PDF with its bytes, any other file with them only when asked.
    if (isPdfFile(name)) return { kind: 'pdf', path, size, data };
    return bytes ? { kind: 'file', path, size, data } : { kind: 'file', path, size };
  }
  if (DEMO_PICTURES[name]) return { kind: 'image', path, dataUrl: DEMO_PICTURES[name] };
  if (DEMO_TEXTS[name]) return { kind: 'text', path, text: DEMO_TEXTS[name] };
  const html = DEMO_DOCS[name];
  return html ? { kind: 'html', url: `file://${path}`, path, html } : { kind: 'missing', path, message: `There is no file at ${path} in the demo.` };
}
