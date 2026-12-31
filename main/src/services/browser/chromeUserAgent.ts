const CHROME_TOKENS = /^(?:Mozilla|AppleWebKit|Chrome|Safari)\//;

/**
 * The user agent Chromium itself sends on this engine: Electron's, without the app and Electron/
 * tokens, and with the version reduced to its major number (the client hints carry the full one).
 * WhatsApp Web refuses a user agent with an app token before Chrome/ ("works with Google Chrome 100+").
 */
export function chromeUserAgent(electronUserAgent: string): string {
  return electronUserAgent
    .replace(/ [^\s()]+\/[^\s()]+/g, token => (CHROME_TOKENS.test(token.trim()) ? token : ''))
    .replace(/Chrome\/(\d+)[\d.]*/, 'Chrome/$1.0.0.0');
}
