import { createHash } from 'crypto';
import { getDomain } from 'tldts';
import { PaneError } from '../../../../shared/paneError';

type Cookie = Pick<Electron.Cookie, 'domain' | 'name' | 'path' | 'expirationDate'>;
type Change = (event: Electron.Event, cookie: Cookie, cause: string, removed: boolean) => void;

export interface BrowserCookies {
  get(filter: Electron.CookiesGetFilter): Promise<Cookie[]>;
  on(event: 'changed', listener: Change): void;
  off(event: 'changed', listener: Change): void;
}

function domain(host: string): string | null {
  return getDomain(host.replace(/^\./, ''), { allowPrivateDomains: true, extractHostname: false });
}

function matches(url: string | undefined, site: string): boolean {
  const page = url && URL.parse(url);
  return !!page && (page.protocol === 'http:' || page.protocol === 'https:') && domain(page.hostname) === site;
}

// Electron exposes expiry but no creation time. Remember only when each cookie was set
// during this run. A cookie carried over from a previous run has unknown age.
export function browserSignIn(cookies: BrowserCookies) {
  const setAt = new Map<string, number>();
  const key = (cookie: Cookie) => createHash('sha256').update(JSON.stringify([cookie.domain, cookie.path, cookie.name])).digest('hex');
  const changed: Change = (_event, cookie, _cause, removed) => {
    if (removed) setAt.delete(key(cookie));
    else setAt.set(key(cookie), Date.now());
  };
  cookies.on('changed', changed);

  return {
    dispose: () => cookies.off('changed', changed),
    async check(input: string, tabs: () => { id: string; url?: string }[]) {
      const host = /^[^\s/:@?#\\]+$/u.test(input) && URL.parse(`https://${input}`)?.hostname;
      const site = host && domain(host);
      if (!site) throw new PaneError('ERR_BROWSER_INVALID_REQUEST', 'The sign-in check needs a site domain. Nothing was read.', 'Pass --site example.com.');
      // Electron's domain filter misses host-only cookies on subdomains.
      const all = await cookies.get({}).catch(() => {
        throw new PaneError('ERR_BROWSER_COOKIES', 'Pane could not check browser cookies. Nothing changed.', 'Try the check again on this computer.');
      });
      const now = Date.now();
      let hasCookie = false;
      let newest = 0;
      for (const cookie of all) {
        if (!cookie.domain || (cookie.expirationDate !== undefined && cookie.expirationDate <= now / 1000)) continue;
        if (domain(cookie.domain) !== site) continue;
        hasCookie = true;
        newest = Math.max(newest, setAt.get(key(cookie)) ?? 0);
      }
      const tabIds = tabs().filter(tab => matches(tab.url, site)).map(tab => tab.id);
      return { hasCookie, newestCookieAgeSeconds: newest ? Math.max(0, Math.floor((now - newest) / 1000)) : null, tabIds };
    },
  };
}
