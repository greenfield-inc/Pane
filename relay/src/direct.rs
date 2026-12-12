//! The iroh relay for direct paths (PROTOCOL.md "Direct paths"). An iroh relay
//! server runs in process on loopback; the https listener passes its paths to it.

use crate::Error;
use crate::io::BoxStream;
use crate::state::{Charge, Level, State, source};
use iroh_relay::server::{QuicConfig, RelayConfig, Server, ServerConfig};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

/// The iroh relay's websocket path and its latency probe.
pub const PATHS: [&str; 2] = ["/relay", "/ping"];

const SLOW_CONN_DELAY: Duration = Duration::from_secs(1);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const HALF_CLOSE_GRACE: Duration = Duration::from_secs(5);

/// Starts the iroh relay on a loopback port, plus QUIC address discovery on
/// `quic` when given (with the relay's own certificate).
pub async fn spawn(quic: Option<SocketAddr>, tls: &rustls::ServerConfig) -> Result<Server, Error> {
    let mut cfg = ServerConfig::default();
    cfg.relay = Some(RelayConfig::new((Ipv4Addr::LOCALHOST, 0)));
    cfg.quic = quic.map(|addr| {
        let mut q = QuicConfig::new(addr);
        q.server_config = Some(tls.clone());
        q
    });
    Ok(Server::spawn(cfg).await?)
}

/// Passes one decrypted https connection to the iroh relay, starting with the
/// request head already read. Limits apply per client IP address.
pub async fn proxy(state: Arc<State>, client: BoxStream, head: Vec<u8>, peer: IpAddr) {
    let idle = Duration::from_secs(state.cfg.idle_timeout_secs);
    proxy_with_timeouts(
        state,
        client,
        head,
        peer,
        CONNECT_TIMEOUT,
        idle,
        HALF_CLOSE_GRACE,
    )
    .await;
}

async fn proxy_with_timeouts(
    state: Arc<State>,
    client: BoxStream,
    head: Vec<u8>,
    peer: IpAddr,
    connect_timeout: Duration,
    idle: Duration,
    half_close_grace: Duration,
) {
    let Some(_slot) = state.client_slot(None) else {
        tracing::warn!(%peer, "direct relay client refused: relay at --max-connections");
        return;
    };
    let key = source(peer);
    match state.charge(Charge::Direct(&key), 1) {
        Level::Over => return,
        Level::Slow => tokio::time::sleep(SLOW_CONN_DELAY).await,
        Level::Ok => {}
    }
    let Ok(Ok(mut server)) =
        tokio::time::timeout(connect_timeout, TcpStream::connect(state.direct_addr)).await
    else {
        return;
    };
    if !matches!(
        tokio::time::timeout(connect_timeout, server.write_all(&head)).await,
        Ok(Ok(()))
    ) {
        return;
    }
    let started = Instant::now();
    let last = AtomicU64::new(0);
    let (cr, cw) = tokio::io::split(client);
    let (sr, sw) = server.into_split();
    let bridge = async {
        let c2s = copy(&state, &key, cr, sw, &last, started);
        let s2c = copy(&state, &key, sr, cw, &last, started);
        tokio::pin!(c2s);
        tokio::pin!(s2c);
        tokio::select! {
            _ = &mut s2c => {
                // Backend closed its half; bound how long a half-open client can linger.
                let _ = tokio::time::timeout(half_close_grace, c2s).await;
            }
            _ = &mut c2s => {
                let _ = tokio::time::timeout(half_close_grace, s2c).await;
            }
        }
    };
    tokio::select! {
        _ = bridge => {}
        _ = watch_idle(&last, started, idle) => {}
        _ = state.shutdown.cancelled() => {}
    }
}

async fn copy<R: AsyncRead + Unpin, W: AsyncWrite + Unpin>(
    state: &State,
    key: &str,
    mut r: R,
    mut w: W,
    last: &AtomicU64,
    started: Instant,
) {
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        let n = match r.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let elapsed = started.elapsed().as_millis() as u64;
        last.store(elapsed, Ordering::Relaxed);
        let wait = state.pace_direct(key, n as u64);
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
        // As in `client.rs`: TLS holds bytes back until a flush.
        if w.write_all(&buf[..n]).await.is_err() || w.flush().await.is_err() {
            break;
        }
    }
    let _ = w.shutdown().await;
}

async fn watch_idle(last: &AtomicU64, started: Instant, idle: Duration) {
    loop {
        let last_ms = last.load(Ordering::Relaxed);
        let deadline = started + Duration::from_millis(last_ms) + idle;
        if Instant::now() >= deadline {
            return;
        }
        tokio::time::sleep_until(deadline.into()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::io::test_tls;
    use crate::state::State;

    // The bytes a client sent last reach the iroh relay while the client waits for the answer,
    // over a link that takes only part of a TLS record at a time.
    #[tokio::test]
    async fn copy_delivers_the_last_bytes_while_the_sender_waits() {
        let state = State::for_tests();
        let (mut tls, mut peer) = test_tls::pair().await;
        let sent = vec![7u8; 4 * test_tls::PIPE];
        // The sender stays open after its bytes, so `copy` never reaches the shutdown that
        // would also flush.
        let (mut sender, source) = tokio::io::duplex(sent.len());
        sender.write_all(&sent).await.unwrap();
        let mut got = vec![0u8; sent.len()];
        let last = AtomicU64::new(0);
        let started = Instant::now();
        tokio::select! {
            _ = copy(&state, "test", source, &mut tls, &last, started) => panic!("copy ended while the sender was open"),
            read = tokio::time::timeout(Duration::from_secs(5), peer.read_exact(&mut got)) => {
                read.expect("the peer got every byte").unwrap();
            }
        }
        assert_eq!(got, sent);
        drop(sender);
    }

    #[tokio::test]
    async fn half_open_client_releases_slot_promptly_after_backend_closes() {
        let backend = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let backend_addr = backend.local_addr().unwrap();
        let backend_task = tokio::spawn(async move {
            let (mut sock, _) = backend.accept().await.unwrap();
            let mut buf = [0u8; 64];
            let _ = sock.read(&mut buf).await;
            let _ = sock
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n")
                .await;
            // Backend closes its socket while client stays half-open.
        });

        let mut state = State::for_tests();
        state.direct_addr = backend_addr;
        let state = Arc::new(state);
        let (_client_peer, client_stream) = tokio::io::duplex(4096);
        let client: BoxStream = Box::new(client_stream);

        let result = tokio::time::timeout(
            Duration::from_secs(2),
            proxy_with_timeouts(
                state.clone(),
                client,
                b"GET /ping HTTP/1.1\r\nhost: test\r\n\r\n".to_vec(),
                IpAddr::V4(Ipv4Addr::LOCALHOST),
                Duration::from_secs(1),
                Duration::from_secs(30),
                Duration::from_millis(100),
            ),
        )
        .await;
        assert!(result.is_ok(), "direct::proxy leaked on half-open client");
        assert_eq!(state.open_clients(), 0, "ClientSlot was not released");
        backend_task.await.unwrap();
    }

    #[tokio::test]
    async fn idle_direct_proxy_times_out_and_releases_slot() {
        let backend = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let backend_addr = backend.local_addr().unwrap();
        let _backend_task = tokio::spawn(async move {
            let (mut sock, _) = backend.accept().await.unwrap();
            let mut buf = [0u8; 64];
            let _ = sock.read(&mut buf).await;
            // Hold backend open silently forever.
            std::future::pending::<()>().await;
        });

        let mut state = State::for_tests();
        state.direct_addr = backend_addr;
        let state = Arc::new(state);
        let (_client_peer, client_stream) = tokio::io::duplex(4096);
        let client: BoxStream = Box::new(client_stream);

        let result = tokio::time::timeout(
            Duration::from_secs(2),
            proxy_with_timeouts(
                state.clone(),
                client,
                b"GET /relay HTTP/1.1\r\nhost: test\r\n\r\n".to_vec(),
                IpAddr::V4(Ipv4Addr::LOCALHOST),
                Duration::from_secs(1),
                Duration::from_millis(120),
                Duration::from_secs(5),
            ),
        )
        .await;
        assert!(result.is_ok(), "idle direct::proxy did not time out");
        assert_eq!(state.open_clients(), 0, "ClientSlot was not released");
    }
}
