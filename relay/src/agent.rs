//! A computer's control connection: handshake, then newline-delimited JSON frames.

use crate::id::{random_b64url, verify_hello};
use crate::io::BoxStream;
use crate::registry::valid_txt;
use crate::state::{Charge, Level, Out, State, frame, registration_source};
use serde_json::{Value, json};
use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

const MAX_FRAME: u64 = 64 * 1024;
const HELLO_TIMEOUT: Duration = Duration::from_secs(10);
const SILENCE_TIMEOUT: Duration = Duration::from_secs(75);
const SLOW_CONN_DELAY: Duration = Duration::from_secs(1);
/// A Public CA API call that takes longer fails, so a stalled mint never holds a computer's key.
const EAB_TIMEOUT: Duration = Duration::from_secs(15);
const OUTBOUND_QUEUE_CAP: usize = 2048;
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);
const WRITER_JOIN_TIMEOUT: Duration = Duration::from_secs(2);

enum ReadError {
    Closed,
    Invalid,
}

async fn read_frame<R: tokio::io::AsyncBufRead + Unpin>(r: &mut R) -> Result<Value, ReadError> {
    let mut line = Vec::new();
    let n = r
        .take(MAX_FRAME + 1)
        .read_until(b'\n', &mut line)
        .await
        .map_err(|_| ReadError::Closed)?;
    if n == 0 {
        return Err(ReadError::Closed);
    }
    if line.last() != Some(&b'\n') {
        return Err(if n as u64 > MAX_FRAME {
            ReadError::Invalid
        } else {
            ReadError::Closed
        });
    }
    serde_json::from_slice(&line).map_err(|_| ReadError::Invalid)
}

async fn write_line<W: AsyncWrite + Unpin>(w: &mut W, line: &str) -> std::io::Result<()> {
    w.write_all(line.as_bytes()).await?;
    w.write_all(b"\n").await?;
    w.flush().await
}

async fn write_line_timed<W: AsyncWrite + Unpin>(w: &mut W, line: &str, timeout: Duration) -> bool {
    matches!(
        tokio::time::timeout(timeout, write_line(w, line)).await,
        Ok(Ok(()))
    )
}

fn queue_out(tx: &mpsc::Sender<Out>, done: &CancellationToken, out: Out) {
    if tx.try_send(out).is_err() {
        done.cancel();
    }
}

fn error(code: &str, message: &str) -> String {
    frame(json!({"t": "error", "code": code, "message": message}))
}

/// Private IPv4 addresses (RFC 1918 and CGNAT): the only ones local address names answer.
pub fn is_private(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    a == 10
        || (a == 172 && (16..32).contains(&b))
        || (a == 192 && b == 168)
        || (a == 100 && (64..128).contains(&b))
}

fn parse_local(v: &Value) -> Vec<Ipv4Addr> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| s.as_str()?.parse::<Ipv4Addr>().ok())
        .filter(|ip| is_private(*ip))
        .take(16)
        .collect()
}

pub async fn run(state: Arc<State>, stream: BoxStream, peer: IpAddr) {
    let (rd, mut wr) = tokio::io::split(stream);
    let mut rd = BufReader::new(rd);
    let source = registration_source(peer);
    match state.charge(Charge::AgentConns(&source), 1) {
        Level::Over => {
            let message = "Too many control connections from this address; try again in a minute.";
            tracing::info!(%peer, "control connection refused: too many this minute");
            let _ = write_line_timed(&mut wr, &error("over-limit", message), WRITE_TIMEOUT).await;
            let _ = tokio::time::timeout(SHUTDOWN_TIMEOUT, wr.shutdown()).await;
            return;
        }
        Level::Slow => tokio::time::sleep(SLOW_CONN_DELAY).await,
        Level::Ok => {}
    }

    let nonce = random_b64url::<32>();
    if !write_line_timed(
        &mut wr,
        &frame(json!({"t": "challenge", "nonce": nonce})),
        WRITE_TIMEOUT,
    )
    .await
    {
        return;
    }
    let hello = match tokio::time::timeout(HELLO_TIMEOUT, read_frame(&mut rd)).await {
        Ok(Ok(v)) => v,
        _ => return,
    };
    let checked = (|| {
        if hello["t"] != "hello" {
            return Err(("bad-hello", "Expected a hello frame."));
        }
        if hello["v"] != 1 {
            return Err(("bad-version", "This relay speaks protocol version 1."));
        }
        let spki = hello["spki"].as_str().unwrap_or("");
        let sig = hello["sig"].as_str().unwrap_or("");
        verify_hello(spki, sig, &nonce).map_err(|m| ("bad-signature", m))
    })();
    let id = match checked {
        Ok(id) => id,
        Err((code, message)) => {
            tracing::info!(%peer, code, "control connection refused");
            let _ = write_line_timed(&mut wr, &error(code, message), WRITE_TIMEOUT).await;
            let _ = tokio::time::timeout(SHUTDOWN_TIMEOUT, wr.shutdown()).await;
            return;
        }
    };
    let refusal = if state.is_blocked(&id) {
        Some(("blocked", "This computer is blocked on this relay."))
    } else if state.over_limit(&id) {
        Some((
            "over-limit",
            "This computer sent too many control frames; try again in a minute.",
        ))
    } else if state.registry.get(&id).is_some() {
        None
    } else if !state.registry.has_room() {
        Some((
            "full",
            "This relay has no room for new computers; try another relay.",
        ))
    } else if state.charge(Charge::NewIds(&source), 1) != Level::Ok {
        Some((
            "over-limit",
            "Too many new computers from this address this hour; try again later.",
        ))
    } else {
        None
    };
    if let Some((code, message)) = refusal {
        tracing::info!(id, %peer, code, "control connection refused");
        let _ = write_line_timed(&mut wr, &error(code, message), WRITE_TIMEOUT).await;
        let _ = tokio::time::timeout(SHUTDOWN_TIMEOUT, wr.shutdown()).await;
        return;
    }
    let name: String = hello["name"]
        .as_str()
        .unwrap_or("")
        .chars()
        .take(60)
        .collect();
    let mut local = parse_local(&hello["local"]);

    let welcome =
        json!({"t": "welcome", "id": id, "domain": state.domain, "region": state.cfg.region});
    if !write_line_timed(&mut wr, &frame(welcome), WRITE_TIMEOUT).await {
        return;
    }
    let (tx, mut rx) = mpsc::channel(OUTBOUND_QUEUE_CAP);
    let done = CancellationToken::new();
    let handle = state.register_agent(&id, tx.clone(), done.clone());
    let _ = state.publish(&id, local.clone(), None, true).await;
    tracing::info!(id, %peer, name_len = name.len(), "computer connected");

    // The writer drains queued frames; a Close frame is written last and ends the session.
    let writer = {
        let done = done.clone();
        tokio::spawn(async move {
            loop {
                let out = tokio::select! {
                    _ = done.cancelled() => break,
                    out = rx.recv() => out,
                };
                match out {
                    Some(Out::Frame(line)) => {
                        let ok = tokio::select! {
                            _ = done.cancelled() => false,
                            res = write_line_timed(&mut wr, &line, WRITE_TIMEOUT) => res,
                        };
                        if !ok {
                            break;
                        }
                    }
                    Some(Out::Close(line)) => {
                        let _ = tokio::select! {
                            _ = done.cancelled() => false,
                            res = write_line_timed(&mut wr, &line, WRITE_TIMEOUT) => res,
                        };
                        break;
                    }
                    None => break,
                }
            }
            tokio::select! {
                _ = done.cancelled() => {},
                _ = tokio::time::timeout(SHUTDOWN_TIMEOUT, wr.shutdown()) => {},
            };
            done.cancel();
        })
    };

    let reason = loop {
        let read = tokio::select! {
            _ = done.cancelled() => break "closed by relay",
            _ = state.shutdown.cancelled() => {
                if tx.try_send(crate::state::close_frame("shutdown", "The relay is restarting.")).is_ok() {
                    let _ = tokio::time::timeout(SHUTDOWN_TIMEOUT, done.cancelled()).await;
                }
                break "shutdown";
            }
            r = tokio::time::timeout(SILENCE_TIMEOUT, read_frame(&mut rd)) => r,
        };
        let v = match read {
            Err(_) => break "silent for 75 s",
            Ok(Err(ReadError::Closed)) => break "closed by computer",
            Ok(Err(ReadError::Invalid)) => break "invalid frame",
            Ok(Ok(v)) => v,
        };
        if state.charge(Charge::Frames(&id), 1) == Level::Over {
            state.cut(&id, "over-limit", "Too many control frames this minute.");
            continue;
        }
        let req = v.get("req").cloned().unwrap_or(Value::Null);
        match v["t"].as_str().unwrap_or("") {
            "ping" => {
                queue_out(&tx, &done, Out::Frame(frame(json!({"t": "pong"}))));
            }
            "local" => {
                local = parse_local(&v["local"]);
                let _ = state.publish(&id, local.clone(), None, true).await;
            }
            "sleep" => {
                state.set_presence(&id, crate::state::Presence::Asleep);
                tracing::info!(id, "computer going to sleep");
            }
            "txt" => {
                let values: Option<Vec<String>> = v["values"]
                    .as_array()
                    .and_then(|a| a.iter().map(|s| s.as_str().map(String::from)).collect());
                let answer = match values {
                    Some(values) if valid_txt(&values) => {
                        match state.publish(&id, local.clone(), Some(values), true).await {
                            Ok(()) => json!({"t": "ok", "req": req}),
                            Err(e) => {
                                json!({"t": "error", "req": req, "code": "registry", "message": e})
                            }
                        }
                    }
                    _ => json!({"t": "error", "req": req, "code": "bad-request",
                        "message": "values must be at most 2 strings of at most 64 bytes"}),
                };
                queue_out(&tx, &done, Out::Frame(frame(answer)));
            }
            "eab" => {
                let staging = v["staging"].as_bool().unwrap_or(false);
                let throttled = |what: String| json!({"t": "error", "req": req, "code": "throttled", "message": what});
                // Charged up front so concurrent asks can't pass the limits; refunded when no key was made.
                let refusal = if state.eab.contact().is_none() {
                    Some(json!({"t": "error", "req": req, "code": "unconfigured",
                        "message": "This relay does not hand out Google Trust Services keys."}))
                } else if state.charge(Charge::Eab(&id), 1) != Level::Ok {
                    Some(throttled(format!(
                        "At most {} Google Trust Services keys a day per computer.",
                        state.cfg.limit_eab_per_day
                    )))
                } else if state.charge(Charge::EabRelay, 1) != Level::Ok {
                    state.refund(Charge::Eab(&id));
                    tracing::warn!(id, "EAB keys throttled relay-wide");
                    Some(throttled(
                        "This relay has handed out its Google Trust Services keys for this hour."
                            .to_string(),
                    ))
                } else {
                    None
                };
                if let Some(refusal) = refusal {
                    queue_out(&tx, &done, Out::Frame(frame(refusal)));
                    continue;
                }
                let (state, tx, done, id) = (state.clone(), tx.clone(), done.clone(), id.clone());
                tokio::spawn(async move {
                    let minted = tokio::time::timeout(EAB_TIMEOUT, state.eab.mint(staging))
                        .await
                        .unwrap_or_else(|_| {
                            Err("the Public CA API did not answer within 15 s".to_string())
                        });
                    // The key's secret goes only to this computer; its id (public in every ACME
                    // request it signs) is logged so an account can be traced to the computer.
                    let answer = match minted {
                        Ok(key) => {
                            tracing::info!(id, key_id = key.key_id, staging, "EAB key minted");
                            json!({"t": "ok", "req": req, "keyId": key.key_id, "hmacKey": key.hmac_key,
                                "email": state.eab.contact()})
                        }
                        Err(e) => {
                            state.refund(Charge::Eab(&id));
                            state.refund(Charge::EabRelay);
                            tracing::warn!(id, staging, error = %e, "EAB key failed");
                            json!({"t": "error", "req": req, "code": "provider",
                                "message": format!("The relay could not get a Google Trust Services key: {e}")})
                        }
                    };
                    queue_out(&tx, &done, Out::Frame(frame(answer)));
                });
            }
            "alert" | "grant" => {
                let (state, tx, done, id) = (state.clone(), tx.clone(), done.clone(), id.clone());
                tokio::spawn(async move {
                    let mut answer = if v["t"] == "alert" {
                        state.alerts.deliver(&id, &v).await
                    } else {
                        state.alerts.send_grant(&id, &v).await
                    };
                    answer["req"] = req;
                    queue_out(&tx, &done, Out::Frame(frame(answer)));
                });
            }
            _ => {}
        }
    };
    done.cancel();
    let mut writer = writer;
    if tokio::time::timeout(WRITER_JOIN_TIMEOUT, &mut writer)
        .await
        .is_err()
    {
        writer.abort();
    }
    if state.unregister_agent(&id, handle.session) {
        let _ = state.publish(&id, local, None, false).await;
    }
    tracing::info!(id, %peer, reason, "computer disconnected");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::id::{b64url, id_from_spki};
    use p256::ecdsa::{DerSignature, SigningKey, signature::Signer};
    use p256::pkcs8::EncodePublicKey;

    #[tokio::test]
    async fn paused_peer_socket_still_unregisters_agent_promptly() {
        let state = Arc::new(State::for_tests());
        // Small buffer so outbound frames quickly hit backpressure when peer stops reading.
        let (peer, server) = tokio::io::duplex(256);
        let (peer_rd, mut peer_wr) = tokio::io::split(peer);
        let mut peer_rd = BufReader::new(peer_rd);

        let agent_task = tokio::spawn(run(
            state.clone(),
            Box::new(server),
            IpAddr::V4(Ipv4Addr::LOCALHOST),
        ));

        let challenge = read_frame(&mut peer_rd).await.ok().unwrap();
        let nonce = challenge["nonce"].as_str().unwrap();

        let key = SigningKey::from_bytes(&[7u8; 32].into()).unwrap();
        let spki = key.verifying_key().to_public_key_der().unwrap();
        let sig: DerSignature = key.sign(format!("pane-relay-v1:{nonce}").as_bytes());
        let id = id_from_spki(spki.as_bytes());

        let hello = json!({
            "t": "hello",
            "v": 1,
            "spki": b64url(spki.as_bytes()),
            "sig": b64url(sig.as_bytes()),
            "name": "test-host",
            "local": [],
        });
        write_line(&mut peer_wr, &frame(hello)).await.unwrap();
        let welcome = read_frame(&mut peer_rd).await.ok().unwrap();
        assert_eq!(welcome["t"], "welcome");

        // Stop reading from `peer_rd` while flooding outbound frames into the writer so its
        // `write_line` blocks on the full duplex buffer.
        let handle = state.agent(&id).expect("agent registered");
        let payload = "x".repeat(512);
        for _ in 0..8 {
            let _ = handle.tx.try_send(Out::Frame(payload.clone()));
        }
        tokio::time::sleep(Duration::from_millis(30)).await;

        // Close the peer's write half while keeping `peer_rd` alive and unread (simulating
        // a backpressured/stalled TCP send buffer during teardown).
        peer_wr.shutdown().await.unwrap();

        let done = tokio::time::timeout(Duration::from_secs(2), agent_task).await;
        assert!(
            done.is_ok(),
            "agent::run deadlocked waiting for blocked writer"
        );
        assert!(state.agent(&id).is_none(), "agent was not unregistered");
        drop(peer_rd);
    }
}
