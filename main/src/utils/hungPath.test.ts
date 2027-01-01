import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkUnlessHung } from './hungPath';

describe('checkUnlessHung', () => {
  const wake: Array<() => void> = [];
  const hang = () => new Promise<boolean>(resolve => { wake.push(() => resolve(true)); });
  const there = async () => true;
  const timedOut = async (answer: Promise<boolean | 'hung' | 'busy'>) => {
    await vi.advanceTimersByTimeAsync(3_000);
    return answer;
  };

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(async () => {
    wake.splice(0).forEach(resolve => resolve());
    await vi.advanceTimersByTimeAsync(0);
    vi.useRealTimers();
  });

  it.each([
    ['a Windows system drive', 'C:\\Users\\x\\share', 'C:\\Users\\x\\repo'],
    ['another Windows drive', 'D:\\share', 'D:\\repo'],
    ['a Mac or Linux disk', '/Users/x/share', '/Users/x/repo'],
  ])('a hung folder on %s leaves its other folders answering', async (_disk, hung, good) => {
    expect(await timedOut(checkUnlessHung(hung, hang))).toBe('hung');
    expect(await checkUnlessHung(good, there)).toBe(true);
    const again = vi.fn(there);
    expect(await checkUnlessHung(hung, again)).toBe('hung');
    expect(again).not.toHaveBeenCalled();
  });

  it.each([
    ['a Windows share', '\\\\nas\\work\\a', '\\\\nas\\work\\b'],
    ['a mounted volume', '/Volumes/work/a', '/Volumes/work/b'],
  ])('%s hangs as one, so only one check waits on it', async (_disk, first, second) => {
    expect(await timedOut(checkUnlessHung(first, hang))).toBe('hung');
    const other = vi.fn(there);
    expect(await checkUnlessHung(second, other)).toBe('hung');
    expect(other).not.toHaveBeenCalled();
  });

  it('checks nothing more while two disks are hung, and starts again when they answer', async () => {
    expect(await timedOut(checkUnlessHung('/Volumes/a', hang))).toBe('hung');
    expect(await timedOut(checkUnlessHung('/Volumes/b', hang))).toBe('hung');
    expect(await checkUnlessHung('/Users/x/repo', there)).toBe('busy');
    wake.splice(0).forEach(resolve => resolve());
    await vi.advanceTimersByTimeAsync(0);
    expect(await checkUnlessHung('/Users/x/repo', there)).toBe(true);
    expect(await checkUnlessHung('/Volumes/a', there)).toBe(true);
  });
});
