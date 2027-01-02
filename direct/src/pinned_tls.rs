//! TLS to a computer's own name, trusting only the key the device paired with.
//!
//! The Pane app's requests reach a loopback port as plain HTTP, and this end
//! opens TLS to the computer over the QUIC stream ([`crate::connect`]) or a TCP
//! connection to its address ([`crate::tunnel`]), so the computer's server and
//! its auth see the same connection on every path.

use std::sync::Arc;

use rustls::{
    CertificateError, ClientConfig, DigitallySignedStruct, Error, SignatureScheme,
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::{CryptoProvider, verify_tls12_signature, verify_tls13_signature},
    pki_types::{CertificateDer, ServerName, UnixTime},
};
use tokio_rustls::TlsConnector;

/// The key a computer must show.
#[derive(Debug, Clone, PartialEq)]
pub enum Pin {
    /// base64url (no padding) SHA-256 of its SubjectPublicKeyInfo DER, as
    /// pairing stores it.
    Fingerprint(String),
    /// The computer's id, all a pairing code names: the first 10 bytes of that
    /// hash in lowercase base32 (relay/src/id.rs).
    ComputerId(String),
}

impl Pin {
    fn accepts(&self, cert: &CertificateDer<'_>) -> Result<bool, Error> {
        let hash = key_hash(cert)?;
        Ok(match self {
            Pin::Fingerprint(pinned) => data_encoding::BASE64URL_NOPAD.encode(&hash) == *pinned,
            Pin::ComputerId(id) => {
                data_encoding::BASE32_NOPAD
                    .encode(&hash[..10])
                    .to_ascii_lowercase()
                    == *id
            }
        })
    }
}

/// Where a connection opens TLS: the computer's name (SNI) and its key.
#[derive(Clone)]
pub struct PinnedTls {
    pub connector: TlsConnector,
    pub server_name: ServerName<'static>,
}

impl PinnedTls {
    pub fn new(server_name: &str, pin: Pin) -> Result<PinnedTls, String> {
        let server_name = ServerName::try_from(server_name.to_string())
            .map_err(|e| format!("server name {server_name}: {e}"))?;
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let verifier = PinnedKey {
            pin,
            provider: provider.clone(),
        };
        let mut config = ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| e.to_string())?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(verifier))
            .with_no_client_auth();
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        Ok(PinnedTls {
            connector: TlsConnector::from(Arc::new(config)),
            server_name,
        })
    }
}

/// Whether a failed handshake means another server answered: its certificate is
/// on another key, or it couldn't prove it holds the key it showed.
pub fn is_wrong_key(error: &std::io::Error) -> bool {
    error
        .get_ref()
        .and_then(|e| e.downcast_ref::<Error>())
        .is_some_and(|e| matches!(e, Error::InvalidCertificate(_)))
}

/// SHA-256 of a certificate's SubjectPublicKeyInfo.
fn key_hash(cert: &CertificateDer<'_>) -> Result<Vec<u8>, Error> {
    let parsed = webpki::EndEntityCert::try_from(cert)
        .map_err(|_| Error::InvalidCertificate(CertificateError::BadEncoding))?;
    let digest = ring::digest::digest(
        &ring::digest::SHA256,
        parsed.subject_public_key_info().as_ref(),
    );
    Ok(digest.as_ref().to_vec())
}

#[derive(Debug)]
struct PinnedKey {
    pin: Pin,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for PinnedKey {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        if self.pin.accepts(end_entity)? {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(Error::InvalidCertificate(
                CertificateError::ApplicationVerificationFailure,
            ))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}
