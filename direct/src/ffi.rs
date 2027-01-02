//! C ABI for the Pane app: runs `connect` (a direct path) or `tunnel` (the
//! computer's own address) in-process, with TLS to the computer's name and its
//! pinned key. Swift calls these directly; Android
//! reaches them through `android.rs`.
//!
//! Strings in and out are UTF-8 JSON. Every string this returns is freed with
//! [`pane_direct_free_string`].

use std::{
    collections::HashMap,
    ffi::{CStr, CString, c_char},
    net::{Ipv4Addr, SocketAddr},
    panic::catch_unwind,
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        mpsc::{Receiver, RecvTimeoutError, channel},
    },
    time::Duration,
};

use iroh::{Endpoint, EndpointId};
use serde_json::{Value, json};
use tokio::{runtime::Runtime, task::JoinHandle};

use crate::{
    Emit, Relays, bind_endpoint, connect, emit_error,
    local_port::{LocalPort, PortCheck},
    pinned_tls::{Pin, PinnedTls},
    tunnel,
};

static RUNTIME: LazyLock<Runtime> = LazyLock::new(|| {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("pane-direct")
        .enable_all()
        .build()
        .expect("tokio runtime")
});

struct Session {
    /// A direct path's QUIC endpoint; a tunnel has none.
    endpoint: Option<Endpoint>,
    port: PortCheck,
    wrong_key: Arc<AtomicBool>,
    /// Open connections of a tunnel; a direct path doesn't count its own.
    carried: Arc<AtomicUsize>,
    task: JoinHandle<()>,
    events: Arc<Mutex<Receiver<Value>>>,
}

static SESSIONS: LazyLock<Mutex<HashMap<u64, Session>>> = LazyLock::new(Default::default);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// What `pane_direct_connect` takes.
struct Config {
    target: Target,
    tls: PinnedTls,
}

enum Target {
    /// The computer's own address, `host:port`.
    Address(String),
    /// Its node, over a direct path.
    Node {
        node_id: EndpointId,
        relays: Relays,
        direct_addrs: Vec<SocketAddr>,
    },
}

fn parse_config(text: &str) -> Result<Config, String> {
    let value: Value = serde_json::from_str(text).map_err(|e| format!("config: {e}"))?;
    let str_field = |name: &str| {
        value[name]
            .as_str()
            .ok_or_else(|| format!("config needs {name}"))
    };
    let list = |name: &str| -> Vec<String> {
        value[name]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|v| v.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default()
    };
    let pin = match value["computerId"].as_str() {
        Some(id) => Pin::ComputerId(id.into()),
        None => Pin::Fingerprint(str_field("fingerprint")?.into()),
    };
    let tls = PinnedTls::new(str_field("serverName")?, pin)?;
    if let Some(address) = value["address"].as_str() {
        return Ok(Config {
            target: Target::Address(address.into()),
            tls,
        });
    }
    let target = Target::Node {
        node_id: str_field("nodeId")?
            .parse()
            .map_err(|e| format!("nodeId: {e}"))?,
        relays: Relays {
            urls: list("relayUrls")
                .iter()
                .map(|u| u.parse().map_err(|e| format!("relayUrls {u}: {e}")))
                .collect::<Result<_, String>>()?,
            ca: None,
        },
        // An address this phone can't use (another family, a typo) is skipped, not fatal.
        direct_addrs: list("directAddrs")
            .iter()
            .filter_map(|a| a.parse().ok())
            .collect(),
    };
    Ok(Config { target, tls })
}

/// Starts a connection. Returns `{"id": n, "port": p}` (requests sent as
/// plain HTTP to `127.0.0.1:p` reach the computer over TLS) or `{"error"}`.
///
/// `config`: `{nodeId, relayUrls: [url], directAddrs: ["ip:port"], serverName, fingerprint}`
/// for a direct path, or `{address: "host:port", serverName, fingerprint}` for
/// the computer's own address. `computerId` in place of `fingerprint` accepts
/// the key that id is made from, for a phone that has only a pairing code.
///
/// # Safety
/// `config` is a valid NUL-terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pane_direct_connect(config: *const c_char) -> *mut c_char {
    let text = unsafe { CStr::from_ptr(config) }
        .to_string_lossy()
        .into_owned();
    let result = catch_unwind(|| start(&text)).unwrap_or_else(|_| Err("panicked".into()));
    to_c(match result {
        Ok((id, port)) => json!({ "id": id, "port": port }),
        Err(message) => json!({ "error": message }),
    })
}

/// Waits up to `timeout_ms` for the connection's next event: `{"t":"path",
/// "path":"direct"|"relay","rttMs"}` or `{"t":"error","message"}`. Returns null
/// on timeout, and `{"t":"closed"}` once the connection is closed.
#[unsafe(no_mangle)]
pub extern "C" fn pane_direct_next_event(id: u64, timeout_ms: u32) -> *mut c_char {
    let Some(events) = SESSIONS.lock().unwrap().get(&id).map(|s| s.events.clone()) else {
        return to_c(json!({ "t": "closed" }));
    };
    let events = events.lock().unwrap();
    match events.recv_timeout(Duration::from_millis(timeout_ms.into())) {
        Ok(event) => to_c(event),
        Err(RecvTimeoutError::Timeout) => std::ptr::null_mut(),
        Err(RecvTimeoutError::Disconnected) => to_c(json!({ "t": "closed" })),
    }
}

/// Whether the app can send to a connection's port, and why a request on it
/// failed: `{"open": bool, "wrongKey": bool, "carrying": bool}`. `open` is false once the port is
/// no longer this connection's (closed here, or by iOS while the app slept), so
/// call this right before each request. `wrongKey` is true when the last
/// attempt to reach the address found a server with another key. `carrying` is
/// true while a request, stream or WebSocket uses a connection to an address, so
/// closing it now would cut that; a direct path always says false.
#[unsafe(no_mangle)]
pub extern "C" fn pane_direct_check(id: u64) -> *mut c_char {
    let session = SESSIONS.lock().unwrap().get(&id).map(|s| {
        (
            s.port.clone(),
            s.wrong_key.load(Ordering::Acquire),
            s.carried.load(Ordering::Acquire) > 0,
        )
    });
    let (open, wrong_key, carrying) = match session {
        Some((port, wrong_key, carrying)) => {
            (RUNTIME.block_on(port.is_open()), wrong_key, carrying)
        }
        None => (false, false, false),
    };
    to_c(json!({ "open": open, "wrongKey": wrong_key, "carrying": carrying }))
}

/// Stops a connection and frees its port. Unknown ids are ignored.
#[unsafe(no_mangle)]
pub extern "C" fn pane_direct_close(id: u64) {
    let Some(session) = SESSIONS.lock().unwrap().remove(&id) else {
        return;
    };
    session.task.abort();
    if let Some(endpoint) = session.endpoint {
        RUNTIME.spawn(async move {
            tokio::time::timeout(Duration::from_secs(2), endpoint.close())
                .await
                .ok();
        });
    }
}

/// # Safety
/// `text` came from this library and is freed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pane_direct_free_string(text: *mut c_char) {
    if !text.is_null() {
        drop(unsafe { CString::from_raw(text) });
    }
}

fn start(text: &str) -> Result<(u64, u16), String> {
    let config = parse_config(text)?;
    let (tx, rx) = channel();
    let tx = Mutex::new(tx);
    let emit: Emit = Arc::new(move |event| {
        tx.lock().unwrap().send(event).ok();
    });
    let listener = RUNTIME
        .block_on(LocalPort::bind((Ipv4Addr::LOCALHOST, 0).into()))
        .map_err(|e| format!("listen: {e}"))?;
    let (port, check) = (listener.port(), listener.check());
    let wrong_key = Arc::new(AtomicBool::new(false));
    let carried = Arc::new(AtomicUsize::new(0));
    let (endpoint, task) = match config.target {
        Target::Address(address) => {
            let run = tunnel::run(
                listener,
                address,
                config.tls,
                wrong_key.clone(),
                carried.clone(),
            );
            (None, spawn(run, emit))
        }
        Target::Node {
            node_id,
            relays,
            direct_addrs,
        } => {
            let endpoint = RUNTIME.block_on(bind_endpoint(None, Vec::new(), None, &relays))?;
            let run = connect::run(
                endpoint.clone(),
                node_id,
                direct_addrs,
                relays.urls,
                listener,
                Some(config.tls),
                emit.clone(),
            );
            (Some(endpoint), spawn(run, emit))
        }
    };
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    SESSIONS.lock().unwrap().insert(
        id,
        Session {
            endpoint,
            port: check,
            wrong_key,
            carried,
            task,
            events: Arc::new(Mutex::new(rx)),
        },
    );
    Ok((id, port))
}

/// Runs a connection, and says why if it ends by itself.
fn spawn(
    run: impl Future<Output = Result<(), String>> + Send + 'static,
    emit: Emit,
) -> JoinHandle<()> {
    RUNTIME.spawn(async move {
        if let Err(message) = run.await {
            emit_error(&emit, message);
        }
    })
}

fn to_c(value: Value) -> *mut c_char {
    // JSON text never holds a NUL byte.
    CString::new(value.to_string()).unwrap().into_raw()
}
