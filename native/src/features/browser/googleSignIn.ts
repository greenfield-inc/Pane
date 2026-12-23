/**
 * Whether `url` is Google's sign-in. The app's web view can't reach this phone's passkeys for
 * google.com (iOS gives them only to browsers and the app's own domains), so a passkey sign-in
 * there fails; the phone's browser has them.
 */
export function isGoogleSignIn(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'accounts.google.com';
  } catch {
    return false;
  }
}
