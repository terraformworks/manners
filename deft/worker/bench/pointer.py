"""Independent pointer on Tart's loopback virtual console. No host input APIs."""
import json
import sys
from urllib.parse import urlsplit, unquote
from vncdotool import api

url = urlsplit(json.loads(sys.stdin.readline()))
if url.scheme != "vnc" or url.hostname not in ("127.0.0.1", "localhost", "::1") or not url.port:
    raise ValueError("expected a local Tart VNC endpoint")
with api.connect("127.0.0.1::" + str(url.port), password=unquote(url.password or ""), timeout=8) as client:
    # The handshake and initial framebuffer request precede the timed fault.
    # This asks for one virtual framebuffer. It never writes a screenshot.
    client.refreshScreen()
    print("ready", flush=True)
    if sys.stdin.readline().strip() == "inject":
        client.mouseMove(50, 50)
        client.mouseMove(52, 50)
        print("injected", flush=True)
