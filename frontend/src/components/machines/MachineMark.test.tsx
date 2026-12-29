import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MachineMark, MachineRowMark, machineMarkTitle } from './MachineMark';

describe('MachineMark', () => {
  it('draws the letters on the machine colour in an 18px box for rows, which widens for wide letters', () => {
    const markup = renderToStaticMarkup(<MachineMark letters="TL" slot={2} size="row" />);
    expect(markup).toContain('min-width:18px;height:18px;padding-inline:1px;color:var(--color-machine-3)');
    expect(markup).toContain('>TL</span>');
  });

  it('reads a row mark as "on <name>" and titles it with the name and OS', () => {
    const markup = renderToStaticMarkup(<MachineRowMark machine={{ name: 'travel-laptop', letters: 'T', slot: 0 }} />);
    expect(markup).toMatch(/role="img" aria-label="on travel-laptop"/);
    expect(machineMarkTitle({ name: 'travel-laptop', os: 'macOS' })).toBe('travel-laptop · macOS');
    expect(machineMarkTitle({ name: 'cloud-vm', os: null })).toBe('cloud-vm');
    expect(markup).toContain('data-presence="solid"');
  });

  it('strikes through the row mark of a machine that stopped answering, and says offline in its label and title', () => {
    const markup = renderToStaticMarkup(<MachineRowMark machine={{ name: 'travel-laptop', letters: 'T', slot: 0 }} outage="offline" />);
    expect(markup).toMatch(/role="img" aria-label="on travel-laptop, offline"/);
    expect(markup).toContain('data-presence="struck"');
    // The line is drawn before the letters, so it runs behind them.
    expect(markup.indexOf('machine-mark-line')).toBeLessThan(markup.indexOf('>T</span>'));
    expect(markup.indexOf('machine-mark-line')).toBeGreaterThan(0);
    expect(machineMarkTitle({ name: 'travel-laptop', os: 'macOS' }, 'offline')).toBe('travel-laptop · macOS · offline');
    expect(machineMarkTitle({ name: 'cloud-vm', os: null }, 'offline')).toBe('cloud-vm · offline');
  });

  it('pulses the row mark of a machine that just stopped answering, and says reconnecting in its label and title', () => {
    const markup = renderToStaticMarkup(<MachineRowMark machine={{ name: 'travel-laptop', letters: 'T', slot: 0 }} outage="reconnecting" />);
    expect(markup).toMatch(/role="img" aria-label="on travel-laptop, reconnecting"/);
    expect(markup).toContain('data-presence="pulsing"');
    expect(machineMarkTitle({ name: 'travel-laptop', os: 'macOS' }, 'reconnecting')).toBe('travel-laptop · macOS · reconnecting');
  });
});
