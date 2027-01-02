//! The loopback port the app sends plain requests to, and a check that it is
//! still ours.
//!
//! iOS can close a sleeping app's listening sockets, and another app can then
//! bind the same port. So the app calls [`PortCheck::is_open`] before each
//! request: it connects to the port and asks whether this listener took it.

use std::{
    collections::HashMap,
    io,
    net::{Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::Duration,
};

use tokio::{
    net::{TcpListener, TcpSocket, TcpStream},
    sync::oneshot,
    time::timeout,
};

/// Loopback answers within a millisecond; the rest is a busy phone.
const CHECK_TIMEOUT: Duration = Duration::from_millis(500);

/// Checks under way, by the port each one connects from.
type Checks = Arc<Mutex<HashMap<u16, oneshot::Sender<()>>>>;

pub struct LocalPort {
    listener: TcpListener,
    address: SocketAddr,
    checks: Checks,
}

impl LocalPort {
    pub async fn bind(address: SocketAddr) -> io::Result<LocalPort> {
        let listener = TcpListener::bind(address).await?;
        let address = listener.local_addr()?;
        Ok(LocalPort {
            listener,
            address,
            checks: Checks::default(),
        })
    }

    pub fn port(&self) -> u16 {
        self.address.port()
    }

    pub fn check(&self) -> PortCheck {
        PortCheck {
            address: self.address,
            checks: self.checks.clone(),
        }
    }

    /// The next connection that is not one of our own checks.
    pub async fn accept(&self) -> io::Result<TcpStream> {
        loop {
            let (tcp, peer) = self.listener.accept().await?;
            let Some(check) = self.checks.lock().unwrap().remove(&peer.port()) else {
                return Ok(tcp);
            };
            check.send(()).ok();
        }
    }
}

#[derive(Clone)]
pub struct PortCheck {
    address: SocketAddr,
    checks: Checks,
}

impl PortCheck {
    /// Whether a connection to the port reaches this process's listener now.
    pub async fn is_open(&self) -> bool {
        let Ok((socket, from)) = bound_socket() else {
            return false;
        };
        let (accepted, answer) = oneshot::channel();
        self.checks.lock().unwrap().insert(from, accepted);
        let ours = async {
            let _connection = socket.connect(self.address).await.ok()?;
            answer.await.ok()
        };
        let open = matches!(timeout(CHECK_TIMEOUT, ours).await, Ok(Some(())));
        self.checks.lock().unwrap().remove(&from);
        open
    }
}

/// A socket bound before it connects, so its port is known before the listener sees it.
fn bound_socket() -> io::Result<(TcpSocket, u16)> {
    let socket = TcpSocket::new_v4()?;
    // Closing resets the connection: a check per request leaves nothing in TIME_WAIT.
    socket.set_zero_linger()?;
    socket.bind((Ipv4Addr::LOCALHOST, 0).into())?;
    let port = socket.local_addr()?.port();
    Ok((socket, port))
}
