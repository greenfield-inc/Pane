import { describe, expect, it } from 'vitest';

import { withSummaryPolicy } from '@shared/utils/summaryPolicy';

import { tappedPicture, withPictureTaps } from './pagePictures';

const A = 'data:image/png;base64,AAAA';
const B = 'data:image/jpeg;base64,BBBB';
const labels = (html: string) => withPictureTaps(html).pictures.map(picture => picture.label);

describe('pictures a page offers to the viewer', () => {
  it('gives each picture a link of Pane’s own, the same one for a picture shown twice', () => {
    const page = withPictureTaps(`<p>Hi</p><img src="${A}" alt="Cart"><IMG src='${B}'><img src="${A}">`);
    expect(page.pictures).toEqual([{ src: A, label: 'Cart' }, { src: B, label: 'Picture 2' }]);
    expect([...page.html.matchAll(/<img usemap="#([^"]+)"/giu)].map(match => match[1])).toEqual(['pane-picture-0', 'pane-picture-1', 'pane-picture-0']);
    const [, second] = [...page.html.matchAll(/<area[^>]* href="([^"]+)"/gu)].map(match => match[1]);
    expect(tappedPicture(second)).toBe(1);
  });

  it('takes a picture from the page’s own lightbox link, never from a link to the web', () => {
    expect(labels(`<a href="#big"><img src="${A}" alt="thumb"></a><a href="https://example.com"><b>x</b><img src="${B}" alt="badge"></a>`)).toEqual(['thumb']);
    expect(labels(`<a href="https://example.com">x</a><img src="${A}" alt="after">`)).toEqual(['after']);
  });

  it('leaves icons, decoration, SVGs, addresses and what only looks like a picture alone', () => {
    const html = `<img src="${A}" width="16"><img src="${A}" aria-hidden="true"><img src="data:image/svg+xml,x"><img src="https://example.com/a.png"><!--<img src="${A}">--><textarea><img src="${A}"></textarea>`;
    expect(withPictureTaps(html)).toEqual({ html, pictures: [] });
  });

  it('keeps the page’s content policy first, and the original of a shrunk picture', () => {
    const html = withSummaryPolicy(`<img src="${A}" data-pane-original="shots/a&amp;b.png">`);
    const page = withPictureTaps(html);
    expect(page.html.startsWith(html.slice(0, html.indexOf('<img')))).toBe(true);
    expect(page.pictures[0].original).toBe('shots/a&b.png');
  });

  it('takes no other load for a tap', () => {
    expect(tappedPicture('https://example.com')).toBeUndefined();
    expect(tappedPicture('about:blank#pane-picture-0')).toBeUndefined();
  });
});
