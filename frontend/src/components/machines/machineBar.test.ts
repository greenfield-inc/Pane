import { describe, expect, it } from 'vitest';
import { machineBarStyle } from './machineBar';

describe('machineBarStyle', () => {
  it("names the slot's colour, and no wash", () => {
    expect(machineBarStyle(2)).toEqual({ '--pane-machine-color': 'var(--color-machine-3)' });
  });
});
