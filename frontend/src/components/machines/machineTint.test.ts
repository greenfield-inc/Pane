import { describe, expect, it } from 'vitest';
import { machineRuns, machineTintStyle } from './machineTint';

describe('machineRuns', () => {
  it('joins rows of one machine next to each other into a run with rounded ends', () => {
    const rows = ['a', 'a', 'a', 'b', 'a'].map((machineId) => ({ machineId }));
    expect(machineRuns(rows)).toEqual(['first', 'middle', 'last', 'only', 'only']);
  });

  it('ends a run at a row that shows a group under it', () => {
    expect(machineRuns([{ machineId: 'a' }, { machineId: 'a', breakAfter: true }, { machineId: 'a' }])).toEqual(['first', 'last', 'only']);
  });

  it('has nothing to say of an empty list', () => {
    expect(machineRuns([])).toEqual([]);
  });
});

describe('machineTintStyle', () => {
  it("names the slot's colour and tint tokens", () => {
    expect(machineTintStyle(2)).toEqual({ '--pane-machine-tint': 'var(--color-machine-3)', '--pane-machine-wash': 'var(--color-machine-3-tint)' });
  });
});
