import errno
import io
import json
import socket
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

from runpane.cli import parse_args
from runpane.daemon_client import PaneDaemonClientError
from runpane.doctor import collect_daemon_health
from runpane.notify import run_notify


class SocketAccessTest(unittest.TestCase):
    def test_notify_and_doctor_explain_connection_failures(self):
        endpoint = {"transport": "unix", "path": "/tmp/pane-test/daemon.sock"}
        args = ["notify", "--ui", "info", "--title", "Build finished", "--json"]
        for code in ("EPERM", "EACCES", "ENOENT", "ECONNREFUSED"):
            with self.subTest(code=code), patch("runpane.daemon_client.get_pane_daemon_endpoint", return_value=endpoint), \
                    patch.object(socket, "AF_UNIX", 1, create=True), patch.object(socket, "socket") as client:
                client.return_value.__enter__.return_value.connect.side_effect = OSError(getattr(errno, code), code)
                output = io.StringIO()
                with redirect_stdout(output):
                    self.assertEqual(run_notify(parse_args(args), {}), 0)
                result = json.loads(output.getvalue())
                if code in ("ENOENT", "ECONNREFUSED"):
                    self.assertEqual(result["unavailable"], "Pane is not running.")
                    continue
                self.assertIn(code, result["unavailable"])
                self.assertIn(endpoint["path"], result["unavailable"])
                self.assertRegex(result["unavailable"], "blocked.*sandbox")
                self.assertIn("sandbox.network.allowUnixSockets", result["next"])
                self.assertIn("terminals outside the sandbox", result["next"])
                with self.assertRaises(PaneDaemonClientError) as raised:
                    run_notify(parse_args(args + ["--check"]), {})
                self.assertEqual(raised.exception.code, code)
                self.assertEqual(raised.exception.next, result["next"])
                daemon = collect_daemon_health(None, endpoint)
                self.assertEqual(daemon["error"], result["unavailable"])
                self.assertEqual(daemon["nextCommand"], result["next"])
