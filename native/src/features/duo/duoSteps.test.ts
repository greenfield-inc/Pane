import { describe, expect, it } from 'vitest';

import { back, backTarget, closeTabBeside, dismissApproval, DUO_START, exitSession, isSplit, leave, openApproval, openFile, openRef, openTabBeside, showPart, sideShown, stay, toggleFull, toggleSide, type DuoState } from './duoSteps';

const chain = (state: DuoState, ...steps: ((state: DuoState) => DuoState)[]) => steps.reduce((current, step) => step(current), state);
const answer = (state: DuoState) => openApproval(state, 'a1');
const file = (key: string) => (state: DuoState) => openRef(state, 'a1', key);

describe('the Duo split (round 6 state diagram)', () => {
  it('opens an approval beside the chat, hiding the sidebar until X', () => {
    const split = answer(DUO_START);
    expect(isSplit(split)).toBe(true);
    expect(sideShown(split)).toBe(false);
    expect(backTarget(split)).toBe('close');
    const closed = back(split);
    expect(closed.item).toBeNull();
    expect(sideShown(closed)).toBe(true);
  });

  it('leaves a sidebar the person hid hidden after X', () => {
    const closed = chain(DUO_START, toggleSide, answer, back);
    expect(sideShown(closed)).toBe(false);
  });

  it('steps back one state at a time from a file beside a full-screen approval', () => {
    const pair = chain(DUO_START, answer, toggleFull, file('f4'));
    expect(pair).toMatchObject({ full: true, pair: true, item: { kind: 'ref', file: 'f4' } });
    expect(backTarget(pair)).toBe('close-file');
    const full = back(pair);
    expect(full).toMatchObject({ full: true, pair: false, item: { kind: 'approval' } });
    expect(backTarget(full)).toBe('split');
    const split = back(full);
    expect(split).toMatchObject({ full: false, item: { kind: 'approval' } });
    expect(backTarget(split)).toBe('close');
    expect(back(split).item).toBeNull();
  });

  it('swaps files in place and goes back to the approval with one step', () => {
    const ref = chain(DUO_START, answer, file('f4'), file('f5'));
    expect(ref.item).toEqual({ kind: 'ref', notifyId: 'a1', file: 'f5' });
    expect(ref.history).toHaveLength(2);
    expect(backTarget(ref)).toBe('approval');
    // A part's thumb button is the same step back, onto that part.
    expect(showPart(ref, 'a1', 'activity')).toMatchObject({ item: { kind: 'approval' }, history: [{ item: null }], part: 'activity' });
  });

  it('keeps the part picked on the thumb buttons through a file, and starts the next approval on its questions', () => {
    const files = showPart(answer(DUO_START), 'a1', 'files');
    expect(chain(files, file('f4'), back).part).toBe('files');
    expect(openApproval(files, 'a2').part).toBe('questions');
    expect(back(files).part).toBe('questions');
  });

  it('Next approval in full screen, then back to the split view, shows the next one', () => {
    const next = chain(DUO_START, answer, toggleFull, state => openApproval(state, 'a2'));
    expect(next).toMatchObject({ full: true, item: { kind: 'approval', notifyId: 'a2' } });
    expect(backTarget(next)).toBe('split');
    const split = back(next);
    expect(split).toMatchObject({ full: false, item: { kind: 'approval', notifyId: 'a2' } });
    expect(back(split).item).toBeNull();
  });

  it('full screen from a file is a step of its own, and ⤡ returns to the same file', () => {
    const full = chain(DUO_START, answer, file('f4'), toggleFull);
    expect(backTarget(full)).toBe('split');
    expect(toggleFull(full)).toMatchObject({ full: false, item: { kind: 'ref', file: 'f4' } });
  });

  it('a file from the chat replaces the one open beside it', () => {
    const one = openFile(DUO_START, { sessionId: 's' }, 'x');
    const two = openFile(one, { sessionId: 's' }, 'y');
    expect(two.item).toMatchObject({ file: 'y' });
    expect(two.history).toEqual(one.history);
    expect(two.move).toBe('swap');
  });

  it('the sidebar button peeks over the chat while something is open, and hides the list otherwise', () => {
    expect(toggleSide(answer(DUO_START)).peek).toBe(true);
    expect(toggleSide(DUO_START).sideHidden).toBe(true);
  });

  it('full screen of the chat hides the sidebar, and the same button brings it back', () => {
    const full = toggleFull(DUO_START);
    expect(sideShown(full)).toBe(false);
    expect(sideShown(toggleFull(full))).toBe(true);
  });

  it('full screen of the chat and the sidebar button make the same state, so either undoes the other', () => {
    expect(toggleFull(DUO_START)).toEqual(toggleSide(DUO_START));
    expect(sideShown(toggleSide(toggleFull(DUO_START)))).toBe(true);
    expect(sideShown(toggleFull(toggleSide(DUO_START)))).toBe(true);
  });
});

describe('dismissing an approval', () => {
  it('closes it from full screen instead of going back to it in the split', () => {
    const gone = dismissApproval(chain(DUO_START, answer, toggleFull), 'a1');
    expect(gone).toMatchObject({ item: null, full: false, history: [] });
    expect(sideShown(gone)).toBe(true);
  });

  it('goes back to the file from the chat it took the place of', () => {
    const chatFile = (state: DuoState) => openFile(state, { kind: 'chat', sessionId: 's1' } as never, 'notes.md');
    const opened = chain(DUO_START, chatFile, back, answer, toggleFull);
    expect(dismissApproval(opened, 'a1').item).toBeNull();
  });
});

describe('a tab open beside the left one', () => {
  it('hides the sidebar while it is open and brings it back when it closes', () => {
    const open = openTabBeside(DUO_START);
    expect(open.tabBeside).toBe(true);
    expect(sideShown(open)).toBe(false);
    expect(sideShown(closeTabBeside(open))).toBe(true);
  });

  it('leaves a sidebar the person hid hidden when it closes', () => {
    const closed = chain(DUO_START, toggleSide, openTabBeside, closeTabBeside);
    expect(sideShown(closed)).toBe(false);
  });

  it('slides the sidebar over the left side instead of back into its place', () => {
    const peek = chain(DUO_START, openTabBeside, toggleSide);
    expect(peek.peek).toBe(true);
    expect(peek.sideHidden).toBe(true);
    expect(toggleSide(peek).peek).toBe(false);
  });

  it('keeps the sidebar away when an approval over the right side closes', () => {
    const afterApproval = chain(DUO_START, openTabBeside, answer, back);
    expect(afterApproval.item).toBeNull();
    expect(afterApproval.tabBeside).toBe(true);
    expect(sideShown(afterApproval)).toBe(false);
    expect(sideShown(closeTabBeside(afterApproval))).toBe(true);
  });

  it('takes the place of a file open over the right side', () => {
    const open = chain(DUO_START, openTabBeside, state => openFile(state, { sessionId: 's1' }, 'f1'), openTabBeside);
    expect(open.item).toBeNull();
    expect(open.tabBeside).toBe(true);
    expect(sideShown(open)).toBe(false);
  });

  it('leaving the Session for another screen brings back the sidebar it hid', () => {
    const away = chain(DUO_START, openTabBeside, toggleSide, exitSession);
    expect(away.tabBeside).toBe(false);
    expect(away.peek).toBe(false);
    expect(sideShown(away)).toBe(true);
  });

  it('a tap on a Session row that opens nothing keeps the split and slides the sidebar back', () => {
    const stayed = chain(DUO_START, openTabBeside, toggleSide, stay);
    expect(stayed.tabBeside).toBe(true);
    expect(stayed.peek).toBe(false);
    expect(sideShown(stayed)).toBe(false);
  });

  it('a tap on a Session row that opens nothing keeps an approval open beside the chat', () => {
    const stayed = chain(DUO_START, answer, toggleSide, stay);
    expect(stayed.item).not.toBeNull();
    expect(stayed.peek).toBe(false);
  });

  it('a view picked on the rail inside the Session keeps the split', () => {
    const picked = chain(DUO_START, openTabBeside, leave);
    expect(picked.tabBeside).toBe(true);
    expect(sideShown(picked)).toBe(false);
  });

  it('takes the place of an approval open beside the chat', () => {
    const open = chain(DUO_START, answer, openTabBeside);
    expect(open.item).toBeNull();
    expect(open.tabBeside).toBe(true);
    expect(sideShown(open)).toBe(false);
    expect(sideShown(closeTabBeside(open))).toBe(true);
  });
});
