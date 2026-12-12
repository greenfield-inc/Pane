//! Client connections for a computer's names: passed through to the computer still encrypted.

use crate::id::random_b64url;
use crate::state::{Level, Out, State, frame, source};
use serde_json::json;
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::oneshot;

const DATA_DEADLINE: Duration = Duration::from_secs(10);
const SLOW_CONN_DELAY: Duration = Duration::from_secs(1);

pub async fn run(
    state: Arc<State>,
    client: TcpStream,
    peer: SocketAddr,
    hello: Vec<u8>,
    id: String,
) {
    if state.is_blocked(&id) {
        return;
    }
    // Limits count the client's source, so a flood slows and refuses only its sender. Counted
    // before the computer is looked up: a Pane retrying a computer that is gone counts too.
    let source = source(peer.ip());
    let level = state.charge_client(&id, &source);
    let Some(agent) = state.agent(&id) else {
        tracing::debug!(id, peer = %peer.ip(), "client for a computer that is not connected");
        return;
    };
    let Some(_slot) = state.client_slot(Some((&id, &source))) else {
        tracing::warn!(id, peer = %peer.ip(), "client refused: relay at --max-connections");
        return;
    };
    match level {
        Level::Over => {
            tracing::info!(id, peer = %peer.ip(), "client refused: too many new connections this minute");
            return;
        }
        Level::Slow => tokio::time::sleep(SLOW_CONN_DELAY).await,
        Level::Ok => {}
    }

    let conn = random_b64url::<16>();
    let (tx, rx) = oneshot::channel();
    state.add_pending(&conn, tx);
    let open = json!({"t": "open", "conn": conn, "peer": peer.ip().to_string()});
    if agent.tx.try_send(Out::Frame(frame(open))).is_err() {
        state.take_pending(&conn);
        state.cut(&id, "slow", "Control connection outbound queue is full.");
        return;
    }
    let mut data = match tokio::time::timeout(DATA_DEADLINE, rx).await {
        Ok(Ok(data)) => data,
        _ => {
            state.take_pending(&conn);
            tracing::info!(id, peer = %peer.ip(), "client closed: computer did not open a data connection in 10 s");
            return;
        }
    };
    if send_hello(&mut data, &hello).await.is_err() {
        return;
    }

    let started = Instant::now();
    let up = AtomicU64::new(hello.len() as u64);
    let down = AtomicU64::new(0);
    let last = AtomicU64::new(0);
    let idle = Duration::from_secs(state.cfg.idle_timeout_secs);
    let (cr, cw) = client.into_split();
    let (dr, dw) = tokio::io::split(data);
    let meter = Meter {
        state: &state,
        id: &id,
        source: &source,
        last: &last,
        started,
    };
    let reason = tokio::select! {
        _ = async {
            tokio::join!(meter.copy(cr, dw, &up), meter.copy(dr, cw, &down))
        } => "closed",
        _ = watch_idle(&last, started, idle) => "idle",
        _ = agent.cut.cancelled() => "cut off",
    };
    tracing::info!(
        id,
        peer = %peer.ip(),
        up = up.load(Ordering::Relaxed),
        down = down.load(Ordering::Relaxed),
        ms = started.elapsed().as_millis() as u64,
        reason,
        "client connection ended"
    );
}

/// Sends the client's ClientHello to the computer. The client then waits for the computer's
/// answer, so without a flush the part TLS held back would wait for the idle timeout.
async fn send_hello<W: AsyncWrite + Unpin>(data: &mut W, hello: &[u8]) -> std::io::Result<()> {
    data.write_all(hello).await?;
    data.flush().await
}

/// Paces one client connection's bytes to its address's rates.
struct Meter<'a> {
    state: &'a State,
    id: &'a str,
    source: &'a str,
    last: &'a AtomicU64,
    started: Instant,
}

impl Meter<'_> {
    async fn copy<R: AsyncRead + Unpin, W: AsyncWrite + Unpin>(
        &self,
        mut r: R,
        mut w: W,
        count: &AtomicU64,
    ) {
        let mut buf = vec![0u8; 16 * 1024];
        loop {
            let n = match r.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            let elapsed = self.started.elapsed().as_millis() as u64;
            self.last.store(elapsed, Ordering::Relaxed);
            count.fetch_add(n as u64, Ordering::Relaxed);
            let wait = self.state.pace_client(self.id, self.source, n as u64);
            if !wait.is_zero() {
                tokio::time::sleep(wait).await;
            }
            // TLS can accept the bytes yet hold some back until a flush; without one the
            // end of a request waits for the client's next bytes, or for it to give up.
            if w.write_all(&buf[..n]).await.is_err() || w.flush().await.is_err() {
                break;
            }
        }
        let _ = w.shutdown().await;
    }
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

    // As `direct::tests`: the end of a request reaches the computer while the client waits.
    #[tokio::test]
    async fn copy_delivers_the_last_bytes_while_the_client_waits() {
        let state = State::for_tests();
        let last = AtomicU64::new(0);
        let meter = Meter {
            state: &state,
            id: "test",
            source: "test",
            last: &last,
            started: Instant::now(),
        };
        let (mut tls, mut computer) = test_tls::pair().await;
        let sent = vec![7u8; 4 * test_tls::PIPE];
        // The client stays open after its bytes, so `copy` never reaches the shutdown that
        // would also flush.
        let (mut client, source) = tokio::io::duplex(sent.len());
        client.write_all(&sent).await.unwrap();
        let count = AtomicU64::new(0);
        let mut got = vec![0u8; sent.len()];
        tokio::select! {
            _ = meter.copy(source, &mut tls, &count) => panic!("copy ended while the client was open"),
            read = tokio::time::timeout(Duration::from_secs(5), computer.read_exact(&mut got)) => {
                read.expect("the computer got every byte").unwrap();
            }
        }
        assert_eq!(got, sent);
        drop(client);
    }

    #[tokio::test]
    async fn the_whole_client_hello_reaches_the_computer() {
        let (mut data, mut computer) = test_tls::pair().await;
        // Larger than the pipe, so part of its TLS record has to wait for the flush.
        let hello = vec![0x16u8; 3 * test_tls::PIPE];
        let mut got = vec![0u8; hello.len()];
        let (sent, read) = tokio::join!(send_hello(&mut data, &hello), async {
            tokio::time::timeout(Duration::from_secs(5), computer.read_exact(&mut got)).await
        });
        sent.unwrap();
        read.expect("the computer got the whole ClientHello")
            .unwrap();
        assert_eq!(got, hello);
    }
}
