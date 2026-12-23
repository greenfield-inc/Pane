const CHROME_TOKENS = /^(?:Mozilla|AppleWebKit|Chrome|Safari)\//;

/**
 * The user agent Chrome sends on this engine: Electron's, without the app and Electron/ tokens.
 * WhatsApp Web refuses a user agent with an app token before Chrome/ ("works with Google Chrome 100+").
 */
export function chromeUserAgent(electronUserAgent: string): string {
  return electronUserAgent.replace(/ [^\s()]+\/[^\s()]+/g, token => (CHROME_TOKENS.test(token.trim()) ? token : ''));
}
