/**
 * The profile photo allowlist (T-83 §5), ported from Agent Farm's `checkSvg` (agent-farm src/svg.ts,
 * 0.3.1) so Browse can check a photo it read from a source before showing it (T-164 P-11), as Agent
 * Farm checks installed photos. An SVG passes only when every part of it is understood and harmless;
 * when in doubt it is refused. Pane shows photos only as <img>, which runs no script and loads
 * nothing, as a second guard. Keep it in step with Agent Farm's when that changes.
 */

export const PHOTO_LIMIT_BYTES = 64 * 1024;

const ELEMENTS = new Set(['svg', 'g', 'defs', 'title', 'desc', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'linearGradient', 'radialGradient', 'stop', 'style', 'use']);
const NAMED = new Map([['script', 'a <script> element'], ['foreignObject', 'a <foreignObject> element'], ['image', 'an <image> element'], ['iframe', 'an <iframe> element'], ['a', 'an <a> link']]);
const ENTITIES = /&(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g;
const EXTERNAL_URL = /url\(\s*(?!['"]?#)/i;
const XML_ENTITIES = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]]);

/** Text as a consumer reads it: the five XML entities and character references decoded, so `&#x75;rl(` is `url(`. */
function decoded(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex: string) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)))
    .replace(/&#(\d{1,7});/g, (_, digits: string) => String.fromCodePoint(Math.min(Number(digits), 0x10ffff)))
    .replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => XML_ENTITIES.get(name) ?? '');
}

/** Why a style (a <style> body or a style attribute, decoded) is refused, or undefined. */
function styleProblem(css: string): string | undefined {
  if (css.includes('\\')) return 'a CSS escape';
  if (css.includes('@') && !/@import/i.test(css)) return 'an at-rule';
  if (css.includes('/*')) return 'a CSS comment';
  if (/@import/i.test(css)) return '@import';
  if (EXTERNAL_URL.test(css)) return 'an external url(';
  if (/image-set\s*\(|\bsrc\s*\(/i.test(css)) return 'image-set( or src(';
  const unknown = css.replace(/[\w\s#.,:;%()\-{}*>+~"'=!/]/g, '');
  if (unknown) return `the character ${JSON.stringify(unknown[0])}`;
  return undefined;
}

/** Why `content` isn't an SVG photo Agent Farm accepts, or undefined when it is one. */
export function svgPhotoProblem(content: Buffer): string | undefined {
  try {
    checkSvg(content);
    return undefined;
  } catch (error) {
    return error instanceof SvgRefused ? error.reason : 'it could not be read';
  }
}

class SvgRefused extends Error {
  constructor(readonly reason: string) {
    super(`The photo is refused: ${reason}`);
  }
}

function checkSvg(bytes: Buffer): void {
  const fail = (reason: string): never => { throw new SvgRefused(reason); };
  if (bytes.length > PHOTO_LIMIT_BYTES) fail(`it is ${bytes.length} bytes; the limit is ${PHOTO_LIMIT_BYTES} (64 KB)`);
  let text = '';
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { fail('it is not UTF-8 text, so not an SVG (photos are SVG only)'); }
  text = text.replace(/^﻿/, '');
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) fail('it has a DOCTYPE or entity declaration');
  if (/<!\[CDATA\[/i.test(text)) fail('it has a CDATA section');
  text = text.replace(/^\s*<\?xml[^?]*\?>/, '');
  if (/<\?/.test(text)) fail('it has a processing instruction');
  const rest = text.replace(/<!--[\s\S]*?-->/g, '');
  if (rest.includes('<!--')) fail('it has an unclosed comment');
  const tag = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[^\s=<>/"']+(?:\s*=\s*(?:"[^"<]*"|'[^'<]*'))?)*)\s*(\/?)>/y;
  const attribute = /\s+([^\s=<>/"']+)(?:\s*=\s*(?:"([^"<]*)"|'([^'<]*)'))?/g;
  const stack: string[] = [];
  let root: string | undefined;
  let viewBox = false;
  let index = 0;
  let inStyle = false;
  while (index < rest.length) {
    const next = rest.indexOf('<', index);
    const between = rest.slice(index, next < 0 ? rest.length : next);
    if (between.replace(ENTITIES, '').includes('&')) fail('it uses an entity other than the five XML ones or a character reference');
    if (inStyle) {
      const problem = styleProblem(decoded(between));
      if (problem) fail(`its <style> uses ${problem}`);
    }
    if (next < 0) {
      if (between.trim() && !stack.length) fail('it has text outside the <svg> element');
      break;
    }
    if (!stack.length && root && rest.slice(next).trim()) fail('it has content after the <svg> element');
    tag.lastIndex = next;
    const match = tag.exec(rest);
    if (!match) return fail('it has markup that is not a plain element tag');
    const [whole, closing, name, attributes, selfClosing] = match;
    index = next + whole.length;
    if (closing) {
      if (stack.pop() !== name) fail(`its </${name}> does not close the open element`);
      if (name === 'style') inStyle = false;
      continue;
    }
    const named = NAMED.get(name);
    if (named) fail(`it has ${named}`);
    if (!ELEMENTS.has(name)) fail(`it has a <${name}> element; photos allow only shapes, paths, text, groups, gradients, <title>, <defs>, <style> and internal <use>`);
    if (!root) {
      root = name;
      if (name !== 'svg') fail('its root element is not <svg>');
    } else if (!stack.length) {
      fail('it has more than one root element');
    }
    const seen = new Set<string>();
    for (const found of attributes.matchAll(attribute)) {
      const key = found[1];
      if (seen.has(key)) fail(`it repeats the ${key} attribute`);
      seen.add(key);
      const raw = found[2] ?? found[3] ?? '';
      const value = decoded(raw);
      const lower = key.toLowerCase();
      if (lower.startsWith('on')) fail(`it has an event attribute ${key}`);
      if (raw.replace(ENTITIES, '').includes('&')) fail(`its ${key} attribute uses an entity`);
      if (!/^[A-Za-z][\w:.-]*$/.test(key)) fail(`it has an attribute named ${JSON.stringify(key.slice(0, 40))}`);
      if (lower === 'xml:base') fail('it sets xml:base');
      if ((lower === 'href' || lower.endsWith(':href')) && !/^#[A-Za-z_][\w.-]*$/.test(value)) fail(`its ${key} points outside the file (${value.slice(0, 60)})`);
      if (/url\(/i.test(value) && /url\(/i.test(value.replace(/url\(\s*(['"]?)#[A-Za-z_][\w.-]*\1\s*\)/gi, ''))) fail(`its ${key} attribute uses a url( that is not a #fragment`);
      if (EXTERNAL_URL.test(value) || /javascript:/i.test(value)) fail(`its ${key} attribute loads an external url(`);
      if (lower === 'style') {
        const problem = styleProblem(value);
        if (problem) fail(`a style attribute uses ${problem}`);
      }
      if (name === 'svg' && stack.length === 0 && key === 'viewBox') viewBox = true;
    }
    if (!selfClosing) {
      stack.push(name);
      if (name === 'style') inStyle = true;
    } else if (!stack.length) {
      fail('its root <svg> element is empty');
    }
  }
  if (!root) fail('it has no <svg> element (photos are SVG only)');
  if (stack.length) fail(`its <${stack[stack.length - 1]}> element is never closed`);
  if (!viewBox) fail('its root <svg> has no viewBox');
}
