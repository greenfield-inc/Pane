import json
import os
import shutil
import socket
import threading
import unittest
from unittest.mock import patch

from runpane.daemon_client import PaneDaemonClientError, get_pane_daemon_endpoint, invoke_daemon


@unittest.skipUnless(hasattr(os, "getuid"), "Windows uses a named pipe")
class SocketOwnerTest(unittest.TestCase):
    def listen(self, pane_dir):
        path = get_pane_daemon_endpoint(pane_dir)["path"]
        os.mkdir(os.path.dirname(path), 0o700)
        self.addCleanup(shutil.rmtree, os.path.dirname(path), True)
        server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.addCleanup(server.close)
        server.bind(path)
        server.listen()

        def answer():
            try:
                client, _ = server.accept()
            except OSError:
                return
            with client:
                self.received.append(client.recv(65536))
                client.sendall(json.dumps({"type": "response", "id": 1, "ok": True, "result": "answered"}).encode() + b"\n")

        threading.Thread(target=answer, daemon=True).start()

    def test_connects_to_its_own_folder_and_sends_nothing_to_another_users(self):
        self.received = []
        pane_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), f"socket-owner-py-{os.getpid()}")
        self.listen(pane_dir)
        self.assertEqual(invoke_daemon("runpane:doctor", [], pane_dir, 5_000), "answered")
        self.received.clear()

        # As another user, this user's folder is the foreign one.
        with patch.object(os, "getuid", return_value=os.getuid() + 1):
            self.listen(pane_dir)
            with self.assertRaises(PaneDaemonClientError) as raised:
                invoke_daemon("runpane:doctor", [], pane_dir, 5_000)
        self.assertEqual(raised.exception.code, "ERR_RUNPANE_DAEMON_FOREIGN_SOCKET")
        self.assertRegex(str(raised.exception), "belongs to another user.*Nothing was sent")
        self.assertEqual(self.received, [])
