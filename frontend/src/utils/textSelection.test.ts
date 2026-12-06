import { describe, expect, it } from 'vitest';
import { selectsText } from './textSelection';

const inside = () => true;
const nothingInside = () => false;
const at = (x: number, detail = 1) => ({ x, y: 10, detail });

describe('selectsText (T-180)', () => {
  it('a drag that selected the control\'s words is not a press', () => {
    expect(selectsText({ x: 10, y: 10 }, at(120), inside)).toBe(true);
  });

  it('a plain click presses, even with an earlier selection inside still showing', () => {
    expect(selectsText({ x: 10, y: 10 }, at(11), inside)).toBe(false);
    expect(selectsText(undefined, at(11), inside)).toBe(false);
  });

  it('a drag that selected nothing in the control still presses', () => {
    expect(selectsText({ x: 10, y: 10 }, at(120), nothingInside)).toBe(false);
  });

  it('the double click that selects a word is not a second press', () => {
    expect(selectsText({ x: 10, y: 10 }, at(10, 2), inside)).toBe(true);
  });

  it('a key press always presses', () => {
    expect(selectsText({ x: 0, y: 10 }, at(120, 0), inside)).toBe(false);
  });
});
