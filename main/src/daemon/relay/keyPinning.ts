import { createHash, X509Certificate } from 'crypto';
import tls, { type PeerCertificate } from 'tls';
import { relayKeyMatchesId } from '../../../../shared/remoteClient/relay';

/** Base64url SHA-256 of the peer certificate's SubjectPublicKeyInfo. */
function certificateSpkiFingerprint(certificate: PeerCertificate): string {
  const key = new X509Certificate(certificate.raw).publicKey.export({ format: 'der', type: 'spki' });
  return createHash('sha256').update(key).digest('base64url');
}

/**
 * A certificate check that also requires the computer's own key: the base64url SHA-256 of its
 * SubjectPublicKeyInfo, saved when the device paired. A certificate issued to anyone else for
 * the same name is refused, so the relay operator cannot stand in for the computer.
 */
export function pinnedServerIdentity(fingerprint: string, label: string): (host: string, certificate: PeerCertificate) => Error | undefined {
  return (host, certificate) => {
    const identity = tls.checkServerIdentity(host, certificate);
    if (identity) return identity;
    return certificateSpkiFingerprint(certificate) === fingerprint
      ? undefined
      : new Error(`${label} presented a key it did not pair with, so Pane did not connect.`);
  };
}

/**
 * A certificate check for pairing before the full 256-bit key fingerprint is known: requires the
 * peer certificate's SPKI SHA-256 to match the 80-bit `computerId` in the pairing link, so a relay
 * holding a CA-signed certificate for `<id>.<domain>` with a different key cannot MITM pairing.
 */
export function pinnedComputerIdIdentity(
  computerId: string,
  label: string,
  onVerifiedFingerprint?: (fingerprint: string) => void,
): (host: string, certificate: PeerCertificate) => Error | undefined {
  return (host, certificate) => {
    const identity = tls.checkServerIdentity(host, certificate);
    if (identity) return identity;
    const fingerprint = certificateSpkiFingerprint(certificate);
    if (!relayKeyMatchesId({ id: computerId, fingerprint })) {
      return new Error(`${label} presented a key that does not match its computer id, so Pane did not connect.`);
    }
    onVerifiedFingerprint?.(fingerprint);
    return undefined;
  };
}
