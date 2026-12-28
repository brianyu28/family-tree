#!/usr/bin/env python3
"""Serve the viewer locally.

Like `python -m http.server`, but tells the browser to check for changes on
every load (`Cache-Control: no-cache`). Without that, after updating the
viewer a browser can mix cached old modules with new ones and fail to start.
Listens on localhost only.

    python serve.py              # serves this directory on port 8000
    python serve.py 8080         # another port
    python serve.py 8080 ~/copy  # another copy of the viewer

Then open http://localhost:8000/
"""

import functools
import http.server
import sys
from pathlib import Path


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    root = Path(sys.argv[2]).expanduser() if len(sys.argv) > 2 else Path(__file__).resolve().parent
    handler = functools.partial(NoCacheHandler, directory=str(root))
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
        print(f"Serving {root} at http://localhost:{port}/  (Ctrl+C to stop)")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
