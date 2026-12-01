import { describe, expect, it } from 'vitest';

import { actionSheetOptions, failureMessage, toastDuration } from './toast';

describe('the shared toast', () => {
  it('says what failed and why in one line', () => {
    expect(failureMessage('Couldn’t close the tab', new Error('The computer is offline.'))).toBe('Couldn’t close the tab. The computer is offline.');
    expect(failureMessage('Couldn’t open the link', undefined)).toBe('Couldn’t open the link.');
    // A title that already ends its sentence isn't given a second full stop.
    expect(failureMessage('Not sent.', new Error('Try again'))).toBe('Not sent. Try again');
    expect(failureMessage('Couldn’t pause', 'timed out')).toBe('Couldn’t pause. timed out');
  });

  it('stays longer for an error or an action than for a note', () => {
    expect(toastDuration({ message: 'Copied' })).toBe(2500);
    expect(toastDuration({ message: 'Couldn’t copy', tone: 'danger' })).toBe(6000);
    expect(toastDuration({ message: 'Archived', action: { label: 'Undo', onPress: () => undefined } })).toBe(6000);
    expect(toastDuration({ message: 'Stays', duration: 0 })).toBe(0);
  });
});

describe('the action menu', () => {
  it('lists its actions over Cancel for the iPhone action sheet, marking the destructive one', () => {
    const run = () => undefined;
    const menu = { title: 'api-fix', actions: [{ label: 'Open', onPress: run }, { label: 'Pin', onPress: run }, { label: 'Archive', destructive: true, onPress: run }] };
    expect(actionSheetOptions(menu)).toEqual({ title: 'api-fix', message: undefined, options: ['Open', 'Pin', 'Archive', 'Cancel'], destructiveButtonIndex: 2, cancelButtonIndex: 3 });
    expect(actionSheetOptions({ actions: [{ label: 'Copy link', onPress: run }] })).toEqual({ title: undefined, message: undefined, options: ['Copy link', 'Cancel'], destructiveButtonIndex: undefined, cancelButtonIndex: 1 });
  });
});
