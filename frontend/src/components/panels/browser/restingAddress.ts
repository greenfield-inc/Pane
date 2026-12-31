import { isLoopbackHostname } from '../../../../../shared/utils/browserUrl';

/** An address as the bar shows it until it is clicked: the site bright, everything else dimmed. */
export interface RestingAddress {
  /** Shown only when the page isn't https: `http://` on a site that isn't on this computer. */
  scheme: string;
  site: string;
  rest: string;
}

/**
 * The parts come from the URL parser, never from the text, so the site is the one the page is on:
 * `https://bank.example@evil.example/` shows evil.example.
 */
export function restingAddress(address: string): RestingAddress {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return { scheme: '', site: address, rest: '' };
  }
  if (url.protocol === 'file:') {
    const cut = url.pathname.lastIndexOf('/');
    const name = url.pathname.slice(cut + 1);
    const folder = `${url.host}${url.pathname.slice(url.host ? 0 : 1, cut)}`;
    return name ? { scheme: '', site: name, rest: folder && ` in ${folder}` } : { scheme: '', site: address, rest: '' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { scheme: '', site: url.protocol, rest: address.slice(url.protocol.length) };
  const path = `${url.pathname}${url.search}${url.hash}`;
  return {
    scheme: url.protocol === 'http:' && !isLoopbackHostname(url.hostname) ? 'http://' : '',
    // "www." goes only where a whole domain is left after it.
    site: url.host.replace(/^www\.(?=[^.]+\.)/, ''),
    rest: path === '/' ? '' : path,
  };
}
