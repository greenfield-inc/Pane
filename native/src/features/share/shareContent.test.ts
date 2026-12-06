import { describe, expect, it } from 'vitest';

import { SHARE_TEXT_LIMIT, shareContent } from './shareContent';

describe('what Pane hands the share sheet', () => {
  it('shares a link as a link on the iPhone and as text on Android, which has no link field', () => {
    expect(shareContent({ url: 'https://example.com/docs' }, 'ios')).toEqual({ content: { url: 'https://example.com/docs' }, options: {} });
    expect(shareContent({ url: 'https://example.com/docs' }, 'android')).toEqual({ content: { message: 'https://example.com/docs' }, options: {} });
  });

  it('shares text under its title: a mail subject, and the Android sheet’s heading', () => {
    expect(shareContent({ title: 'src/app.ts', text: 'const a = 1;\n' }, 'android')).toEqual({
      content: { title: 'src/app.ts', message: 'const a = 1;\n' },
      options: { dialogTitle: 'src/app.ts', subject: 'src/app.ts' },
    });
  });

  it('shares nothing when there is nothing to share', () => {
    expect(shareContent({ text: '   \n' }, 'ios')).toBeNull();
    expect(shareContent({ url: '' }, 'android')).toBeNull();
  });

  it('keeps the end of text too long for a share intent, and says so', () => {
    const long = `${'a'.repeat(SHARE_TEXT_LIMIT)}THE END`;
    const content = shareContent({ text: long }, 'android')?.content;
    const message = content && 'message' in content ? content.message : '';
    expect(message.endsWith('THE END')).toBe(true);
    expect(message.startsWith('[Earlier text left out]\n')).toBe(true);
    expect(message.length).toBeLessThanOrEqual(SHARE_TEXT_LIMIT + 30);
  });
});
