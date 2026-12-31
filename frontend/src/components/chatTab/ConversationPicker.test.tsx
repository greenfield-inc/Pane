import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CHAT_CONVERSATION_LIMIT, type ChatTabConversation } from '../../../../shared/types/chatTab';
import { canPick, conversationTime, enterOpens, filterConversations, firstPickable, stepPickable } from './pickerRows';
import { ConversationPickerView } from './ConversationPicker';

const now = new Date('2026-11-08T15:00:00');
const rows: ChatTabConversation[] = [
  { sessionId: 'a', title: 'Orchestrate Pane UI/UX improvements', updatedAt: '2026-11-08T14:58:00', current: true },
  { sessionId: 'b', title: 'Review PR #1274', updatedAt: '2026-11-08T14:48:00', openIn: { panelId: 'p2', title: 'Review' } },
  { sessionId: 'c', title: 'Plan the approvals inbox', updatedAt: '2026-11-07T10:00:00' },
  { sessionId: 'd', updatedAt: '2026-11-03T10:00:00' },
];
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, '\'').replace(/\s+/g, ' ');
const view = (props: Partial<Parameters<typeof ConversationPickerView>[0]> = {}) => renderToStaticMarkup(<ConversationPickerView rows={rows} filter="" selected={0} busy={false}
  onFilter={() => undefined} onSelect={() => undefined} onOpen={() => undefined} onCancel={() => undefined} onKey={() => undefined} now={now} {...props} />);

describe('the conversation picker (D-277, D-282)', () => {
  it('never picks a conversation open in another tab', () => {
    expect(canPick(rows[1])).toBe(false);
    expect(canPick(rows[0])).toBe(true);
    expect(canPick(rows[2])).toBe(true);
    // Arrow keys skip it both ways.
    expect(stepPickable(rows, 0, 1)).toBe(2);
    expect(stepPickable(rows, 2, -1)).toBe(0);
    expect(firstPickable([rows[1], rows[2]])).toBe(1);
    expect(firstPickable([rows[1]])).toBe(-1);
  });

  it('filters by title, case-insensitively', () => {
    expect(filterConversations(rows, 'APPROVALS').map(row => row.sessionId)).toEqual(['c']);
    expect(filterConversations(rows, '  ')).toEqual(rows);
  });

  it('says when each one changed', () => {
    expect(conversationTime('2026-11-08T14:58:00', now)).toBe('2 min ago');
    expect(conversationTime('2026-11-08T14:59:40', now)).toBe('Just now');
    expect(conversationTime('2026-11-08T11:00:00', now)).toBe('4 h ago');
    expect(conversationTime('2026-11-07T10:00:00', now)).toBe('Yesterday');
    expect(conversationTime('2026-11-03T10:00:00', now)).toBe('Nov 3');
    expect(conversationTime('2025-11-03T10:00:00', now)).toBe('Nov 3, 2025');
    expect(conversationTime(undefined, now)).toBe('');
  });

  it('dates older rows with the year only when it differs, on every row of a mixed list', () => {
    const newYear = new Date('2026-01-01T09:00:00');
    const times = [
      ['2026-01-01T00:30:00', '8 h ago'],
      ['2025-12-31T23:30:00', 'Yesterday'],
      ['2025-12-30T10:00:00', 'Dec 30, 2025'],
      ['not a date', ''],
      ['2024-02-29T10:00:00', 'Feb 29, 2024'],
    ];
    const metas = (list: string[][], at: Date) => [...view({ now: at, rows: list.map(([updatedAt], index) => ({ sessionId: `s${index}`, title: `Row ${index}`, updatedAt })) })
      .matchAll(/chat-picker-row-meta">([^<]*)</g)].map(match => match[1]);
    expect(metas(times, newYear)).toEqual(times.map(([, label]) => label));

    const mixed = [['2026-11-03T10:00:00', 'Nov 3'], ['2025-11-03T10:00:00', 'Nov 3, 2025'], ['2026-01-01T00:00:00', 'Jan 1'], ['2025-12-31T23:59:59', 'Dec 31, 2025']];
    expect(metas(mixed, now)).toEqual(mixed.map(([, label]) => label));
  });

  it('shows the header, the current one as open here, and others\' tabs as tags it can\'t open', () => {
    const html = view();
    expect(text(html)).toContain('Continue a past conversation');
    expect(text(html)).toContain('Conversations in this folder, newest first. Picking one reloads this chat on it.');
    expect(text(html)).toContain('2 min ago · open here');
    expect(html).toContain('Open in tab “Review”');
    expect(html).toMatch(/aria-disabled="true"[^>]*>[^]*?Review PR #1274/);
    expect(html).toContain('placeholder="Filter by title"');
    expect(html).toContain('>Cancel<');
    expect(html).toContain('>Open<');
  });

  it('has an empty state, a no-match state, and shows a refusal inline', () => {
    expect(text(view({ rows: [] }))).toContain('No past conversations in this folder yet.');
    expect(text(view({ filter: 'zzz' }))).toContain('No conversation matches “zzz”.');
    expect(text(view({ error: 'Claude is in the middle of a turn. Stop it or wait, then pick again.' }))).toContain('Claude is in the middle of a turn. Stop it or wait, then pick again.');
    expect(text(view({ rows: undefined }))).toContain('Loading conversations…');
  });

  it('shows only the reason when the list could not be read, not an empty folder too (QA F3)', () => {
    const html = text(view({ rows: [], error: 'The agent is not signed in on this machine.' }));
    expect(html).toContain('The agent is not signed in on this machine.');
    expect(html).not.toContain('No past conversations');
  });

  it('can\'t Open while the selection is a row open elsewhere', () => {
    expect(view({ selected: 1 })).toMatch(/<button[^>]*disabled=""[^>]*>Open</);
  });

  it('opens on Enter from the filter or list, but lets a focused Cancel or Open button take its own Enter (review F-5)', () => {
    expect(enterOpens('INPUT')).toBe(true);
    expect(enterOpens('LI')).toBe(true);
    expect(enterOpens('BUTTON')).toBe(false);
    expect(enterOpens(undefined)).toBe(true);
  });

  it('says when older conversations were left out of a long list (review F-4)', () => {
    const many = Array.from({ length: CHAT_CONVERSATION_LIMIT }, (_, index) => ({ sessionId: `s${index}`, title: `Conversation ${index}` }));
    expect(text(view({ rows: many }))).toContain('Pane lists the newest 2,000 conversations, so older ones aren\'t shown here.');
    expect(text(view())).not.toContain('Pane lists the newest');
  });
});
