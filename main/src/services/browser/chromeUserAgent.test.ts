import { describe, expect, it } from 'vitest';
import { chromeUserAgent } from './chromeUserAgent';

describe('chromeUserAgent', () => {
  it("matches desktop Chrome's user agent on macOS", () => {
    expect(chromeUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Pane/2.4.282 Chrome/150.0.7871.250 Electron/43.8.3 Safari/537.36'))
      .toBe('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.7871.250 Safari/537.36');
  });

  it('drops a dev build app name and keeps the Windows platform', () => {
    expect(chromeUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) pane-dev/0.0.1 Chrome/150.0.7871.250 Electron/43.8.3 Safari/537.36'))
      .toBe('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.7871.250 Safari/537.36');
  });
});
