import { describe, expect, it, vi } from 'vitest';
import { TerminalInterceptor } from './TerminalInterceptor';
import { createAtTerminalHandler } from './handlers/atTerminalHandler';

function setup(enabled = true, characterBeforeCursor = () => ' ') {
  const onFlush = vi.fn();
  const onCopy = vi.fn(async () => {});
  const interceptor = new TerminalInterceptor({ onStateChange: vi.fn(), onFlush, characterBeforeCursor });
  interceptor.registerHandler('@', createAtTerminalHandler({
    sessionId: 'session',
    currentPanelId: 'current',
    hasOtherTerminals: () => true,
    isEnabled: () => enabled,
    getTerminals: async () => [
      { panelId: 'one', title: 'First', preview: [] },
      { panelId: 'two', title: 'Second', preview: [] },
    ],
    onCopy,
    onStateChange: vi.fn(),
    onForceCancel: () => interceptor.forceCancel(),
    getPreference: async () => null,
    setPreference: vi.fn(),
  }));
  return { interceptor, onFlush, onCopy };
}

describe('TerminalInterceptor keyboard protocols', () => {
  it.each(['\x1b[1;3A', '\x1b[1;2D', '\x1b[1;2A', '\x1b[17~',
    '\x1b[38;72;0;1;258;1_', '\x1b[37;75;0;1;272;1_',
    '\x1b[38;72;0;1;272;1_', '\x1b[117;64;0;1;0;1_',
  ])('passes unconsumed input through: %j', (data) => {
    const { interceptor, onFlush } = setup();
    expect(interceptor.handleInput(data)).toEqual({ consumed: false });
    expect(onFlush).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'VT', trigger: '@', down: '\x1b[B', enter: '\r' },
    { name: 'Win32', trigger: '\x1b[50;3;64;1;16;1_', down: '\x1b[40;80;0;1;256;1_', enter: '\x1b[13;28;13;1;0;1_' },
  ])('preserves @ navigation and execution with $name input', async ({ trigger, down, enter }) => {
    const { interceptor, onCopy, onFlush } = setup();
    expect(interceptor.handleInput(trigger)).toEqual({ consumed: true });
    await vi.waitFor(() => expect(interceptor.getState().handlerState).toMatchObject({
      terminals: [{ panelId: 'one' }, { panelId: 'two' }],
    }));
    // Nothing is chosen until a key chooses, so the first Down lands on the first terminal.
    expect(interceptor.handleInput(down)).toEqual({ consumed: true });
    expect(interceptor.getState().handlerState).toMatchObject({ selectedIndex: 0 });
    expect(interceptor.handleInput(down)).toEqual({ consumed: true });
    expect(interceptor.handleInput(enter)).toEqual({ consumed: true });
    expect(onCopy).toHaveBeenCalledWith('two', 500, 'raw');
    expect(onFlush).not.toHaveBeenCalled();
  });

  it('ignores Win32 releases, modifier and lock keys while filtering, and flushes only text on Escape', () => {
    const { interceptor, onFlush } = setup();
    interceptor.handleInput('\x1b[50;3;64;1;16;1_');
    expect(interceptor.handleInput('\x1b[50;3;64;0;16;1_').consumed).toBe(true);
    expect(interceptor.handleInput('\x1b[16;42;0;0;0;1_').consumed).toBe(false);
    expect(interceptor.handleInput('\x1b[16;42;0;1;16;1_').consumed).toBe(false);
    expect(interceptor.handleInput('\x1b[20;58;0;1;128;1_').consumed).toBe(false);
    expect(interceptor.handleInput('\x1b[20;58;0;0;128;1_').consumed).toBe(false);
    interceptor.handleInput('\x1b[70;33;102;1;0;1_');
    expect(interceptor.getState().buffer).toBe('f');
    expect(interceptor.handleInput('\x1b[27;1;27;1;0;1_').consumed).toBe(true);
    expect(onFlush).toHaveBeenCalledWith('@f');
    expect(interceptor.getState().active).toBe(false);
    expect(interceptor.handleInput('\x1b[27;1;27;0;0;1_').consumed).toBe(true);
  });

  it('consumes Escape used to cancel the picker without sending a shell Meta prefix', () => {
    const { interceptor, onFlush } = setup();
    interceptor.handleInput('@');
    interceptor.handleInput('f');
    expect(interceptor.handleInput('\x1b')).toEqual({ consumed: true });
    expect(onFlush.mock.calls).toEqual([['@f']]);
    expect(interceptor.handleInput('x')).toEqual({ consumed: false });
  });

  it.each([
    'pasted text', '日本語', 'é', '\x03', '\x04', ' ',
    '\x1b[67;46;3;1;8;1_',
  ])('flushes the picker prefix once and forwards cancelling input unchanged: %j', (data) => {
    const { interceptor, onFlush } = setup();
    interceptor.handleInput('@');
    interceptor.handleInput('f');
    expect(interceptor.handleInput(data)).toEqual({ consumed: false });
    expect(onFlush.mock.calls).toEqual([['@f']]);
    expect(interceptor.getState().active).toBe(false);
  });

  it('preserves Backspace dismissal of an empty @ filter', () => {
    const { interceptor, onFlush } = setup();
    interceptor.handleInput('\x1b[50;3;64;1;16;1_');
    expect(interceptor.handleInput('\x1b[8;14;8;1;0;1_').consumed).toBe(true);
    expect(interceptor.getState().active).toBe(false);
    expect(onFlush).not.toHaveBeenCalled();
  });

  it('passes @ through when terminal references are turned off', () => {
    const { interceptor } = setup(false);
    expect(interceptor.handleInput('@')).toEqual({ consumed: false });
    expect(interceptor.getState().active).toBe(false);
  });

  it('does not activate @ for Alt+@ or a key release', () => {
    const { interceptor } = setup();
    expect(interceptor.handleInput('\x1b[50;3;64;1;18;1_').consumed).toBe(false);
    expect(interceptor.handleInput('\x1b[50;3;64;0;16;1_').consumed).toBe(false);
    expect(interceptor.getState().active).toBe(false);
  });
});

describe('an @ that belongs to the command', () => {
  /** What reaches the shell when these keys are typed one after another. */
  function typeKeys(keys: string[], characterBeforeCursor?: () => string) {
    const { interceptor, onFlush, onCopy } = setup(true, characterBeforeCursor);
    let sent = '';
    onFlush.mockImplementation((text: string) => { sent += text; });
    const type = (key: string) => { if (!interceptor.handleInput(key).consumed) sent += key; };
    return { interceptor, onCopy, type, run: async () => {
      for (const key of keys) {
        type(key);
        // The list of terminals loads while the person types.
        await Promise.resolve();
      }
      return sent;
    } };
  }

  it('runs a command that ends in @ on Enter', async () => {
    const { run, onCopy } = typeKeys([...'git show @', '\r']);
    expect(await run()).toBe('git show @\r');
    expect(onCopy).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'Left', keys: ['\x1b[D'] },
    { name: 'Right', keys: ['\x1b[C'] },
    { name: 'Tab', keys: ['\t'] },
    { name: 'a letter that is erased again', keys: ['f', '\x7f'] },
  ])('runs a command that ends in @ on Enter after $name, which chooses no terminal', async ({ keys }) => {
    const { interceptor, onCopy, type, run } = typeKeys([...keys, '\r']);
    for (const key of 'git show @') type(key);
    await vi.waitFor(() => expect(interceptor.getState().handlerState?.terminals).toHaveLength(2));
    expect(await run()).toBe('git show @\r');
    expect(onCopy).not.toHaveBeenCalled();
  });

  it('pastes with the lines and mode that Left, Right and Tab set once Down chooses a terminal', async () => {
    const { interceptor, onCopy, type } = typeKeys([]);
    type('@');
    await vi.waitFor(() => expect(interceptor.getState().handlerState?.terminals).toHaveLength(2));
    for (const key of ['\t', '\x1b[B', '\r']) type(key);
    expect(onCopy).toHaveBeenCalledWith('one', 500, 'embed');
  });

  it.each(['npm i foo@2', 'ssh me@first', 'git show HEAD@{1}'])('never opens the picker inside a word: %s', async (command) => {
    const { interceptor, onCopy, run } = typeKeys([...command, '\r']);
    expect(await run()).toBe(`${command}\r`);
    expect(interceptor.getState().active).toBe(false);
    expect(onCopy).not.toHaveBeenCalled();
  });

  it('reads the screen after a key such as Tab or an arrow, which can change the line', () => {
    const inWord = typeKeys([], () => 'o');
    inWord.type('\x1b[A');
    inWord.type('@');
    expect(inWord.interceptor.getState().active).toBe(false);

    const afterSpace = typeKeys([], () => ' ');
    afterSpace.type('\t');
    afterSpace.type('@');
    expect(afterSpace.interceptor.getState().active).toBe(true);
  });

  it('opens at the start of the line that Shift+Enter begins, which Pane sends itself', () => {
    const { interceptor, type } = typeKeys([], () => 's');
    for (const key of 'look at this') type(key);
    interceptor.noteSentByPane('\x1b\r');
    type('@');
    expect(interceptor.getState().active).toBe(true);
  });

  it('reads the screen after a key from a controller\'s key pad, and sends a held @ before it', async () => {
    const { interceptor, run, type } = typeKeys([], () => 'o');
    type(' ');
    type('@');
    expect(interceptor.getState().active).toBe(true);
    interceptor.noteSentByPane('\x1b[A');
    expect(await run()).toBe(' @');
    type('@');
    expect(interceptor.getState().active).toBe(false);
  });

  it('reads the screen first in a terminal drawn again, whose line may hold typed text', () => {
    // Typed `npm i foo`, opened another Pane and came back.
    const { interceptor, type } = typeKeys([], () => 'o');
    for (const key of '@2') type(key);
    expect(interceptor.getState().active).toBe(false);
  });

  it.each(['>', '$', ''])('opens right behind a prompt that ends in "%s"', (promptEnd) => {
    const { interceptor, type } = typeKeys([], () => promptEnd);
    type('@');
    expect(interceptor.getState().active).toBe(true);
  });

  it.each(['请看', 'これを', 'データ', 'レビュー', '見て、', '！', '（'])('opens right behind %s, as these languages put no space between words', (text) => {
    const typed = typeKeys([], () => 'o');
    typed.type(text);
    typed.type('@');
    expect(typed.interceptor.getState().active).toBe(true);

    const shown = typeKeys([], () => [...text].at(-1) ?? '');
    shown.type('@');
    expect(shown.interceptor.getState().active).toBe(true);
  });

  it.each(['é', 'ß', '한국어', 'Ａ', '２'])('stays plain right behind %s', (text) => {
    const { interceptor, type } = typeKeys([]);
    type(text);
    type('@');
    expect(interceptor.getState().active).toBe(false);
  });

  it('opens at the start of a line, and again after Escape and a space', () => {
    const { interceptor, type } = typeKeys([], () => 'o');
    for (const key of ['l', 's', '\r', '@']) type(key);
    expect(interceptor.getState().active).toBe(true);
    for (const key of ['\x1b', '@']) type(key);
    expect(interceptor.getState().active).toBe(false);
    for (const key of [' ', '@']) type(key);
    expect(interceptor.getState().active).toBe(true);
  });

  it('pastes the terminal that the typed text names', async () => {
    const { interceptor, onCopy, type } = typeKeys([]);
    type('@');
    await vi.waitFor(() => expect(interceptor.getState().handlerState?.terminals).toHaveLength(2));
    for (const key of ['s', 'e', '\r']) type(key);
    expect(onCopy).toHaveBeenCalledWith('two', 500, 'raw');
  });

  it('sends the text on when Enter comes before the terminals have loaded', () => {
    const { interceptor, onCopy, type } = typeKeys([]);
    for (const key of ['@', 'f', '\r']) type(key);
    expect(interceptor.getState().active).toBe(false);
    expect(onCopy).not.toHaveBeenCalled();
  });
});
