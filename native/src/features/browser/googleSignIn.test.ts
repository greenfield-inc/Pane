import { describe, expect, it } from 'vitest';

import { isGoogleSignIn } from './googleSignIn';

describe('isGoogleSignIn', () => {
  it('is true on Google’s sign-in pages, passkey challenge included', () => {
    expect(isGoogleSignIn('https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Frungrain.com%2Fw%2Fabc&flowName=GlifWebSignIn')).toBe(true);
    expect(isGoogleSignIn('https://accounts.google.com/v3/signin/challenge/pk?TL=AB12&flowName=GlifWebSignIn')).toBe(true);
    expect(isGoogleSignIn('https://accounts.google.com/o/oauth2/v2/auth?client_id=123.apps.googleusercontent.com&redirect_uri=https%3A%2F%2Frungrain.com%2Fauth')).toBe(true);
  });

  it('is false once the page leaves Google sign-in', () => {
    expect(isGoogleSignIn('https://rungrain.com/w/abc')).toBe(false);
    expect(isGoogleSignIn('https://www.google.com/search?q=accounts.google.com')).toBe(false);
    expect(isGoogleSignIn('https://myaccount.google.com/security')).toBe(false);
  });

  it('is false for look-alike hosts and non-https addresses', () => {
    expect(isGoogleSignIn('https://accounts.google.com.example.net/signin')).toBe(false);
    expect(isGoogleSignIn('http://accounts.google.com/signin')).toBe(false);
    expect(isGoogleSignIn('not a url')).toBe(false);
    expect(isGoogleSignIn('')).toBe(false);
  });
});
