//! A computer's own address (through the relay, or on the same network), for
//! the Pane app: each local connection becomes one TCP connection to the
//! address, with TLS to the computer's name. Nothing the app sent leaves the
//! phone until the computer has shown its pinned key.

use std::{
    io,
    net::{IpAddr, UdpSocket},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::Duration,
};

use tokio::{
    net::TcpStream,
    task::JoinSet,
    time::{sleep, timeout},
};
use tokio_rustls::client::TlsStream;

use crate::{
    local_port::LocalPort,
    pinned_tls::{PinnedTls, is_wrong_key},
};

const DIAL_TIMEOUT: Duration = Duration::from_secs(15);
const NETWORK_CHECK: Duration = Duration::from_secs(2);

/// Carries connections to `address` (`host:port`) until the listener fails.
/// Dropping this ends every connection it carries. `wrong_key` says whether
/// the last attempt reached a server with another key, and `carried` how many
/// connections are open now.
pub async fn run(
    port: LocalPort,
    address: String,
    tls: PinnedTls,
    wrong_key: Arc<AtomicBool>,
    carried: Arc<AtomicUsize>,
) -> Result<(), String> {
    let mut open = JoinSet::new();
    loop {
        tokio::select! {
            accepted = port.accept() => {
                let tcp = accepted.map_err(|e| e.to_string())?;
                open.spawn(forward(tcp, address.clone(), tls.clone(), wrong_key.clone()));
            }
            Some(_) = open.join_next() => {}
        }
        carried.store(open.len(), Ordering::Release);
    }
}

async fn forward(mut tcp: TcpStream, address: String, tls: PinnedTls, wrong_key: Arc<AtomicBool>) {
    let dialed = timeout(DIAL_TIMEOUT, dial(&address, &tls))
        .await
        .unwrap_or_else(|_| Err(io::ErrorKind::TimedOut.into()));
    // Set before the local connection drops, so the app's failed request finds it.
    wrong_key.store(dialed.as_ref().is_err_and(is_wrong_key), Ordering::Release);
    let Ok((mut stream, from)) = dialed else {
        return;
    };
    tcp.set_nodelay(true).ok();
    tokio::select! {
        _ = tokio::io::copy_bidirectional(&mut tcp, &mut stream) => {}
        () = address_gone(from) => {}
    }
}

async fn dial(address: &str, tls: &PinnedTls) -> io::Result<(TlsStream<TcpStream>, IpAddr)> {
    let tcp = TcpStream::connect(address).await?;
    tcp.set_nodelay(true)?;
    let from = tcp.local_addr()?.ip();
    let stream = tls.connector.connect(tls.server_name.clone(), tcp).await?;
    Ok((stream, from))
}

/// Resolves once the phone no longer has `address`: it left that network, so a
/// connection from it is dead, and the app would wait on it for an answer.
async fn address_gone(address: IpAddr) {
    loop {
        sleep(NETWORK_CHECK).await;
        if UdpSocket::bind((address, 0)).is_err_and(|e| e.kind() == io::ErrorKind::AddrNotAvailable)
        {
            return;
        }
    }
}
