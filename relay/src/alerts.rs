//! Push alerts that computers send through the relay with the Pane app's keys
//! (PROTOCOL.md, Alerts): APNs over HTTP/2 with an ES256 token, FCM v1 with an
//! OAuth2 token from a service account key or, keyless, from the GCE metadata server.
//! Each alert carries a grant: a MAC over (computer, platform, token, issue day) that the relay
//! pushed to that token, so only a computer the phone handed it to can alert the phone, for 30 days.

use crate::Error;
use crate::config::Config;
use bytes::Bytes;
use data_encoding::BASE64URL_NOPAD;
use p256::ecdsa::signature::Signer;
use ring::hmac;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpSocket, TcpStream};

const TIMEOUT: Duration = Duration::from_secs(10);
const HTTP_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const HTTP_POST_TIMEOUT: Duration = Duration::from_secs(15);
const HOUR: Duration = Duration::from_secs(3600);
const APNS_JWT_TTL: Duration = Duration::from_secs(50 * 60);
const FCM_TOKEN_MARGIN: Duration = Duration::from_secs(5 * 60);
const FCM_SCOPE: &str = "https://www.googleapis.com/auth/firebase.messaging";
const FCM_DEFAULT_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const MAX_ANSWER_BODY: usize = 2048;
const MAX_READ_BODY: usize = 64 * 1024;
/// Grant pushes one computer may send one phone an hour, apart from its alerts.
const GRANTS_PER_COMPUTER_AND_TOKEN_PER_HOUR: usize = 3;
/// Days a grant works after the day the relay issued it.
const GRANT_DAYS: u64 = 30;
const DAY_SECS: u64 = 86_400;

pub struct Alerts {
    apns: Option<Apns>,
    fcm: Option<Fcm>,
    http: Http,
    limit: usize,
    token_limit: usize,
    /// Signs grants; relays that share the registry secret share it.
    grant_key: hmac::Key,
    /// Sliding hours by computer, by device, and for grants by computer and device.
    windows: Mutex<HashMap<String, Window>>,
}

#[derive(Default)]
struct Window {
    sent: VecDeque<Instant>,
    logged: Option<Instant>,
}

struct Apns {
    key: p256::ecdsa::SigningKey,
    key_id: String,
    team_id: String,
    topic: String,
    url: String,
    sandbox_url: String,
    jwt: Mutex<Option<(String, Instant)>>,
}

struct Fcm {
    auth: FcmAuth,
    project: String,
    url: String,
    token: TokenCache,
}

/// Where FCM access tokens come from.
enum FcmAuth {
    /// A service account key file: sign a JWT and trade it at `token_url`.
    Key {
        key: Box<ring::signature::RsaKeyPair>,
        email: String,
        token_url: String,
    },
    /// The VM's attached service account, through the GCE metadata server.
    Metadata { url: String },
}

enum Request<'a> {
    Ios {
        token: &'a str,
        push_type: &'a str,
        collapse_id: Option<&'a str>,
        payload: &'a Value,
    },
    Android {
        message: &'a Value,
    },
}

fn bad(message: &str) -> Value {
    json!({"t": "error", "code": "bad-request", "message": message})
}

/// The longest string an alert field may hold.
const MAX_FIELD: usize = 1024;

fn short_str(v: &Value) -> bool {
    v.as_str().is_some_and(|s| s.len() <= MAX_FIELD)
}

/// An object whose every field passes `check`.
fn only(v: &Value, check: impl Fn(&str, &Value) -> bool) -> bool {
    v.as_object()
        .is_some_and(|o| o.iter().all(|(k, v)| check(k, v)))
}

fn title_body(v: &Value) -> bool {
    only(v, |k, v| matches!(k, "title" | "body") && short_str(v))
}

/// An iPhone alert: its title, who asked on the subtitle line, and its text.
fn ios_alert(v: &Value) -> bool {
    only(v, |k, v| {
        matches!(k, "title" | "subtitle" | "body") && short_str(v)
    })
}

/// The fields Pane puts in an iOS payload (main/src/daemon/mobilePushSender.ts).
fn ios_payload_ok(payload: &Value) -> bool {
    only(payload, |k, v| match k {
        "eventId" | "hostProfileId" | "notifyId" | "paneId" | "sessionPaneId" | "panelId"
        | "notifyUi" => short_str(v),
        "notifyClear" => v.is_boolean(),
        "notifyChoices" => v
            .as_array()
            .is_some_and(|a| a.len() <= 3 && a.iter().all(short_str)),
        "aps" => only(v, |k, v| match k {
            "alert" => ios_alert(v),
            "sound" | "thread-id" | "category" => short_str(v),
            "mutable-content" | "content-available" => *v == 1,
            _ => false,
        }),
        _ => false,
    })
}

/// The fields Pane puts in an FCM message (main/src/daemon/mobilePushSender.ts).
fn android_message_ok(message: &Value) -> bool {
    only(message, |k, v| match k {
        "token" => short_str(v),
        "notification" => title_body(v),
        "android" => only(v, |k, v| match k {
            "priority" => *v == "high",
            "notification" => only(v, |k, v| k == "tag" && short_str(v)),
            _ => false,
        }),
        "data" => only(v, |k, v| {
            matches!(
                k,
                "eventId"
                    | "hostProfileId"
                    | "notifyId"
                    | "paneId"
                    | "sessionPaneId"
                    | "panelId"
                    | "notifyTag"
                    | "notifyUi"
                    | "notifyTitle"
                    | "notifySubtitle"
                    | "notifyBody"
                    | "notifyChoices"
                    | "notifyClear"
            ) && short_str(v)
        }),
        _ => false,
    })
}

fn ios_token_ok(token: &str) -> bool {
    !token.is_empty() && token.len() <= 200 && token.bytes().all(|b| b.is_ascii_hexdigit())
}

fn parse(v: &Value) -> Result<Request<'_>, Value> {
    match v["platform"].as_str() {
        Some("ios") => {
            let token = v["token"].as_str().unwrap_or("");
            if !ios_token_ok(token) {
                return Err(bad("token must be an APNs device token in hex"));
            }
            let push_type = v["pushType"].as_str().unwrap_or("alert");
            if push_type != "alert" && push_type != "background" {
                return Err(bad("pushType must be alert or background"));
            }
            let collapse_id = match &v["collapseId"] {
                Value::Null => None,
                Value::String(s) if s.len() <= 64 => Some(s.as_str()),
                _ => return Err(bad("collapseId must be a string of at most 64 bytes")),
            };
            if !ios_payload_ok(&v["payload"]) {
                return Err(bad(
                    "payload must hold only the fields Pane sends, each string at most 1024 bytes",
                ));
            }
            Ok(Request::Ios {
                token,
                push_type,
                collapse_id,
                payload: &v["payload"],
            })
        }
        Some("android") => {
            let message = &v["message"];
            let to_device = message["token"].as_str().is_some_and(|t| !t.is_empty());
            if !to_device {
                return Err(bad("message must be an FCM v1 message with a device token"));
            }
            if !android_message_ok(message) {
                return Err(bad(
                    "message must hold only the fields Pane sends, each string at most 1024 bytes",
                ));
            }
            Ok(Request::Android { message })
        }
        _ => Err(bad("platform must be ios or android")),
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// `<base64url header>.<base64url claims>.<base64url signature>`.
fn jwt(
    header: Value,
    claims: Value,
    sign: impl FnOnce(&[u8]) -> Result<Vec<u8>, String>,
) -> Result<String, String> {
    let input = format!(
        "{}.{}",
        BASE64URL_NOPAD.encode(header.to_string().as_bytes()),
        BASE64URL_NOPAD.encode(claims.to_string().as_bytes())
    );
    let sig = sign(input.as_bytes())?;
    Ok(format!("{input}.{}", BASE64URL_NOPAD.encode(&sig)))
}

fn read_pkcs8(path: &std::path::Path, what: &str) -> Result<Vec<u8>, Error> {
    let pem = std::fs::read(path).map_err(|e| format!("reading {what} {}: {e}", path.display()))?;
    pkcs8_from_pem(&pem).map_err(|e| format!("{what} {}: {e}", path.display()).into())
}

fn pkcs8_from_pem(pem: &[u8]) -> Result<Vec<u8>, String> {
    match PrivateKeyDer::from_pem_slice(pem) {
        Ok(PrivateKeyDer::Pkcs8(k)) => Ok(k.secret_pkcs8_der().to_vec()),
        Ok(_) => Err("expected a PKCS#8 private key (BEGIN PRIVATE KEY)".into()),
        Err(e) => Err(e.to_string()),
    }
}

impl Alerts {
    pub fn load(cfg: &Config) -> Result<Alerts, Error> {
        let apns = match (&cfg.apns_key_path, &cfg.apns_key_id, &cfg.apns_team_id) {
            (None, None, None) => None,
            (Some(path), Some(key_id), Some(team_id)) => {
                use p256::pkcs8::DecodePrivateKey;
                let der = read_pkcs8(path, "--apns-key-path")?;
                let key = p256::ecdsa::SigningKey::from_pkcs8_der(&der)
                    .map_err(|e| format!("--apns-key-path {}: {e}", path.display()))?;
                Some(Apns {
                    key,
                    key_id: key_id.clone(),
                    team_id: team_id.clone(),
                    topic: cfg.apns_topic.clone(),
                    url: cfg.apns_url.trim_end_matches('/').to_string(),
                    sandbox_url: cfg.apns_sandbox_url.trim_end_matches('/').to_string(),
                    jwt: Mutex::new(None),
                })
            }
            _ => {
                return Err("--apns-key-path, --apns-key-id and --apns-team-id go together".into());
            }
        };
        let fcm = match &cfg.fcm_service_account {
            None => cfg.fcm_project.as_ref().map(|project| Fcm {
                auth: FcmAuth::Metadata {
                    url: cfg.metadata_url.clone(),
                },
                project: project.clone(),
                url: cfg.fcm_url.trim_end_matches('/').to_string(),
                token: tokio::sync::Mutex::new(None),
            }),
            Some(path) => {
                let what = "--fcm-service-account";
                let text = std::fs::read_to_string(path)
                    .map_err(|e| format!("reading {what} {}: {e}", path.display()))?;
                let sa: Value = serde_json::from_str(&text)
                    .map_err(|e| format!("{what} {}: {e}", path.display()))?;
                let field = |name: &str| {
                    sa[name]
                        .as_str()
                        .map(String::from)
                        .ok_or_else(|| format!("{what} {} has no {name}", path.display()))
                };
                let der = pkcs8_from_pem(field("private_key")?.as_bytes())
                    .map_err(|e| format!("{what} {} private_key: {e}", path.display()))?;
                let key = ring::signature::RsaKeyPair::from_pkcs8(&der)
                    .map_err(|e| format!("{what} {} private_key: {e}", path.display()))?;
                let token_url = cfg
                    .fcm_token_url
                    .clone()
                    .or_else(|| field("token_uri").ok())
                    .unwrap_or_else(|| FCM_DEFAULT_TOKEN_URL.to_string());
                let project = match &cfg.fcm_project {
                    Some(p) => p.clone(),
                    None => field("project_id")?,
                };
                Some(Fcm {
                    auth: FcmAuth::Key {
                        key: Box::new(key),
                        email: field("client_email")?,
                        token_url,
                    },
                    project,
                    url: cfg.fcm_url.trim_end_matches('/').to_string(),
                    token: tokio::sync::Mutex::new(None),
                })
            }
        };
        // Without a registry secret this relay stands alone: its grants last until it restarts.
        let grant_key = match &cfg.registry_secret {
            Some(secret) => {
                let derived = hmac::sign(
                    &hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes()),
                    b"pane alert grant v1",
                );
                hmac::Key::new(hmac::HMAC_SHA256, derived.as_ref())
            }
            None => hmac::Key::generate(hmac::HMAC_SHA256, &ring::rand::SystemRandom::new())
                .map_err(|_| "generating the grant key failed")?,
        };
        Ok(Alerts {
            apns,
            fcm,
            http: Http::new(cfg.provider_ca.as_deref())?,
            limit: cfg.limit_alerts_per_hour,
            token_limit: cfg.limit_alerts_per_token_per_hour,
            grant_key,
            windows: Mutex::default(),
        })
    }

    /// `<id>.<issue day>.<tag>`, the day counted in whole days since the Unix epoch.
    fn grant(&self, id: &str, platform: &str, token: &str) -> String {
        let day = now_secs() / DAY_SECS;
        let tag = hmac::sign(
            &self.grant_key,
            format!("{id}\n{platform}\n{token}\n{day}").as_bytes(),
        );
        format!("{id}.{day}.{}", BASE64URL_NOPAD.encode(tag.as_ref()))
    }

    /// Accepts a grant signed for this computer, platform and token, issued within the last
    /// 30 days (and no later than tomorrow, for relays whose clocks differ).
    fn granted(&self, id: &str, platform: &str, token: &str, grant: &str) -> bool {
        let Some((day, tag)) = grant
            .strip_prefix(id)
            .and_then(|g| g.strip_prefix('.'))
            .and_then(|g| g.split_once('.'))
        else {
            return false;
        };
        let Ok(issued) = day.parse::<u64>() else {
            return false;
        };
        let today = now_secs() / DAY_SECS;
        if issued > today + 1 || today.saturating_sub(issued) > GRANT_DAYS {
            return false;
        }
        let Ok(tag) = BASE64URL_NOPAD.decode(tag.as_bytes()) else {
            return false;
        };
        let message = format!("{id}\n{platform}\n{token}\n{issued}");
        hmac::verify(&self.grant_key, message.as_bytes(), &tag).is_ok()
    }

    fn unconfigured(&self, platform: &str) -> Option<Value> {
        let configured = match platform {
            "ios" => self.apns.is_some(),
            _ => self.fcm.is_some(),
        };
        (!configured).then(|| {
            json!({"t": "error", "code": "unconfigured",
                "message": format!("This relay has no {platform} push keys.")})
        })
    }

    /// Delivers one `alert` frame from computer `id`; returns the answer frame without `req`.
    pub async fn deliver(&self, id: &str, frame: &Value) -> Value {
        let request = match parse(frame) {
            Ok(r) => r,
            Err(answer) => return answer,
        };
        let (platform, token) = match &request {
            Request::Ios { token, .. } => ("ios", *token),
            Request::Android { message } => ("android", message["token"].as_str().unwrap_or("")),
        };
        if let Some(answer) = self.unconfigured(platform) {
            return answer;
        }
        let grant = frame["grant"].as_str().unwrap_or("");
        if !self.granted(id, platform, token, grant) {
            tracing::info!(id, platform, "alert refused: no valid grant");
            return json!({"t": "error", "code": "unbound",
                "message": "This phone has not confirmed this computer, or its confirmation is over 30 days old. It confirms again when it next connects to the computer."});
        }
        let checks = [
            (format!("id {id}"), self.limit, "computer"),
            (
                format!("token {platform} {token}"),
                self.token_limit,
                "device",
            ),
        ];
        if let Err(message) = self.admit(id, "alerts", &checks) {
            return json!({"t": "error", "code": "throttled", "message": message});
        }
        self.send(id, platform, "alert", request).await
    }

    /// Answers one `grant` frame from computer `id`: pushes the phone a grant for this computer,
    /// which the phone hands only to a computer it is paired with. Returns the answer frame without `req`.
    pub async fn send_grant(&self, id: &str, frame: &Value) -> Value {
        let platform = frame["platform"].as_str().unwrap_or("");
        let token = frame["token"].as_str().unwrap_or("");
        let token_ok = match platform {
            "ios" => ios_token_ok(token),
            "android" => !token.is_empty() && token.len() <= MAX_FIELD,
            _ => return bad("platform must be ios or android"),
        };
        if !token_ok {
            return bad("token must be the phone's APNs (hex) or FCM device token");
        }
        let host = &frame["hostProfileId"];
        if !host.as_str().is_some_and(|h| !h.is_empty()) || !short_str(host) {
            return bad("hostProfileId must be a string of at most 1024 bytes");
        }
        if let Some(answer) = self.unconfigured(platform) {
            return answer;
        }
        let checks = [
            (format!("grants id {id}"), self.limit, "computer"),
            // Keyed by computer too, so a computer key asking for a leaked token spends only its own hour.
            (
                format!("grants {id} {platform} {token}"),
                GRANTS_PER_COMPUTER_AND_TOKEN_PER_HOUR,
                "computer and device",
            ),
        ];
        if let Err(message) = self.admit(id, "grants", &checks) {
            return json!({"t": "error", "code": "throttled", "message": message});
        }
        let grant = self.grant(id, platform, token);
        let payload =
            json!({"aps": {"content-available": 1}, "paneGrant": grant, "hostProfileId": host});
        let message = json!({"token": token, "android": {"priority": "high"},
            "data": {"paneGrant": grant, "hostProfileId": host}});
        let request = match platform {
            "ios" => Request::Ios {
                token,
                push_type: "background",
                collapse_id: None,
                payload: &payload,
            },
            _ => Request::Android { message: &message },
        };
        self.send(id, platform, "grant", request).await
    }

    async fn send(&self, id: &str, platform: &str, kind: &str, request: Request<'_>) -> Value {
        let sent = tokio::time::timeout(TIMEOUT, async {
            match request {
                Request::Ios {
                    token,
                    push_type,
                    collapse_id,
                    payload,
                } => {
                    let apns = self.apns.as_ref().expect("checked above");
                    self.apns(apns, token, push_type, collapse_id, payload)
                        .await
                }
                Request::Android { message } => {
                    let fcm = self.fcm.as_ref().expect("checked above");
                    self.fcm(fcm, message).await
                }
            }
        })
        .await
        .unwrap_or_else(|_| Err("the push provider did not answer in 10 s".into()));
        match sent {
            Ok((status, body)) => {
                tracing::info!(id, platform, kind, status, "push sent");
                let text = String::from_utf8_lossy(&body);
                let mut end = text.len().min(MAX_ANSWER_BODY);
                while !text.is_char_boundary(end) {
                    end -= 1;
                }
                json!({"t": "ok", "status": status, "body": &text[..end]})
            }
            Err(e) => {
                tracing::warn!(id, platform, kind, error = %e, "push failed");
                json!({"t": "error", "code": "provider", "message": e})
            }
        }
    }

    /// Counts a push against each of `checks`' sliding hours; an error names the
    /// limit it is over, and nothing is counted then.
    fn admit(&self, id: &str, kind: &str, checks: &[(String, usize, &str)]) -> Result<(), String> {
        let now = Instant::now();
        let mut windows = self.windows.lock().unwrap();
        for (key, limit, what) in checks {
            let w = windows.entry(key.clone()).or_default();
            while w.sent.front().is_some_and(|t| now - *t >= HOUR) {
                w.sent.pop_front();
            }
            if w.sent.len() >= *limit {
                if w.logged.is_none_or(|t| now - t >= HOUR) {
                    w.logged = Some(now);
                    tracing::warn!(id, limit, per = what, kind, "pushes throttled");
                }
                return Err(format!("At most {limit} {kind} an hour per {what}."));
            }
        }
        for (key, _, _) in checks {
            windows.entry(key.clone()).or_default().sent.push_back(now);
        }
        Ok(())
    }

    /// Forgets computers and devices with no alerts in the last hour.
    pub fn prune(&self) {
        let now = Instant::now();
        self.windows.lock().unwrap().retain(|_, w| {
            w.sent.back().is_some_and(|t| now - *t < HOUR)
                || w.logged.is_some_and(|t| now - t < HOUR)
        });
    }

    async fn apns(
        &self,
        apns: &Apns,
        token: &str,
        push_type: &str,
        collapse_id: Option<&str>,
        payload: &Value,
    ) -> Result<(u16, Bytes), String> {
        let mut headers = vec![
            ("authorization", format!("bearer {}", apns.jwt()?)),
            ("apns-topic", apns.topic.clone()),
            ("apns-push-type", push_type.to_string()),
        ];
        if push_type == "background" {
            headers.push(("apns-priority", "5".into()));
        }
        if let Some(c) = collapse_id {
            headers.push(("apns-collapse-id", c.to_string()));
        }
        let body = Bytes::from(payload.to_string());
        let path = format!("/3/device/{token}");
        let first = self
            .http
            .post(&format!("{}{path}", apns.url), &headers, body.clone())
            .await?;
        let reason = |b: &Bytes| {
            serde_json::from_slice::<Value>(b).ok()?["reason"]
                .as_str()
                .map(String::from)
        };
        if first.0 == 400 && reason(&first.1).as_deref() == Some("BadDeviceToken") {
            return self
                .http
                .post(&format!("{}{path}", apns.sandbox_url), &headers, body)
                .await;
        }
        Ok(first)
    }

    async fn fcm(&self, fcm: &Fcm, message: &Value) -> Result<(u16, Bytes), String> {
        let token = fcm.access_token(&self.http).await?;
        let url = format!("{}/v1/projects/{}/messages:send", fcm.url, fcm.project);
        let headers = [("authorization", format!("Bearer {token}"))];
        let body = Bytes::from(json!({"message": message}).to_string());
        self.http.post(&url, &headers, body).await
    }
}

impl Apns {
    /// The provider token, signed again every 50 minutes.
    fn jwt(&self) -> Result<String, String> {
        let mut cached = self.jwt.lock().unwrap();
        if let Some((token, at)) = &*cached
            && at.elapsed() < APNS_JWT_TTL
        {
            return Ok(token.clone());
        }
        let token = jwt(
            json!({"alg": "ES256", "kid": self.key_id}),
            json!({"iss": self.team_id, "iat": now_secs()}),
            |input| {
                let sig: p256::ecdsa::Signature = self.key.sign(input);
                Ok(sig.to_bytes().to_vec())
            },
        )?;
        *cached = Some((token.clone(), Instant::now()));
        Ok(token)
    }
}

impl Fcm {
    /// An OAuth2 access token, fetched again 5 minutes before it expires.
    async fn access_token(&self, http: &Http) -> Result<String, String> {
        cached_token(&self.token, "the FCM token endpoint", async {
            match &self.auth {
                FcmAuth::Key {
                    key,
                    email,
                    token_url,
                } => key_token(http, key, email, token_url).await,
                FcmAuth::Metadata { url } => metadata_get(url).await,
            }
        })
        .await
    }
}

/// An OAuth2 access token held until 5 minutes before it expires.
pub(crate) type TokenCache = tokio::sync::Mutex<Option<(String, Instant)>>;

/// The cached access token, or a new one from `fetch` (a token endpoint's status and JSON body).
pub(crate) async fn cached_token(
    cache: &TokenCache,
    source: &str,
    fetch: impl std::future::Future<Output = Result<(u16, Bytes), String>>,
) -> Result<String, String> {
    let mut cached = cache.lock().await;
    if let Some((token, until)) = &*cached
        && Instant::now() < *until
    {
        return Ok(token.clone());
    }
    let (status, body) = fetch.await?;
    if status != 200 {
        return Err(format!("{source} answered {status}"));
    }
    let v: Value =
        serde_json::from_slice(&body).map_err(|_| format!("{source} answered invalid JSON"))?;
    let token = v["access_token"]
        .as_str()
        .ok_or_else(|| format!("{source} answered no access_token"))?
        .to_string();
    let lifetime = Duration::from_secs(v["expires_in"].as_u64().unwrap_or(3600));
    *cached = Some((
        token.clone(),
        Instant::now() + lifetime.saturating_sub(FCM_TOKEN_MARGIN),
    ));
    Ok(token)
}

/// Trades a JWT signed with the service account key for an access token.
async fn key_token(
    http: &Http,
    key: &ring::signature::RsaKeyPair,
    email: &str,
    token_url: &str,
) -> Result<(u16, Bytes), String> {
    let iat = now_secs();
    let assertion = jwt(
        json!({"alg": "RS256", "typ": "JWT"}),
        json!({"iss": email, "scope": FCM_SCOPE, "aud": token_url,
            "iat": iat, "exp": iat + 3600}),
        |input| {
            let mut sig = vec![0; key.public().modulus_len()];
            key.sign(
                &ring::signature::RSA_PKCS1_SHA256,
                &ring::rand::SystemRandom::new(),
                input,
                &mut sig,
            )
            .map_err(|_| "signing the FCM token request failed".to_string())?;
            Ok(sig)
        },
    )?;
    let form = format!(
        "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion={assertion}"
    );
    let headers = [(
        "content-type",
        "application/x-www-form-urlencoded".to_string(),
    )];
    http.post(token_url, &headers, form.into()).await
}

/// GETs a token from the GCE metadata server (plain HTTP/1.0 on the VM's link).
pub(crate) async fn metadata_get(url: &str) -> Result<(u16, Bytes), String> {
    let rest = url
        .strip_prefix("http://")
        .ok_or("--metadata-url must start with http://")?;
    let (authority, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    // http:// without a port means 80, as in production's http://metadata.google.internal/...
    let address = if authority.contains(':') {
        authority.to_string()
    } else {
        format!("{authority}:80")
    };
    let fetch = async {
        let mut tcp = TcpStream::connect(address.as_str()).await?;
        let req =
            format!("GET {path} HTTP/1.0\r\nhost: {authority}\r\nmetadata-flavor: Google\r\n\r\n");
        tcp.write_all(req.as_bytes()).await?;
        let mut out = Vec::new();
        tcp.take(MAX_READ_BODY as u64).read_to_end(&mut out).await?;
        Ok::<_, std::io::Error>(out)
    };
    let out = tokio::time::timeout(TIMEOUT, fetch)
        .await
        .map_err(|_| "the metadata server timed out".to_string())?
        .map_err(|e| format!("the metadata server at {address}: {e}"))?;
    let split = out
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or("the metadata server answered no HTTP head")?;
    let status = std::str::from_utf8(&out[..split])
        .ok()
        .and_then(|head| head.split(' ').nth(1))
        .and_then(|code| code.parse().ok())
        .ok_or("the metadata server answered no status")?;
    Ok((status, Bytes::copy_from_slice(&out[split + 4..])))
}

/// A minimal HTTP/2 client that keeps one connection per provider host.
pub(crate) struct Http {
    tls: tokio_rustls::TlsConnector,
    conns: Mutex<HashMap<String, (u64, h2::client::SendRequest<Bytes>)>>,
    next_conn_id: AtomicU64,
    connect_timeout: Duration,
    post_timeout: Duration,
}

async fn connect_tcp_keepalive(host: &str, port: u16) -> Result<TcpStream, String> {
    let mut last_err = None;
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("connecting to {host}: {e}"))?;
    for addr in addrs {
        let sock = if addr.is_ipv4() {
            TcpSocket::new_v4()
        } else {
            TcpSocket::new_v6()
        };
        let sock = match sock {
            Ok(s) => s,
            Err(e) => {
                last_err = Some(e);
                continue;
            }
        };
        let _ = sock.set_keepalive(true);
        let _ = sock.set_nodelay(true);
        match sock.connect(addr).await {
            Ok(stream) => return Ok(stream),
            Err(e) => last_err = Some(e),
        }
    }
    match last_err {
        Some(e) => Err(format!("connecting to {host}: {e}")),
        None => Err(format!("connecting to {host}: no addresses resolved")),
    }
}

impl Http {
    pub(crate) fn new(extra_ca: Option<&std::path::Path>) -> Result<Http, Error> {
        let mut roots = rustls::RootCertStore::empty();
        for cert in rustls_native_certs::load_native_certs().certs {
            let _ = roots.add(cert);
        }
        if let Some(path) = extra_ca {
            for cert in CertificateDer::pem_file_iter(path)
                .map_err(|e| format!("reading --provider-ca {}: {e}", path.display()))?
            {
                roots.add(cert?)?;
            }
        }
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut cfg = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_root_certificates(roots)
            .with_no_client_auth();
        cfg.alpn_protocols = vec![b"h2".to_vec()];
        Ok(Http {
            tls: tokio_rustls::TlsConnector::from(Arc::new(cfg)),
            conns: Mutex::default(),
            next_conn_id: AtomicU64::new(1),
            connect_timeout: HTTP_CONNECT_TIMEOUT,
            post_timeout: HTTP_POST_TIMEOUT,
        })
    }

    fn evict(&self, authority: &str, conn_id: u64) {
        let mut conns = self.conns.lock().unwrap();
        if conns.get(authority).is_some_and(|(id, _)| *id == conn_id) {
            conns.remove(authority);
        }
    }

    async fn dial(&self, authority: &str) -> Result<(u64, h2::client::SendRequest<Bytes>), String> {
        let (host, port) = match authority.rsplit_once(':') {
            Some((h, p)) => (h, p.parse().map_err(|_| "bad provider port")?),
            None => (authority, 443),
        };
        let connect_fut = async {
            let tcp = connect_tcp_keepalive(host, port).await?;
            let name = ServerName::try_from(host.to_string()).map_err(|_| "bad provider host")?;
            let tls = self
                .tls
                .connect(name, tcp)
                .await
                .map_err(|e| format!("TLS with {host}: {e}"))?;
            if tls.get_ref().1.alpn_protocol() != Some(b"h2") {
                return Err(format!("{host} does not speak HTTP/2"));
            }
            let (send, conn) = h2::client::handshake(tls)
                .await
                .map_err(|e| format!("HTTP/2 with {host}: {e}"))?;
            tokio::spawn(async move {
                let _ = conn.await;
            });
            let send = send
                .ready()
                .await
                .map_err(|e| format!("HTTP/2 with {host}: {e}"))?;
            Ok::<_, String>(send)
        };
        let send = tokio::time::timeout(self.connect_timeout, connect_fut)
            .await
            .map_err(|_| format!("connecting to {host}: timed out"))??;
        let id = self.next_conn_id.fetch_add(1, Ordering::Relaxed);
        self.conns
            .lock()
            .unwrap()
            .insert(authority.to_string(), (id, send.clone()));
        Ok((id, send))
    }

    async fn conn(
        &self,
        authority: &str,
    ) -> Result<(u64, h2::client::SendRequest<Bytes>, bool), String> {
        let cached = self.conns.lock().unwrap().get(authority).cloned();
        if let Some((id, send)) = cached {
            if let Ok(Ok(send)) = tokio::time::timeout(self.connect_timeout, send.ready()).await {
                return Ok((id, send, true));
            }
            self.evict(authority, id);
        }
        let (id, send) = self.dial(authority).await?;
        Ok((id, send, false))
    }

    fn build_request(url: &str, headers: &[(&str, String)]) -> Result<http::Request<()>, String> {
        let mut req = http::Request::post(url);
        if !headers.iter().any(|(k, _)| *k == "content-type") {
            req = req.header("content-type", "application/json");
        }
        for (k, v) in headers {
            req = req.header(*k, v);
        }
        req.body(()).map_err(|e| e.to_string())
    }

    /// POSTs `body` (JSON unless a content-type header says otherwise); returns the status and body.
    pub(crate) async fn post(
        &self,
        url: &str,
        headers: &[(&str, String)],
        body: Bytes,
    ) -> Result<(u16, Bytes), String> {
        tokio::time::timeout(self.post_timeout, self.post_inner(url, headers, body))
            .await
            .map_err(|_| format!("request to {url} timed out"))?
    }

    async fn post_inner(
        &self,
        url: &str,
        headers: &[(&str, String)],
        body: Bytes,
    ) -> Result<(u16, Bytes), String> {
        let rest = url
            .strip_prefix("https://")
            .ok_or("provider URLs must start with https://")?;
        let authority = rest.split('/').next().unwrap_or(rest);
        let (conn_id, mut send, was_cached) = self.conn(authority).await?;
        let mut guard = ConnGuard::new(self, authority, conn_id);
        let req = Self::build_request(url, headers)?;
        let (response, mut stream) = match send.send_request(req, false) {
            Ok(pair) => pair,
            Err(first_err) if was_cached => {
                // Retry once on a fresh connection when a cached H2 stream fails before sending headers.
                guard.evict_now();
                let (fresh_id, mut fresh_send) = self.dial(authority).await?;
                guard.arm(fresh_id);
                let retry_req = Self::build_request(url, headers)?;
                fresh_send
                    .send_request(retry_req, false)
                    .map_err(|e| format!("sending to {authority}: {e} (after {first_err})"))?
            }
            Err(e) => return Err(format!("sending to {authority}: {e}")),
        };
        if let Err(e) = stream.send_data(body, true) {
            return Err(format!("sending to {authority}: {e}"));
        }
        let response = response
            .await
            .map_err(|e| format!("reading from {authority}: {e}"))?;
        let status = response.status().as_u16();
        let mut body = response.into_body();
        let mut out = Vec::new();
        while let Some(chunk) = body.data().await {
            let chunk = chunk.map_err(|e| format!("reading from {authority}: {e}"))?;
            let _ = body.flow_control().release_capacity(chunk.len());
            if out.len() < MAX_READ_BODY {
                out.extend_from_slice(&chunk);
            }
        }
        guard.disarm();
        Ok((status, out.into()))
    }
}

/// Evicts a cached HTTP/2 connection when `post_inner` returns an error or is cancelled by
/// `Http::post`'s timeout, preventing blackholed connections from staying pinned in `self.conns`.
struct ConnGuard<'a> {
    http: &'a Http,
    authority: &'a str,
    conn_id: Option<u64>,
}

impl<'a> ConnGuard<'a> {
    fn new(http: &'a Http, authority: &'a str, conn_id: u64) -> Self {
        Self {
            http,
            authority,
            conn_id: Some(conn_id),
        }
    }

    fn evict_now(&mut self) {
        if let Some(conn_id) = self.conn_id.take() {
            self.http.evict(self.authority, conn_id);
        }
    }

    fn arm(&mut self, conn_id: u64) {
        self.evict_now();
        self.conn_id = Some(conn_id);
    }

    fn disarm(mut self) {
        self.conn_id = None;
    }
}

impl Drop for ConnGuard<'_> {
    fn drop(&mut self) {
        self.evict_now();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn http_post_times_out_against_stalled_peer() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let _server = tokio::spawn(async move {
            let (_sock, _) = listener.accept().await.unwrap();
            std::future::pending::<()>().await;
        });

        let mut http = Http::new(None).unwrap();
        http.connect_timeout = Duration::from_millis(120);
        http.post_timeout = Duration::from_millis(200);
        let url = format!("https://127.0.0.1:{}/v2/entries:write", addr.port());
        let res = tokio::time::timeout(
            Duration::from_secs(2),
            http.post(&url, &[], Bytes::from_static(b"{}")),
        )
        .await;
        assert!(res.is_ok(), "Http::post hung instead of timing out");
        assert!(res.unwrap().is_err());
    }

    #[tokio::test]
    async fn http_post_timeout_evicts_stalled_cached_h2_connection() {
        let cert = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
        let cert_der = cert.cert.der().clone();
        let key_der =
            rustls::pki_types::PrivateKeyDer::try_from(cert.signing_key.serialize_der()).unwrap();
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut server_cfg = rustls::ServerConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![cert_der.clone()], key_der)
            .unwrap();
        server_cfg.alpn_protocols = vec![b"h2".to_vec()];
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(server_cfg));

        let mut roots = rustls::RootCertStore::empty();
        roots.add(cert_der).unwrap();
        let mut client_cfg = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth();
        client_cfg.alpn_protocols = vec![b"h2".to_vec()];

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let accepted_conns = Arc::new(AtomicUsize::new(0));
        let accepted_conns_server = accepted_conns.clone();
        let _server = tokio::spawn(async move {
            let mut req_num = 0usize;
            while let Ok((tcp, _)) = listener.accept().await {
                accepted_conns_server.fetch_add(1, Ordering::Relaxed);
                let acceptor = acceptor.clone();
                req_num += 1;
                let conn_index = req_num;
                tokio::spawn(async move {
                    let Ok(tls) = acceptor.accept(tcp).await else {
                        return;
                    };
                    let Ok(mut h2) = h2::server::handshake(tls).await else {
                        return;
                    };
                    let mut stream_num = 0usize;
                    while let Some(Ok((_req, mut respond))) = h2.accept().await {
                        stream_num += 1;
                        // Connection 1 answers its first POST (populating `http.conns`), then stalls
                        // on its second POST to simulate a blackholed cached connection.
                        if conn_index == 1 && stream_num == 2 {
                            std::future::pending::<()>().await;
                        }
                        let resp = http::Response::builder().status(200).body(()).unwrap();
                        if let Ok(mut send) = respond.send_response(resp, false) {
                            let _ = send.send_data(Bytes::from_static(b"ok"), true);
                        }
                    }
                });
            }
        });

        let http = Http {
            tls: tokio_rustls::TlsConnector::from(Arc::new(client_cfg)),
            conns: Mutex::default(),
            next_conn_id: AtomicU64::new(1),
            connect_timeout: Duration::from_secs(2),
            post_timeout: Duration::from_millis(150),
        };
        let authority = format!("127.0.0.1:{}", addr.port());
        let url = format!("https://{authority}/v2/entries:write");

        // 1. First POST succeeds and caches the H2 connection.
        let (status, body) = http
            .post(&url, &[], Bytes::from_static(b"{}"))
            .await
            .unwrap();
        assert_eq!(status, 200);
        assert_eq!(&body[..], b"ok");
        assert!(http.conns.lock().unwrap().contains_key(&authority));

        // 2. Second POST reuses the cached connection, stalls, times out, and MUST evict it.
        let err = http
            .post(&url, &[], Bytes::from_static(b"{}"))
            .await
            .unwrap_err();
        assert!(err.contains("timed out"), "unexpected error: {err}");
        assert!(
            !http.conns.lock().unwrap().contains_key(&authority),
            "timed-out cached H2 connection remained pinned in self.conns"
        );

        // 3. Third POST dials a fresh connection and succeeds.
        let (status, body) = http
            .post(&url, &[], Bytes::from_static(b"{}"))
            .await
            .unwrap();
        assert_eq!(status, 200);
        assert_eq!(&body[..], b"ok");
        assert_eq!(accepted_conns.load(Ordering::Relaxed), 2);
    }
}
