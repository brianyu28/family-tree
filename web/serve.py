#!/usr/bin/env python3
"""Serve the web viewer locally.

Like `python -m http.server`, but tells the browser to check for changes on
every load (`Cache-Control: no-cache`). Without that, after updating the
viewer a browser can mix cached old modules with new ones and fail to start.
Listens on localhost only.

    python web/serve.py              # serves the repository root on port 8000
    python web/serve.py 8080         # another port
    python web/serve.py 8080 ~/data  # another directory (it must contain web/)

Then open http://localhost:8000/web/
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
    root = Path(sys.argv[2]).expanduser() if len(sys.argv) > 2 else Path(__file__).resolve().parent.parent
    handler = functools.partial(NoCacheHandler, directory=str(root))
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
        print(f"Serving {root} at http://localhost:{port}/web/  (Ctrl+C to stop)")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
