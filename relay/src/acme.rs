//! The relay's own certificate for <D> and <region>.relay.<D> from an ACME CA
//! (Let's Encrypt by default), proven with DNS-01 through the DNS helpers.
//! Renewed when a third of its lifetime is left and swapped in without a restart.

use crate::Error;
use crate::registry::AcmeTxt;
use crate::state::State;
use crate::tls;
use instant_acme::{
    Account, AccountCredentials, AuthorizationStatus, ChallengeType, Identifier, NewAccount,
    NewOrder, OrderStatus, RetryPolicy,
};
use rustls::sign::CertifiedKey;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const RETRY_MIN: Duration = Duration::from_secs(60);
const RETRY_MAX: Duration = Duration::from_secs(3600);
const ISSUE_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const POLL_TIMEOUT: Duration = Duration::from_secs(120);

fn jittered(base: Duration) -> Duration {
    let mut buf = [0u8; 8];
    if getrandom::fill(&mut buf).is_err() {
        return base;
    }
    let frac = (u64::from_le_bytes(buf) as f64) / (u64::MAX as f64);
    let factor = 0.8 + frac * 0.4;
    Duration::from_secs_f64((base.as_secs_f64() * factor).max(0.001))
}

pub struct Acme {
    pub cache: PathBuf,
    pub directory: String,
    pub email: Option<String>,
    /// A PEM file whose first certificate is the only root trusted for the CA (tests).
    pub ca: Option<PathBuf>,
    pub names: Vec<String>,
}

impl Acme {
    fn cert_path(&self) -> PathBuf {
        self.cache.join("cert.pem")
    }

    fn key_path(&self) -> PathBuf {
        self.cache.join("key.pem")
    }

    /// The cached certificate, or a self-signed stand-in until the first one arrives.
    pub fn initial(&self) -> Result<CertifiedKey, Error> {
        if let (Ok(chain), Ok(key)) = (
            std::fs::read(self.cert_path()),
            std::fs::read(self.key_path()),
        ) && let Ok(key) = tls::certified_key_pem(&chain, &key)
        {
            return Ok(key);
        }
        Ok(tls::self_signed(self.names.clone())?.0)
    }

    /// When the cached certificate needs renewing: a third of its lifetime before
    /// it expires. Now when there is none or it does not cover every name.
    fn renew_at(&self) -> SystemTime {
        let now = SystemTime::now();
        let Ok(pem) = std::fs::read(self.cert_path()) else {
            return now;
        };
        let Ok((_, pem)) = x509_parser::pem::parse_x509_pem(&pem) else {
            return now;
        };
        let Ok(cert) = pem.parse_x509() else {
            return now;
        };
        let covered = cert
            .subject_alternative_name()
            .ok()
            .flatten()
            .map(|san| {
                let dns: Vec<&str> = san
                    .value
                    .general_names
                    .iter()
                    .filter_map(|n| match n {
                        x509_parser::extensions::GeneralName::DNSName(d) => Some(*d),
                        _ => None,
                    })
                    .collect();
                self.names.iter().all(|n| dns.contains(&n.as_str()))
            })
            .unwrap_or(false);
        if !covered {
            return now;
        }
        let validity = cert.validity();
        let (from, until) = (
            validity.not_before.timestamp(),
            validity.not_after.timestamp(),
        );
        let renew = until - (until - from) / 3;
        UNIX_EPOCH + Duration::from_secs(renew.max(0) as u64)
    }
}

/// Keeps the certificate fresh for as long as the relay runs.
pub async fn run(state: Arc<State>, cert: Arc<tls::Cert>, acme: Acme) {
    run_with_timeouts(
        state,
        cert,
        acme,
        ISSUE_TIMEOUT,
        REQUEST_TIMEOUT,
        POLL_TIMEOUT,
        RETRY_MIN,
    )
    .await;
}

async fn run_with_timeouts(
    state: Arc<State>,
    cert: Arc<tls::Cert>,
    acme: Acme,
    issue_timeout: Duration,
    request_timeout: Duration,
    poll_timeout: Duration,
    retry_min: Duration,
) {
    let mut backoff = retry_min;
    loop {
        let wait = acme
            .renew_at()
            .duration_since(SystemTime::now())
            .unwrap_or_default();
        tokio::select! {
            _ = state.shutdown.cancelled() => return,
            _ = tokio::time::sleep(wait) => {}
        }
        let issued = tokio::select! {
            _ = state.shutdown.cancelled() => return,
            r = tokio::time::timeout(
                issue_timeout,
                issue_with_timeouts(&state, &acme, request_timeout, poll_timeout),
            ) => r,
        };
        match issued {
            Ok(Ok(key)) => {
                cert.set(key);
                backoff = retry_min;
                tracing::info!(names = ?acme.names, "relay certificate issued");
            }
            Ok(Err(e)) => {
                let delay = jittered(backoff);
                tracing::warn!(error = %e, retry_secs = delay.as_secs(), "relay certificate failed");
                tokio::select! {
                    _ = state.shutdown.cancelled() => return,
                    _ = tokio::time::sleep(delay) => {}
                }
                backoff = (backoff * 2).min(RETRY_MAX);
            }
            Err(_) => {
                let delay = jittered(backoff);
                tracing::warn!(
                    retry_secs = delay.as_secs(),
                    "relay certificate issuance timed out"
                );
                tokio::select! {
                    _ = state.shutdown.cancelled() => return,
                    _ = tokio::time::sleep(delay) => {}
                }
                backoff = (backoff * 2).min(RETRY_MAX);
            }
        }
    }
}

async fn issue_with_timeouts(
    state: &State,
    acme: &Acme,
    request_timeout: Duration,
    poll_timeout: Duration,
) -> Result<CertifiedKey, Error> {
    let account = tokio::time::timeout(request_timeout, account(acme))
        .await
        .map_err(|_| "ACME account request timed out")??;
    let ids: Vec<Identifier> = acme
        .names
        .iter()
        .map(|n| Identifier::Dns(n.clone()))
        .collect();
    let mut order = tokio::time::timeout(request_timeout, account.new_order(&NewOrder::new(&ids)))
        .await
        .map_err(|_| "ACME new_order timed out")??;
    let mut published = Vec::new();
    let result = async {
        let mut authorizations = order.authorizations();
        while let Some(authz) = tokio::time::timeout(request_timeout, authorizations.next())
            .await
            .map_err(|_| "ACME authorization fetch timed out")?
        {
            let mut authz = authz?;
            match authz.status {
                AuthorizationStatus::Pending => {}
                AuthorizationStatus::Valid => continue,
                other => return Err(format!("authorization is {other:?}").into()),
            }
            let mut challenge = authz
                .challenge(ChallengeType::Dns01)
                .ok_or("the CA offered no dns-01 challenge")?;
            let name = format!("_acme-challenge.{}", challenge.identifier()).to_ascii_lowercase();
            let values = vec![challenge.key_authorization().dns_value()];
            published.push(name.clone());
            state
                .registry
                .publish_acme(AcmeTxt { name, values })
                .await?;
            tokio::time::timeout(request_timeout, challenge.set_ready())
                .await
                .map_err(|_| "ACME challenge set_ready timed out")??;
        }
        let status = tokio::time::timeout(poll_timeout, order.poll_ready(&RetryPolicy::default()))
            .await
            .map_err(|_| "ACME order poll_ready timed out")??;
        if status != OrderStatus::Ready {
            // The CA's reason for each refused name, as in "west.relay.runpane.net: API error: ...".
            let mut why = Vec::new();
            let mut authorizations = order.authorizations();
            while let Ok(Some(Ok(authz))) =
                tokio::time::timeout(request_timeout, authorizations.next()).await
            {
                for problem in authz.challenges.iter().filter_map(|c| c.error.as_ref()) {
                    why.push(format!("{}: {problem}", authz.identifier()));
                }
            }
            let why = if why.is_empty() {
                String::new()
            } else {
                format!(" ({})", why.join("; "))
            };
            return Err(format!("order is {status:?}{why}").into());
        }
        let key = tokio::time::timeout(request_timeout, order.finalize())
            .await
            .map_err(|_| "ACME order finalize timed out")??;
        let chain = tokio::time::timeout(
            poll_timeout,
            order.poll_certificate(&RetryPolicy::default()),
        )
        .await
        .map_err(|_| "ACME certificate download timed out")??;
        Ok::<_, Error>((chain, key))
    }
    .await;
    for name in published {
        let clear = AcmeTxt {
            name,
            values: Vec::new(),
        };
        let _ = state.registry.publish_acme(clear).await;
    }
    let (chain, key) = result?;
    let certified = tls::certified_key_pem(chain.as_bytes(), key.as_bytes())?;
    write_private(&acme.key_path(), key.as_bytes())?;
    write_private(&acme.cert_path(), chain.as_bytes())?;
    Ok(certified)
}

/// The cached ACME account, or a new one saved to the cache.
async fn account(acme: &Acme) -> Result<Account, Error> {
    let builder = match &acme.ca {
        Some(ca) => Account::builder_with_root(ca)?,
        None => Account::builder()?,
    };
    let path = acme.cache.join("account.json");
    if let Ok(text) = std::fs::read_to_string(&path) {
        let credentials: AccountCredentials =
            serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
        return Ok(builder.from_credentials(credentials).await?);
    }
    let contact = acme.email.as_ref().map(|e| format!("mailto:{e}"));
    let contact: Vec<&str> = contact.iter().map(String::as_str).collect();
    let (account, credentials) = builder
        .create(
            &NewAccount {
                contact: &contact,
                terms_of_service_agreed: true,
                only_return_existing: false,
            },
            acme.directory.clone(),
            None,
        )
        .await?;
    write_private(&path, serde_json::to_string(&credentials)?.as_bytes())?;
    Ok(account)
}

/// Writes a file readable only by this user, replacing it whole.
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let dir = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    let tmp = path.with_extension("tmp");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn jittered_stays_within_twenty_percent() {
        let base = Duration::from_secs(100);
        let mut min = Duration::MAX;
        let mut max = Duration::ZERO;
        for _ in 0..64 {
            let d = jittered(base);
            assert!(
                d >= Duration::from_secs(80) && d <= Duration::from_secs(120),
                "{d:?}"
            );
            min = min.min(d);
            max = max.max(d);
        }
        assert!(max > min, "jitter should vary backoff durations");
    }

    #[tokio::test]
    async fn issue_times_out_against_stalled_acme_server() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let _server = tokio::spawn(async move {
            let (_sock, _) = listener.accept().await.unwrap();
            std::future::pending::<()>().await;
        });

        let state = State::for_tests();
        let cache = std::env::temp_dir().join(format!("pane-acme-timeout-{}", std::process::id()));
        let acme = Acme {
            cache: cache.clone(),
            directory: format!("https://127.0.0.1:{}/dir", addr.port()),
            email: None,
            ca: None,
            names: vec!["pane.localhost".into()],
        };

        let result = tokio::time::timeout(
            Duration::from_secs(2),
            issue_with_timeouts(
                &state,
                &acme,
                Duration::from_millis(120),
                Duration::from_millis(120),
            ),
        )
        .await;
        let _ = std::fs::remove_dir_all(&cache);
        assert!(
            result.is_ok(),
            "issue_with_timeouts did not respect request timeout"
        );
        assert!(result.unwrap().is_err());
    }

    #[tokio::test]
    async fn run_exits_promptly_on_shutdown_while_issuing() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let _server = tokio::spawn(async move {
            let (_sock, _) = listener.accept().await.unwrap();
            std::future::pending::<()>().await;
        });

        let state = Arc::new(State::for_tests());
        let cache = std::env::temp_dir().join(format!("pane-acme-shutdown-{}", std::process::id()));
        let acme = Acme {
            cache: cache.clone(),
            directory: format!("https://127.0.0.1:{}/dir", addr.port()),
            email: None,
            ca: None,
            names: vec!["pane.localhost".into()],
        };
        let (_, cert) = tls::server_config(acme.initial().unwrap()).unwrap();
        let task = tokio::spawn(run_with_timeouts(
            state.clone(),
            cert,
            acme,
            Duration::from_secs(60),
            Duration::from_secs(60),
            Duration::from_secs(60),
            Duration::from_secs(60),
        ));
        tokio::time::sleep(Duration::from_millis(50)).await;
        state.shutdown.cancel();
        let finished = tokio::time::timeout(Duration::from_secs(2), task).await;
        let _ = std::fs::remove_dir_all(&cache);
        assert!(finished.is_ok(), "acme::run did not exit on shutdown");
    }
}
