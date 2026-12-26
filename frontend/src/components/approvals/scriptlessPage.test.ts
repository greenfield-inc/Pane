// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { scriptlessClick } from './scriptlessPage';

const png = `data:image/png;base64,${btoa('shot')}`;

/** A click on `target`, as the frame's page would dispatch it, and the page's address bar. */
function click(target: Element, init: MouseEventInit = {}) {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
  Object.defineProperty(event, 'target', { value: target });
  return { event, page: { location: { hash: '' } } };
}

function element<Kind extends Element>(selector: string, kind: new () => Kind): Kind {
  const found = document.querySelector(selector);
  if (!(found instanceof kind)) throw new Error(`no ${selector}`);
  return found;
}

/** An image laid out at `size` px square (happy-dom lays nothing out). */
function sized(selector: string, size: number): HTMLImageElement {
  const image = element(selector, HTMLImageElement);
  image.getBoundingClientRect = () => DOMRect.fromRect({ width: size, height: size });
  return image;
}

afterEach(() => { document.body.innerHTML = ''; });

describe('an approval page with scripts off (the web app, D-680)', () => {
  it('a # link stays in the page: its fragment is set from Pane, never followed (which blanked the page)', () => {
    document.body.innerHTML = '<a href="#s0"><img alt="thumb"></a><section id="s0">big</section>';
    const { event, page } = click(sized('img', 200));
    expect(scriptlessClick(event, page)).toBeUndefined();
    expect(event.defaultPrevented).toBe(true);
    expect(page.location.hash).toBe('s0');
  });

  it('a link that leaves the page opens per Settings > Links; a file beside it is asked of Pane, a script link is nothing', () => {
    document.body.innerHTML = '<a id="pr" href="https://github.com/x/pull/1">PR</a><a id="other" href="other.html">other</a><a id="js" href="javascript:alert(1)">js</a>';
    const outside = click(element('#pr', HTMLAnchorElement), { metaKey: true });
    expect(scriptlessClick(outside.event, outside.page)).toEqual({ kind: 'open-link', url: 'https://github.com/x/pull/1', swap: true });
    for (const [id, asked] of [['#other', { kind: 'open-page', href: 'other.html' }], ['#js', undefined]] as const) {
      const { event, page } = click(element(id, HTMLAnchorElement));
      expect(scriptlessClick(event, page)).toEqual(asked);
      expect(event.defaultPrevented).toBe(true);
    }
  });

  it('an image map\'s area and an SVG\'s link don\'t navigate the frame either', () => {
    document.body.innerHTML = '<map><area id="area" href="https://example.com/a"></map><svg><a id="svg" xlink:href="https://example.com/b"><text>go</text></a></svg>';
    for (const [id, url] of [['#area', 'https://example.com/a'], ['#svg', 'https://example.com/b']]) {
      const { event, page } = click(element(id, Element));
      expect(scriptlessClick(event, page)).toEqual({ kind: 'open-link', url, swap: false });
      expect(event.defaultPrevented).toBe(true);
    }
  });

  it('a plain image opens Pane\'s viewer; an icon, a modified click or an image in a button doesn\'t', () => {
    document.body.innerHTML = `<img id="big" src="${png}" data-pane-original="shots/a.png"><img id="icon" src="${png}"><button><img id="in-button" src="${png}"></button>`;
    const big = sized('#big', 400);
    const opened = click(big);
    expect(scriptlessClick(opened.event, opened.page)).toEqual({ kind: 'open-image', src: png, index: 0, original: 'shots/a.png' });

    const icon = click(sized('#icon', 16));
    expect(scriptlessClick(icon.event, icon.page)).toBeUndefined();
    const modified = click(big, { shiftKey: true });
    expect(scriptlessClick(modified.event, modified.page)).toBeUndefined();
    const inButton = click(sized('#in-button', 400));
    expect(scriptlessClick(inButton.event, inButton.page)).toBeUndefined();
  });

  it('an image that isn\'t a data image never opens', () => {
    document.body.innerHTML = '<img src="https://example.com/a.png">';
    const remote = click(sized('img', 400));
    expect(scriptlessClick(remote.event, remote.page)).toBeUndefined();
  });
});
