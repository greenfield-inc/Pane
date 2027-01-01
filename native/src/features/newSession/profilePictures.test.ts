import { describe, expect, it } from 'vitest';

import { unwrap } from '@/daemon/invoke';

import { drawsQuickly, picturesMayCome, picturesRetryMs, profilePicture } from './profilePictures';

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

describe('a picture that repeats parts of itself', () => {
  const picture = (body: string) => `<svg viewBox="0 0 9 9" id="root">${body}</svg>`;
  const ten = (href: string) => `<use href="#${href}"/>`.repeat(10);

  it('is drawn when its parts use nothing themselves', () => {
    expect(drawsQuickly(picture('<defs><linearGradient id="b" href="#a"/><g id="eye"><circle r="1" fill="url(#b)"/></g></defs><g id="face"><use href="#eye"/><use xlink:href="#eye" x="4"/></g>'))).toBe(true);
  });

  it('shows initials when a used part uses another, directly or through a chain', () => {
    const levels = Array.from({ length: 12 }, (_, at) => `<g id="l${at + 1}">${ten(`l${at}`)}</g>`).join('');
    const bomb = picture(`<defs><rect id="l0" width="1" height="1"/>${levels}</defs><use href="#l12"/>`);
    expect(bomb.length).toBeLessThan(3_000);
    expect(profilePicture({ profiles: { 'acme/bomb': `data:image/svg+xml;base64,${Buffer.from(bomb).toString('base64')}` } }, 'acme/bomb')).toBeUndefined();
    for (const nested of [
      '<g id="a"><g><use href="#b"/></g></g><g id="b"/><use href="#a"/>',
      `<g id='a'><use xlink:href='#b'></use></g><use href='#a'/>`,
      '<use id="a" href="#b"/><use href="#a"/>',
      '<g id="a"><use href="#a"/></g>',
      '<use href="#root"/>',
      '<g data-x="a>b" id="a"><use href="#b"/></g><use href="#a"/>',
      '<use href="#&#97;"/>',
      '<g id="a"><use href="#b"/></g><use xlink-href="#a"/>',
      '<g id="a"><use xlinkHref="#b"/></g><use xlinkHref="#a"/>',
      '<g id="&#97;"><use href="#b"/></g><use href="#a"/>',
    ]) expect(drawsQuickly(picture(nested)), nested).toBe(false);
  });

  it('is refused when markup could hide a part from the check', () => {
    const nest = '<g id="a"><use href="#b"/></g><g id="b"/><use href="#a"/>';
    for (const hidden of [
      `<g d="<!--"/>${nest}<g d="-->"/>`,
      `<![CDATA[<!--]]>${nest}<![CDATA[-->]]>`,
      `<!-->${nest}<!-- -->`,
      `<!--->${nest}<!-- -->`,
      `<!-- a -- b -->${nest}`,
      `<!-- a --->${nest}`,
      `<!-- a face -->${nest}`,
      `<!--${nest}`,
      '<g id="a" d="<"><use href="#b"/></g><g id="b"/><use href="#a"/>',
      '<g id="a"><!DOCTYPE </g><use href="#b"/></g><g id="b"/><use href="#a"/>',
    ]) expect(drawsQuickly(picture(hidden)), hidden).toBe(false);
    // Refused for this markup alone, with nothing repeated.
    for (const alone of ['<!-- a -- b --><path/>', '<![CDATA[a]]><path/>', '<!DOCTYPE svg><path/>', '<path d="<"/>']) expect(drawsQuickly(picture(alone)), alone).toBe(false);
  });

  it.each([
    ['Illustrator', `<?xml version="1.0" encoding="utf-8"?>\n<!-- Generator: Adobe Illustrator 27.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->\n${picture('<path/>')}\n`],
    ['Sketch', `<?xml version="1.0" encoding="UTF-8"?>\n${picture('\n  <!-- Generator: Sketch 52.6 (67491) - http://www.bohemiancoding.com/sketch -->\n  <title>face</title>\n  <path/>\n')}`],
  ])('is drawn with the comment %s writes', (_, exported) => {
    expect(profilePicture({ profiles: { 'acme/exported': `data:image/svg+xml;base64,${Buffer.from(exported).toString('base64')}` } }, 'acme/exported')).toBe(exported);
  });

  it('is itself quick on a picture written to slow it down', () => {
    const started = performance.now();
    drawsQuickly(picture(`<g ${'a'.repeat(60_000)}/>`));
    drawsQuickly(picture('<a'.repeat(30_000)));
    for (const part of ['<!--', '<!-- a', '<!-- -a', '-a', '- ']) {
      drawsQuickly(picture(part.repeat(60_000 / part.length)));
      drawsQuickly(picture(`<!--${part.repeat(60_000 / part.length)}`));
    }
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('shows initials when one big part is repeated too often', () => {
    expect(drawsQuickly(picture(`<g id="a">${'<path/>'.repeat(1_000)}</g>${ten('a')}${ten('a')}`))).toBe(false);
  });
});

it('asks again after a failed read, never after an answer, nor a computer without pictures or with Profiles off', () => {
  const failure = (response: unknown) => {
    try {
      unwrap(response, 'profiles:photos');
      return null;
    } catch (error) {
      return error as Error;
    }
  };
  expect(picturesRetryMs(failure({ success: false, error: 'Profiles could not be listed' }))).toBeGreaterThan(0);
  expect(picturesRetryMs(failure({ success: true, data: { profiles: {} } }))).toBe(false);
  const real = new Error('did not answer');
  expect(picturesRetryMs(real, 5)).toBeGreaterThan(Number(picturesRetryMs(real, 4)));
  // What a computer answers however often it is asked.
  const never = [
    new Error('No Pane daemon command registered for channel "profiles:photos". This Pane does not have that command.'),
    failure({ success: false, error: 'Profiles is off on this computer. Turn it on in Settings > Advanced > Experimental > Profiles.' }),
  ];
  for (const error of never) {
    expect(picturesMayCome(error), error?.message).toBe(false);
    expect(picturesRetryMs(error), error?.message).toBe(false);
  }
  expect(picturesMayCome(failure({ success: false, error: 'Pane couldn\'t read the profile pictures on this computer.' }))).toBe(true);
});
