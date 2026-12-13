import { describe, expect, it } from 'vitest';
import { drawnFromHost, mountsThisComputersTabs } from './browserWatch';

describe("what the window tells main about this computer's held tabs (#1961)", () => {
  it('says nothing until it knows which computer it shows', () => {
    expect(mountsThisComputersTabs(false, 'local')).toBeUndefined();
    expect(mountsThisComputersTabs(false, 'remote')).toBeUndefined();
  });

  it('mounts them while it shows this computer', () => {
    expect(mountsThisComputersTabs(true, 'local')).toBe(true);
  });

  it('does not mount them while it shows another computer, so main loads their pages itself', () => {
    expect(mountsThisComputersTabs(true, 'remote')).toBe(false);
  });
});

describe('which tabs the window draws from frames', () => {
  const own = { signInPopup: false, hosted: false, remote: false, held: false };

  it("mounts a tab's own page while it shows this computer", () => {
    expect(drawnFromHost(own)).toBe(false);
    expect(drawnFromHost({ ...own, held: true })).toBe(false);
  });

  it('draws a page main hosts as a stream, and never mounts a second page for it', () => {
    expect(drawnFromHost({ ...own, hosted: true, held: true })).toBe(true);
    expect(drawnFromHost({ ...own, hosted: true, held: true, remote: true })).toBe(true);
  });

  it("streams the other computer's tabs, and keeps this computer's held tabs as its own pages", () => {
    expect(drawnFromHost({ ...own, remote: true })).toBe(true);
    expect(drawnFromHost({ ...own, remote: true, held: true })).toBe(false);
  });

  it('streams a sign-in popup, whose page lives in a hidden window on its host', () => {
    expect(drawnFromHost({ ...own, signInPopup: true })).toBe(true);
  });
});
