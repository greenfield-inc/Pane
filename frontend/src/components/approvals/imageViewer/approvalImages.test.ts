// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { allImages, fileImage, opensFull, pageImages, placeOf, step } from './approvalImages';

const png = (name: string) => `data:image/png;base64,${btoa(name)}`;

describe('the images an approval viewer walks (D-680)', () => {
  it('takes a page\'s data images in page order, once each, with captions, and marks shrunk ones', () => {
    const html = `<!doctype html><body>
      <figure><img src="${png('a')}"><figcaption>  Sign-up   screen </figcaption></figure>
      <a href="#s1"><img src="${png('b')}" alt="Upgrade dialog"></a>
      <img src="${png('a')}" alt="the same picture again">
      <img src="${png('icon')}" width="16" height="16">
      <img src="${png('deco')}" role="presentation">
      <img src="https://example.com/remote.png">
      <img src="shots/never-inlined.png">
      <img src="${png('c')}" data-pane-original="shots/wide.png">
      <img src="${png('d')}">
    </body>`;
    const images = pageImages(html, 'Explainer', 'summary', { kind: 'summary' });
    expect(images.map((image) => image.caption)).toEqual(['Sign-up screen', 'Upgrade dialog', 'Explainer, image 3', 'Explainer, image 4']);
    expect(images.map((image) => image.src)).toEqual([png('a'), png('b'), png('c'), png('d')]);
    expect(images[2].original).toEqual({ source: { kind: 'summary' }, ref: 'shots/wide.png' });
    expect(images[0].original).toBeUndefined();
    expect(images.every((image) => image.tab === 'Explainer' && image.tabKey === 'summary')).toBe(true);
  });

  it('never runs or loads what the page holds', () => {
    // DOMParser documents run no script and load no image.
    const html = `<script>globalThis.ran = true</script><img src="${png('x')}" onerror="globalThis.ran = true">`;
    expect(pageImages(html, 'Plan', 'link:/p.html', { kind: 'link', path: '/p.html' })).toHaveLength(1);
    expect('ran' in globalThis).toBe(false);
  });

  it('an image file is one image; anything but a data image is none', () => {
    expect(fileImage(png('f'), 'shot.png', 'link:/shot.png')).toEqual([{ src: png('f'), caption: 'shot.png', tab: 'shot.png', tabKey: 'link:/shot.png' }]);
    expect(fileImage('https://example.com/x.png', 'x', 'k')).toEqual([]);
    expect(fileImage('data:text/html,<script>', 'x', 'k')).toEqual([]);
  });

  it('walks every tab in order, finds the clicked image in its own tab, and wraps', () => {
    const list = allImages([
      { tabKey: 'summary', images: [{ src: png('a'), caption: '', tab: 'Explainer', tabKey: 'summary' }] },
      { tabKey: 'link:/p.html', images: undefined },
      { tabKey: 'link:/q.html', images: [{ src: png('a'), caption: '', tab: 'Q', tabKey: 'link:/q.html' }, { src: png('b'), caption: '', tab: 'Q', tabKey: 'link:/q.html' }] },
    ]);
    expect(list).toHaveLength(3);
    expect(placeOf(list, 'link:/q.html', png('a'))).toBe(1);
    expect(placeOf(list, 'summary', png('b'))).toBe(-1);
    expect(step(2, 3, 1)).toBe(0);
    expect(step(0, 3, -1)).toBe(2);
    expect(step(0, 0, 1)).toBe(0);
  });

  it('a long screenshot opens at Full size; a normal one fits', () => {
    const viewer = { width: 1000, height: 700 };
    expect(opensFull({ width: 1440, height: 9000 }, viewer)).toBe(true);
    expect(opensFull({ width: 1440, height: 900 }, viewer)).toBe(false);
    // Small enough to show at its own size anyway.
    expect(opensFull({ width: 300, height: 3000 }, viewer)).toBe(false);
    expect(opensFull({ width: 0, height: 0 }, viewer)).toBe(false);
  });
});
