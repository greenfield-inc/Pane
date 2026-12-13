import { expect, it } from 'vitest';

import { profilePicture } from './profilePictures';

const svg = '<svg viewBox="0 0 1 1"><title>Zoë</title></svg>';
const pictures = { profiles: { 'acme/writer': `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`, 'acme/png': 'data:image/png;base64,AAAA', 'acme/bad': 'data:image/svg+xml;base64,%%%' } };

it('reads a profile\'s picture, whichever variant it runs', () => {
  expect(profilePicture(pictures, 'acme/writer')).toBe(svg);
  expect(profilePicture(pictures, 'acme/writer:fast')).toBe(svg);
});

it('leaves the initials when there is no picture it can draw', () => {
  expect(profilePicture(undefined, 'acme/writer')).toBeUndefined();
  for (const ref of [undefined, 'acme/other', 'acme/png', 'acme/bad']) expect(profilePicture(pictures, ref)).toBeUndefined();
});
