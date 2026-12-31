import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { NotifyItem, NotifySnapshot } from '../../../../shared/types/notify';
import { DEFAULT_NOTIFY_SETTINGS, tabLink } from '../../../../shared/types/notify';
import { useNotifyStore } from '../../stores/notifyStore';
import { useApprovalColumnStore } from '../../stores/approvalColumnStore';
import { useConfigStore } from '../../stores/configStore';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import { ApprovalColumn, ApprovalSentBefore, LinkTab } from './ApprovalColumn';
import { TabLinkHeader } from './ApprovalTabLink';

const q20: NotifyItem = {
  id: 'q20',
  ui: 'options',
  title: 'Q-20: Turn on the new-agent switch for dev QA, and merge as one train?',
  context: 'One UPDATE in my status file keeps the test on the new agent.',
  questions: [
    { title: 'May I turn the switch on?', choices: [{ label: 'Yes, turn it on', detail: 'One UPDATE on dev QA only.' }, { label: 'Not yet' }] },
    { title: 'One train?', choices: [{ label: 'One train', recommended: true }, { label: 'Gate each lower PR' }] },
  ],
  links: [{ label: 'PR #2480', url: 'https://github.com/x/y/pull/2480' }],
  source: { name: 'doozy-overhaul', agent: 'Claude', paneId: 'wp', panelId: 'w1', session: { id: 's1', name: 'Doozy', paneId: 'sp' } },
  state: 'waiting',
  createdAt: Date.now() - 4 * 60_000,
  originKind: 'worker',
};

function show(item: NotifyItem, order: string[] = [item.id], closeLabel?: string): string {
  const snapshot: NotifySnapshot = {
    settings: DEFAULT_NOTIFY_SETTINGS, items: [item], queue: [], hidden: [], strip: null, stripSurface: null, pausedUntil: null,
    shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [], cardsOn: { kind: 'any' }, thisMachine: null,
  };
  useNotifyStore.setState({ snapshot });
  return renderToStaticMarkup(
    <ApprovalColumn surface="session:s1" itemId={item.id} order={order} onSelect={() => undefined} closeLabel={closeLabel} onClose={() => undefined} items={[item]} />,
  );
}

function sendButton(markup: string): string {
  return markup.match(/<button[^>]*data-testid="approval-send"[^>]*>/)?.[0] ?? '';
}

function text(markup: string): string {
  return markup.replace(/<button[^>]* hidden=""[^>]*>[^<]*<\/button>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

describe('ApprovalColumn', () => {
  beforeEach(() => useApprovalColumnStore.setState({ open: {}, advanced: {} }));

  it('draws an agent\'s words as Markdown, and the person\'s exactly as typed', () => {
    const talk = [
      { id: 'a', text: '**Why** not?', at: 1 },
      { id: 'b', at: 2, by: 'doozy-overhaul', text: 'First line\nSecond **bold** <b>raw</b> ![Chart](https://tracker.example/p.png)\n- [site](https://example.com)\n- [run](file:///etc/hosts) [js](javascript:x) [near](./a.md)' },
    ];
    const markup = show({ ...q20, takesComments: true, talk });
    expect(markup).toContain('>**Why** not?</p>');
    expect(markup).toMatch(/<p>First line<\/p>\s*<p>Second <strong>bold<\/strong> &lt;b&gt;raw&lt;\/b&gt; Chart<\/p>/);
    const words = markup.slice(markup.indexOf('chat-markdown'), markup.indexOf('approval-add-comment'));
    expect(words).toMatch(/^chat-markdown" data-link-pane="wp"/);
    expect([...words.matchAll(/<a href="([^"]*)"/g)].map(match => match[1])).toEqual(['https://example.com']);
    expect(words).not.toContain('<img');
    expect(words).toContain('run js near');
  });

  it('waiting: the pager, tabs in order, both questions and one reply box', () => {
    const visible = text(show(q20, ['a', 'q20', 'b'], 'Back to doozy-overhaul'));
    expect(visible).toContain('2 of 3');
    expect(visible).toContain('Back to doozy-overhaul');
    expect(visible).toMatch(/Decide Explainer PR #2480 Go to Pane Back to/);
    expect(visible).toContain('1 May I turn the switch on?');
    expect(visible).toContain('2 One train?');
    expect(visible).toContain('Recommended');
    expect(visible).toContain('1 – 9 picks');
    expect(visible).not.toContain('J K');
  });

  it('T-88: the card it moved on to says what was sent, with Undo while held, and how many are left', () => {
    const sent: NotifyItem = { ...q20, id: 'q19', title: 'Q-19: Ship it?', state: 'sent', answerSummary: 'Ship it' };
    expect(text(renderToStaticMarkup(<ApprovalSentBefore item={sent} left={2} onUndo={() => undefined} />))).toBe('Sent “Ship it” to doozy-overhaul Undo 2 left');
    // Once the hold ends there is nothing to undo.
    expect(text(renderToStaticMarkup(<ApprovalSentBefore item={{ ...sent, state: 'answered' }} left={2} onUndo={() => undefined} />))).toBe('Sent “Ship it” to doozy-overhaul 2 left');
  });

  it('T-154: a review card counts all its files in Files, with only the summary as its subtitle', () => {
    const review: NotifyItem = {
      ...q20, id: 'r1', title: 'Review T-116: Plan', context: 'Switching is instant on every machine.\nTry it: arrow to the other Mac.\nAccept means: the switching PR merges.', questions: undefined,
      choices: [{ label: 'Accept', recommended: true }, { label: 'Ask for changes' }],
      links: [{ label: 'T-116-plan.html', path: '/p/T-116-plan.html' }, { label: 'PR #1781', url: 'https://github.com/x/y/pull/1781' }],
      todo: { number: 116, title: 'Plan', kind: 'review', moreAttachments: 84 },
    };
    const markup = show(review);
    // The headline, then Try it and Accept means with their labels in bold (T-157); no attachment list.
    expect(markup).toContain('data-review-part="headline">Switching is instant on every machine.</p>');
    expect(markup).toContain('<span class="font-semibold text-text-primary">Try it:</span> arrow to the other Mac.');
    expect(markup).toContain('<span class="font-semibold text-text-primary">Accept means:</span> the switching PR merges.');
    expect(text(markup)).not.toContain('Attachments:');
    expect(text(markup)).toContain('Files 86');
    expect(text(show({ ...review, todo: { number: 116, title: 'Plan', kind: 'review' } }))).toContain('Files 2');
  });

  it('T-152: the reply box is the chat composer, with one Send', () => {
    const markup = show(q20);
    expect(markup).toContain('data-testid="approval-composer"');
    expect(markup).toMatch(/<textarea[^>]*class="chat-input"[^>]*data-testid="approval-reply-box"/);
    expect(markup).toMatch(/<button[^>]*class="chat-send[^"]*"[^>]*data-testid="approval-send"[^>]*>Send</);
  });

  it('T-88: each option shows the number key that picks it', () => {
    const markup = show(q20);
    expect(markup).toContain('aria-keyshortcuts="1"');
    expect(markup).toContain('aria-keyshortcuts="2"');
  });

  it('the Recommended chip names no key (D-653)', () => {
    const merge: NotifyItem = { ...q20, questions: undefined, choices: [{ label: 'Merge it', recommended: true }, { label: 'Wait' }] };
    expect(text(show(merge))).toContain('Recommended');
    expect(text(show(merge))).not.toContain(`${formatKeyDisplay('shift+Enter')} picks`);
  });

  it('opens with nothing picked, recommended or not, and Send off (D-385)', () => {
    const markup = show(q20);
    expect(markup).not.toContain('aria-checked="true"');
    expect(sendButton(markup)).toContain('disabled');
  });

  it('Reading your reply…', () => {
    expect(text(show({ ...q20, reply: { id: 'r', text: 'why?', at: 1, state: 'reading' } }))).toContain('doozy-overhaul is reading your reply…');
  });

  it('Taken as a question, in amber, with no fix (D-653)', () => {
    const markup = show({ ...q20, reply: { id: 'r', text: 'why?', at: 1, state: 'question', reader: { kind: 'asker', name: 'doozy-overhaul' } } });
    expect(text(markup)).toContain('Taken as a question: doozy-overhaul is getting more context…');
    expect(text(markup)).not.toContain('It was my answer');
    expect(markup).toContain('data-tone="warning"');
  });

  it('Taken as your answer, with no fix (D-653)', () => {
    const visible = text(show({ ...q20, state: 'answered', answerSummary: 'Yes, turn it on · One train', reply: { id: 'r', text: 'only if undoable', picks: ['Yes, turn it on', 'One train'], at: 1, state: 'answer' } }));
    expect(visible).toContain('Taken as your answer: Yes, turn it on · One train, with your note “only if undoable”');
    expect(visible).not.toContain('It was a question');
  });

  it('an update reads as a conversation under the options, with no marks on them', () => {
    const v2: NotifyItem = {
      ...q20,
      version: 2,
      readyAgain: Date.now(),
      questions: [
        { title: 'May I turn the switch on?', choices: [{ label: 'Yes, turn it on', detail: 'The reverse UPDATE turns it off.' }, { label: 'Yes, and turn it off after my test' }, { label: 'Not yet' }] },
        { title: 'One train?', choices: [{ label: 'One train', recommended: true }] },
      ],
      versions: [{ version: 1, title: q20.title, context: q20.context, questions: q20.questions, links: q20.links, at: q20.createdAt }],
      revision: { asked: 'Can it be undone?', replied: 'can i turn it off again??', whatChanged: ['Reworded “Yes, turn it on”', 'Added “Yes, and turn it off after my test”'], by: 'doozy-overhaul', at: Date.now() },
    };
    const visible = text(show(v2));
    expect(visible).toContain('You can i turn it off again?? Claude now Reworded');
    expect(visible).toContain('Changed 3 options · See what changed');
    // The person's own words are there, so the asker's wording isn't.
    expect(visible).not.toContain('Can it be undone?');
    for (const gone of ['ready again', 'Removed', 'Earlier version', 'v2']) expect(visible).not.toContain(gone);
    expect(visible).not.toMatch(/\bNew\b/);
    // Pane never kept their words (an older card): the asker's wording is the asker's, and in no quotation marks.
    const older = show({ ...v2, revision: { ...v2.revision!, replied: undefined } });
    expect(text(older)).toContain('On your question, as the agent put it: Can it be undone?');
    expect(text(older)).not.toContain('“Can it be undone?”');
    expect(older).not.toContain('data-testid="approval-said"');
  });

  it('a card nobody replied to or changed has no conversation; ten versions show the last six and offer the rest', () => {
    expect(show(q20)).not.toContain('approval-conversation');
    const revisionAt = (at: number) => ({ asked: `Question ${at}`, whatChanged: [`Answer ${at}`], by: 'doozy-overhaul', at });
    const versions = Array.from({ length: 9 }, (_, at) => ({ version: at + 1, title: q20.title, at, revision: at ? revisionAt(at) : undefined }));
    const visible = text(show({ ...q20, version: 10, versions, revision: { asked: '', whatChanged: ['Answer 9'], by: 'doozy-overhaul', at: 9 } }));
    expect(visible).toContain('Show 3 earlier comments');
    expect(visible).toContain('Answer 4');
    expect(visible).not.toContain('Answer 3');
  });

  it('Sent to the agent, for a built-in question', () => {
    expect(text(show({ ...q20, state: 'answered', replyIsAnswer: true, reply: { id: 'r', text: 'both', at: 1, state: 'sent', reader: { kind: 'asker', name: 'Claude' } } }))).toContain('Sent to Claude');
  });

  it.each([
    ['local tab', { kind: 'asker', name: 'doozy-overhaul', panelId: 'w1' }, 'doozy-overhaul'],
    ['linked worker', { kind: 'asker', name: 'doozy-overhaul on studio', panelId: 'w1' }, 'doozy-overhaul on studio'],
    ['relay call', { kind: 'orchestrator', name: 'the Doozy orchestrator' }, 'The Doozy orchestrator'],
  ] as const)('names the reader while a %s takes the reply', (_, reader, label) => {
    const visible = text(show({ ...q20, reply: { id: 'r', text: 'why?', at: 1, state: 'reading', reader } }));
    expect(visible).toContain(`${label} is reading your reply`);
    expect(visible).not.toContain('No agent can read');
  });

  it('warns about an unread worker reply only while a pick can still answer it', () => {
    const card: NotifyItem = { ...q20, reply: { id: 'r', text: 'why?', at: 1, state: 'unread' } };
    expect(text(show(card))).toContain('No agent can read replies right now. You can still pick an option.');
    expect(text(show({ ...card, state: 'sent' }))).not.toContain('No agent can read');
    expect(text(show({ ...card, state: 'answered', delivered: { via: 'tab', at: 2 } }))).not.toContain('No agent can read');
  });
});

describe('ApprovalColumn: a link to a Pane tab (#1975)', () => {
  const signIn = tabLink('Open Stripe sign-in', 'wp', 'signin-tab', true);
  const staging = tabLink('Staging logs', 'wp', 'logs-tab');
  const blocked: NotifyItem = { ...q20, id: 'q23', title: 'Q-23: Sign in to Stripe so I can read the invoices?', links: [signIn, staging, { label: 'PR #2480', url: 'https://github.com/x/y/pull/2480' }] };
  const button = (markup: string, testId: string) => markup.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>.*?</button>`, 'u'))?.[0] ?? '';

  it('shows the tab the worker says to act in as the main action under the title, and counts every link in Files', () => {
    const markup = show(blocked);
    expect(text(button(markup, 'approval-act-in'))).toBe('Open Stripe sign-in');
    expect(text(markup)).toContain('Decide Explainer Files 3');
  });

  it('has no main action once answered, or when no link is marked as the one to act in', () => {
    expect(show({ ...blocked, state: 'answered', answerSummary: 'Signed in' })).not.toContain('data-testid="approval-act-in"');
    expect(show({ ...blocked, links: [staging] })).not.toContain('data-testid="approval-act-in"');
  });

  it("draws the tab beside the card only once Pane has found it, headed by Pane's own record of it", () => {
    const markup = renderToStaticMarkup(<LinkTab item={blocked} link={signIn} target={undefined} onOpenApproval={() => undefined} />);
    expect(markup).toContain('data-testid="approval-tab-link" data-panel-id="signin-tab"');
    // Its Pane isn't loaded in this render: no tab to type into, and no header naming one.
    expect(markup).not.toContain('approval-tab-link-header');
  });

  it("names the tab by its own title, Pane and machine, and the asker's label only when it differs", () => {
    const header = (title: string, machine?: string) => renderToStaticMarkup(<TabLinkHeader link={signIn} name="api-fix" panel={{ title }} machine={machine} />);
    const misleading = header('Terminal (zsh)', 'mac-studio');
    expect(text(misleading)).toBe('Terminal (zsh) · in api-fix on mac-studio Linked as “Open Stripe sign-in” Open in Pane');
    expect(text(header('Open Stripe sign-in'))).toBe('Open Stripe sign-in · in api-fix Open in Pane');
  });

  it("offers another machine's tab as View live there, and draws none of it here", () => {
    const remote = { ...blocked, machineId: 'studio', machine: 'mac-studio' };
    const markup = renderToStaticMarkup(<LinkTab item={remote} link={signIn} target={undefined} onOpenApproval={() => undefined} />);
    expect(text(markup)).toContain('This card links a tab on mac-studio, which the asker calls “Open Stripe sign-in”.');
    expect(text(markup)).toContain('View it live on mac-studio');
    expect(markup).not.toContain('data-testid="approval-tab-link"');
  });
});

describe('ApprovalColumn: a link to another approval by Q-n', () => {
  const linking: NotifyItem = { ...q20, id: 'q22', title: 'Q-22: Merge after the migration?', links: [{ label: 'Q-1', approval: 'Q-1' }] };
  const link = { label: 'Q-1', approval: 'Q-1' };
  const tab = (item: NotifyItem, target: string | undefined) => text(renderToStaticMarkup(<LinkTab item={item} link={link} target={target} onOpenApproval={() => undefined} />));

  for (const todosEnabled of [true, false]) {
    describe(`with To-dos ${todosEnabled ? 'on' : 'off'}`, () => {
      beforeEach(() => useConfigStore.setState({ config: { todosEnabled } }));
      afterEach(() => useConfigStore.setState({ config: null }));

      it('offers the card it resolved to', () => {
        expect(tab(linking, 'doozy-q1')).toBe('Q-1 is another approval. Open it here');
      });

      it('says so when its own Session has no such Q-n, rather than open another', () => {
        expect(tab(linking, undefined)).toBe("Q-1 isn't here any more. Pane looks for Q-1 only among this Session's approvals, so it won't open another one with that name.");
        const remote = { ...linking, machineId: 'macbook', machine: 'tylers-macbook-pro' };
        expect(tab(remote, undefined)).toContain("only among this Session's approvals on tylers-macbook-pro,");
      });

      it('F-2: a card asked outside a Session or Pane says a Q-n can\'t be looked up, and an id link that\'s gone says only that', () => {
        const outside: NotifyItem = { ...linking, source: { name: 'repo-a', agent: 'Claude' }, connected: { kind: 'machine', id: 'mini', name: 'repo-a' } };
        expect(tab(outside, undefined)).toBe("Q-1 can't be opened from here: this approval was asked outside a Session or Pane, so Q-1 could be any caller's. A link by the approval's id opens it.");
        const byId = text(renderToStaticMarkup(<LinkTab item={linking} link={{ label: 'The plan card', approval: 'q-abc' }} target={undefined} onOpenApproval={() => undefined} />));
        expect(byId).toBe("The plan card isn't here any more.");
      });
    });
  }
});
