import { createRoot } from 'react-dom/client';
import { NotifyRound } from '../../frontend/src/components/notify/NotifyRound';
import { NotifyCard } from '../../frontend/src/components/notify/NotifyCard';
import type { NotifyCommand, NotifyItem, NotifySnapshot } from '../../shared/types/notify';
import { DEFAULT_NOTIFY_SETTINGS } from '../../shared/types/notify';
import '../../frontend/src/index.css';

// Notify's round (?surface=round), a card (?surface=card, docked in a terminal unless
// ?form=strip|inbox). One waiting question: ?ui=options (a recommended choice)
// or ?ui=approve. ?optionsOnly=1 takes only its options. ?lease=1 makes the approval a lease card.
// Every command the surface sends lands in window.qaCommands.
declare global { interface Window { qaCommands: NotifyCommand[] } }
window.qaCommands = [];
document.documentElement.classList.add('light', 'folio');

const params = new URLSearchParams(location.search);
const item: NotifyItem = {
  id: 'q1',
  ui: params.get('ui') === 'approve' ? 'approve' : 'options',
  title: 'Which session store should the refactor use?',
  // On Approvals a card opens in place on Details, which a choice's note offers.
  choices: params.get('ui') === 'approve' ? undefined : [{ label: 'Postgres table', recommended: true }, { label: 'Keep Redis', detail: params.get('form') === 'inbox' ? 'No migration.' : undefined }],
  optionsOnly: params.has('optionsOnly') || undefined,
  lease: params.has('lease')
    ? { project: 'stripe', names: ['STRIPE_KEY'], references: { STRIPE_KEY: 'op://Dev/Stripe/credential' }, lengthMs: 24 * 60 * 60 * 1000, machine: 'this-mac' }
    : undefined,
  source: { name: 'auth-refactor', agent: 'Claude', paneId: 'pane-auth', panelId: 'panel-1' },
  state: 'waiting',
  createdAt: Date.now(),
};
const snapshot: NotifySnapshot = {
  settings: DEFAULT_NOTIFY_SETTINGS, items: [item], queue: [item.id], hidden: [], strip: null, stripSurface: null, pausedUntil: null,
  shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [], cardsOn: { kind: 'any' }, thisMachine: null,
};
const onCommand = (command: NotifyCommand) => { window.qaCommands.push(command); };

const surface = params.get('surface');
const form = params.get('form') === 'strip' ? 'strip' : params.get('form') === 'inbox' ? 'inbox' : 'docked';

createRoot(document.getElementById('root')!).render(
  <div style={{ padding: 24 }}>
    {surface === 'card'
      // The strip opens with its details shown, as when the person last left them so.
      ? <NotifyCard item={item} view="question" form={form} showDetails={form === 'strip'} onCommand={onCommand} />
      : <NotifyRound snapshot={snapshot} onCommand={onCommand} />}
  </div>,
);
