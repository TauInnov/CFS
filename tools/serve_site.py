"""Serve the built site locally the way GitHub Pages does: under /CFS/.

    python tools/serve_site.py _build/html 8113

Then open http://localhost:8113/CFS/. The live code cells need a real server
(not file://): the browser loads Python in a module Web Worker, and serves
JavaScript modules and WebAssembly only with their proper types.
"""

import functools
import http.server
import posixpath
import sys

TYPES = {
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".wasm": "application/wasm",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".css": "text/css",
    ".py": "text/x-python",
    ".csv": "text/csv",
}
PREFIX = "/CFS/"


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, **TYPES}

    def translate_path(self, path):
        clean = path.split("?", 1)[0].split("#", 1)[0]
        if not clean.startswith(PREFIX):
            return ""          # 404 outside /CFS/
        return super().translate_path("/" + posixpath.relpath(clean, PREFIX))

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    root, port = sys.argv[1], int(sys.argv[2])
    handler = functools.partial(Handler, directory=root)
    print(f"Serving {root} on http://localhost:{port}/CFS/", flush=True)
    http.server.ThreadingHTTPServer(("127.0.0.1", port), handler).serve_forever()
