"""Runs the fake sign-in and MCP server that the unit tests use (tests/_fake_account.py) as a program.

    account-server.py '{"search_active_notams": {...}}'

The argument gives the result of each tool. It prints its address, and serves the tool calls it got
at /calls and the number of revoked sign-ins at /revoked, until it is stopped.
"""

import json
import sys
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tests._fake_account import FakeAccountServer  # noqa: E402

# A test starts several commands at once. Python lets only 5 connections wait, and resets the next one when it is busy.
ThreadingHTTPServer.request_queue_size = 128

server = FakeAccountServer()
for name, result in json.loads(sys.argv[1]).items():
    server.tool(name, result)
server.api.route("GET", "/calls", lambda _: (200, server.tool_calls))
server.api.route("GET", "/revoked", lambda _: (200, len(server.revoked_grants)))
server.start()
print(server.base, flush=True)
threading.Event().wait()
