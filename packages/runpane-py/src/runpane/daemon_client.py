from __future__ import annotations

import hashlib
import json
import math
import ntpath
import os
import posixpath
import re
import socket
import stat
import sys
import time
from typing import Any, Dict, List, Optional

FRAME_DELIMITER = b"\n"
UNIX_SOCKET_BASE_DIRECTORY = "/tmp"
DAEMON_SOCKET_FILENAME = "daemon.sock"
DEFAULT_TIMEOUT_MS = 130_000


# How soon a running Pane re-creates a deleted Unix socket: PANE_DAEMON_SOCKET_CHECK_INTERVAL_MS
# in main/src/daemon/server.ts. The Node CLI quotes the same number (`daemonClient.ts`).
DAEMON_SOCKET_RECREATE_SECONDS = 5


def doctor_command(pane_dir: Optional[str]) -> str:
    """`runpane doctor` for the Pane this call used, so it checks the same instance."""
    doctor = "runpane doctor"
    if pane_dir:
        doctor += " --pane-dir " + (pane_dir if re.fullmatch(r"[\w./:@\\-]+", pane_dir) else "'" + pane_dir.replace("'", "'\\''") + "'")
    return f"`{doctor}`"


def connect_next(pane_dir: Optional[str]) -> str:
    """Point `runpane doctor` at the Pane this call used."""
    return f"Open Pane on this machine, then check the connection with {doctor_command(pane_dir)}."


def missing_unix_socket_error(socket_path: str, app_directory: str, pane_dir: Optional[str]) -> "PaneDaemonClientError":
    """No socket where Pane listens: Pane is not running, or something deleted its socket while it ran
    (a /tmp cleanup). A running Pane re-creates it within seconds, an older one only on restart.
    The wording matches the Node CLI's."""
    return PaneDaemonClientError(
        f"No Pane daemon socket at {socket_path} (ENOENT). Pane is not running for {app_directory}, or its socket was deleted while it ran; a running Pane re-creates it within {DAEMON_SOCKET_RECREATE_SECONDS} s. Nothing was changed.",
        "ENOENT",
        f"Open Pane on this machine. If it is already open, wait {DAEMON_SOCKET_RECREATE_SECONDS} s and try again; if it still fails, quit and reopen Pane. Then check the connection with {doctor_command(pane_dir)}.",
        connection_failure=True,
    )


class PaneDaemonClientError(RuntimeError):
    """What happened and why in the message; the step to take in `next`."""

    def __init__(
        self,
        message: str,
        code: Optional[str] = None,
        next: Optional[str] = None,
        connection_failure: bool = False,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.next = next
        # True when no connection was made, so nothing reached Pane.
        self.connection_failure = connection_failure


def resolve_pane_directory(pane_dir: Optional[str] = None) -> str:
    return pane_dir or os.environ.get("PANE_DIR") or os.environ.get("FOOZOL_DIR") or os.path.join(os.path.expanduser("~"), ".pane")


def get_pane_daemon_endpoint(app_directory: str, platform: str = sys.platform) -> Dict[str, str]:
    resolved_app_directory = resolve_app_directory(app_directory, platform)
    if platform.startswith("win"):
        return {
            "transport": "pipe",
            "path": get_windows_pipe_name(resolved_app_directory),
        }

    return {
        "transport": "unix",
        "path": posixpath.join(get_unix_socket_directory_name(resolved_app_directory), DAEMON_SOCKET_FILENAME),
    }


def daemon_caller(env=None):
    """The Pane and tab this runpane runs in; Pane uses it to know which tab called (a message's sender, say), never to grant."""
    env = os.environ if env is None else env
    caller = {}
    pane_id = (env.get("PANE_SESSION_ID") or "").strip()
    panel_id = (env.get("PANE_PANEL_ID") or "").strip()
    if pane_id:
        caller["paneId"] = pane_id
    if panel_id:
        caller["panelId"] = panel_id
    return caller or None


def invoke_daemon(
    channel: str,
    args: Optional[List[Any]] = None,
    pane_dir: Optional[str] = None,
    timeout_ms: Optional[float] = None,
    event_include: Optional[List[str]] = None,
) -> Any:
    """`timeout_ms=math.inf` waits as long as the call takes, for requests that wait on a person."""
    app_directory = resolve_pane_directory(pane_dir)
    endpoint = get_pane_daemon_endpoint(app_directory)
    request = {
        "type": "request",
        "id": 1,
        "channel": channel,
        "args": args or [],
    }
    caller = daemon_caller()
    if caller:
        request["caller"] = caller
    encoded = encode_frame({
        "type": "request",
        "id": 0,
        "channel": "daemon:events",
        "args": [{"include": event_include or []}],
    })
    encoded += encode_frame(request)

    if endpoint["transport"] == "pipe":
        return invoke_windows_pipe(endpoint["path"], encoded, timeout_ms or DEFAULT_TIMEOUT_MS, channel, connect_next(pane_dir))
    return invoke_unix_socket(endpoint["path"], encoded, timeout_ms or DEFAULT_TIMEOUT_MS, connect_next(pane_dir), app_directory, pane_dir)


def assert_safe_unix_socket_endpoint(socket_path: str, next_step: str) -> None:
    socket_dir = os.path.dirname(socket_path)
    try:
        dir_stat = os.lstat(socket_dir)
    except FileNotFoundError:
        return

    if stat.S_ISLNK(dir_stat.st_mode) or not stat.S_ISDIR(dir_stat.st_mode):
        raise PaneDaemonClientError(
            f"Refusing to connect through unsafe Pane daemon socket directory {socket_dir}: expected a private directory, not a symlink.",
            "ERR_RUNPANE_DAEMON_UNSAFE_SOCKET",
            next_step,
            connection_failure=True,
        )
    if hasattr(os, "getuid") and dir_stat.st_uid != os.getuid():
        raise PaneDaemonClientError(
            f"Refusing to connect through Pane daemon socket directory {socket_dir} owned by uid {dir_stat.st_uid}.",
            "ERR_RUNPANE_DAEMON_UNSAFE_SOCKET",
            next_step,
            connection_failure=True,
        )
    if (dir_stat.st_mode & 0o077) != 0:
        raise PaneDaemonClientError(
            f"Refusing to connect through Pane daemon socket directory {socket_dir} with non-private permissions ({oct(dir_stat.st_mode & 0o777)}).",
            "ERR_RUNPANE_DAEMON_UNSAFE_SOCKET",
            next_step,
            connection_failure=True,
        )

    try:
        sock_stat = os.lstat(socket_path)
    except FileNotFoundError:
        return

    if stat.S_ISLNK(sock_stat.st_mode) or not stat.S_ISSOCK(sock_stat.st_mode):
        raise PaneDaemonClientError(
            f"Refusing to connect to unsafe Pane daemon socket {socket_path}: expected a Unix domain socket, not a symlink.",
            "ERR_RUNPANE_DAEMON_UNSAFE_SOCKET",
            next_step,
            connection_failure=True,
        )
    if hasattr(os, "getuid") and sock_stat.st_uid != os.getuid():
        raise PaneDaemonClientError(
            f"Refusing to connect to Pane daemon socket {socket_path} owned by uid {sock_stat.st_uid}.",
            "ERR_RUNPANE_DAEMON_UNSAFE_SOCKET",
            next_step,
            connection_failure=True,
        )


def invoke_unix_socket(
    socket_path: str,
    encoded_request: bytes,
    timeout_ms: float,
    next_step: str,
    app_directory: Optional[str] = None,
    pane_dir: Optional[str] = None,
) -> Any:
    assert_safe_unix_socket_endpoint(socket_path, next_step)
    decoder = PaneDaemonFrameDecoder()
    deadline = time.monotonic() + timeout_ms / 1000
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(socket_timeout(timeout_ms / 1000))
            try:
                client.connect(socket_path)
            except socket.timeout:
                raise
            except OSError as error:
                # Pane creates its data folder on first launch; with one, the missing socket is the thing to explain.
                if isinstance(error, FileNotFoundError) and app_directory is not None and os.path.exists(app_directory):
                    raise missing_unix_socket_error(socket_path, app_directory, pane_dir) from error
                raise PaneDaemonClientError(
                    f"Could not connect to Pane daemon at {socket_path}: {error}. Pane is not running, or it was started with a different PANE_DIR. Nothing was changed.",
                    "ERR_RUNPANE_DAEMON_CONNECT_FAILED",
                    next_step,
                    connection_failure=True,
                ) from error

            client.sendall(encoded_request)
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise socket.timeout()
                client.settimeout(socket_timeout(remaining))
                chunk = client.recv(65536)
                if not chunk:
                    raise PaneDaemonClientError(
                        f"Pane daemon closed the connection before responding at {socket_path}",
                        "ERR_RUNPANE_DAEMON_CLOSED",
                    )
                response = first_matching_response(decoder.push(chunk))
                if response is not None:
                    return response
    except socket.timeout as error:
        raise PaneDaemonClientError(
            f"Timed out waiting for Pane daemon at {socket_path} after {timeout_ms}ms",
            "ERR_RUNPANE_DAEMON_TIMEOUT",
        ) from error


def invoke_windows_pipe(pipe_path: str, encoded_request: bytes, timeout_ms: float, channel: str, next_step: str) -> Any:
    import _winapi
    import msvcrt

    decoder = PaneDaemonFrameDecoder()
    deadline = time.monotonic() + timeout_ms / 1000
    sent = False
    try:
        with open(pipe_path, "r+b", buffering=0) as pipe:
            pipe.write(encoded_request)
            sent = True
            handle = msvcrt.get_osfhandle(pipe.fileno())
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise PaneDaemonClientError(
                        f"Timed out waiting for Pane daemon at {pipe_path} after {timeout_ms}ms",
                        "ERR_RUNPANE_DAEMON_TIMEOUT",
                    )
                # Peek before reading: a synchronous named-pipe read has no timeout.
                available, _ = _winapi.PeekNamedPipe(handle)
                if not available:
                    time.sleep(min(0.01, remaining))
                    continue
                chunk = pipe.read(min(65536, available))
                if not chunk:
                    raise PaneDaemonClientError(
                        f"Pane daemon closed the connection before responding at {pipe_path}",
                        "ERR_RUNPANE_DAEMON_CLOSED",
                    )
                response = first_matching_response(decoder.push(chunk))
                if response is not None:
                    return response
    except OSError as error:
        # The code stays the same either way: watch retries on it.
        if sent:
            raise PaneDaemonClientError(
                f"Lost the connection to Pane daemon at {pipe_path} after {channel} was sent: {error}. Pane may have finished it.",
                "ERR_RUNPANE_DAEMON_CONNECT_FAILED",
                "Check whether the command took effect before running it again; " + next_step[0].lower() + next_step[1:],
            ) from error
        raise PaneDaemonClientError(
            f"Could not connect to Pane daemon at {pipe_path}: {error}. Pane is not running, or it was started with a different PANE_DIR. Nothing was changed.",
            "ERR_RUNPANE_DAEMON_CONNECT_FAILED",
            next_step,
            connection_failure=True,
        ) from error


def socket_timeout(seconds: float) -> Optional[float]:
    """A socket timeout in seconds; None blocks without a limit."""
    return None if math.isinf(seconds) else seconds


def first_matching_response(frames: List[Dict[str, Any]]) -> Optional[Any]:
    for frame in frames:
        if frame.get("type") != "response" or frame.get("id") != 1:
            continue
        if frame.get("ok") is True:
            return frame.get("result")
        error = frame.get("error") or {}
        raise PaneDaemonClientError(error.get("message", "Pane daemon request failed"), error.get("code"), error.get("next"))
    return None


def resolve_app_directory(app_directory: str, platform: str) -> str:
    if platform.startswith("win"):
        return ntpath.abspath(app_directory)
    return posixpath.abspath(app_directory)


def get_windows_pipe_name(app_directory: str) -> str:
    digest = hashlib.sha256(app_directory.lower().encode("utf-8")).hexdigest()[:16]
    return "\\\\.\\pipe\\pane-daemon-" + digest


def get_unix_socket_directory_name(app_directory: str) -> str:
    digest = hashlib.sha256(app_directory.encode("utf-8")).hexdigest()[:16]
    uid_suffix = f"-{os.getuid()}" if hasattr(os, "getuid") else ""
    return posixpath.join(UNIX_SOCKET_BASE_DIRECTORY, f"pane-daemon{uid_suffix}-{digest}")


def encode_frame(frame: Dict[str, Any]) -> bytes:
    return json.dumps(frame, separators=(",", ":")).encode("utf-8") + FRAME_DELIMITER


class PaneDaemonFrameDecoder:
    def __init__(self) -> None:
        self.buffer = b""

    def push(self, chunk: bytes) -> List[Dict[str, Any]]:
        self.buffer += chunk
        frames: List[Dict[str, Any]] = []
        while FRAME_DELIMITER in self.buffer:
            raw_frame, self.buffer = self.buffer.split(FRAME_DELIMITER, 1)
            if raw_frame.strip():
                frames.append(json.loads(raw_frame.decode("utf-8")))
        return frames
