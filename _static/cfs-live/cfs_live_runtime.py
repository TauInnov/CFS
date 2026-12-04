"""Python side of the in-page live cells; runs in Pyodide inside the Web Worker.

The worker calls run_cell(run_id, code, filename, silent) for each cell. Output
goes back to the page through the JavaScript function `cfs_emit(message)`:

    {"type": "stream", "run": id, "name": "stdout" | "stderr", "text": str}
    {"type": "display", "run": id, "mime": "image/png" | "text/html" | "text/plain", "data": str}

Figures behave as in Jupyter's inline backend: plt.show(), or the end of the
cell, sends every open figure as a PNG (bbox_inches="tight", the figure's own
dpi) and closes it. In a silent run (a cell that only has to run so that later
cells see its variables) nothing is sent and figures are closed undrawn.
"""

import ast
import base64
import builtins
import io
import linecache
import os
import sys
import time
import traceback
import types

from js import cfs_emit
from pyodide.code import eval_code_async
from pyodide.ffi import to_js
from js import Object

os.environ["MPLBACKEND"] = "module://cfs_mpl_backend"

MAX_OUTPUT = 200_000          # characters of text output per cell
_run = {"id": None, "silent": False, "sent": 0, "truncated": False}
NAMESPACE = {"__name__": "__main__", "__builtins__": builtins}


def _emit(message):
    message["run"] = _run["id"]
    cfs_emit(to_js(message, dict_converter=Object.fromEntries))


class _Stream(io.TextIOBase):
    """stdout or stderr: buffered, flushed at newlines every 50 ms and at the end."""

    def __init__(self, name):
        self.name = name
        self.buffer_ = []
        self.last = 0.0

    def writable(self):
        return True

    def write(self, text):
        if _run["silent"] or not text:
            return len(text)
        self.buffer_.append(text)
        now = time.monotonic()
        if "\n" in text and now - self.last > 0.05:
            self.flush()
        return len(text)

    def flush(self):
        if not self.buffer_:
            return
        text = "".join(self.buffer_)
        self.buffer_ = []
        self.last = time.monotonic()
        room = MAX_OUTPUT - _run["sent"]
        if room <= 0:
            if not _run["truncated"]:
                _run["truncated"] = True
                _emit({"type": "stream", "name": "stderr",
                       "text": "\n[output truncated after %d characters]\n" % MAX_OUTPUT})
            return
        text = text[:room]
        _run["sent"] += len(text)
        _emit({"type": "stream", "name": self.name, "text": text})


STDOUT, STDERR = _Stream("stdout"), _Stream("stderr")


def _flush_streams():
    STDOUT.flush()
    STDERR.flush()


def display(*objects):
    """Jupyter's display(): figures as PNG, objects with _repr_html_ as HTML, else repr."""
    for obj in objects:
        if _run["silent"]:
            continue
        _flush_streams()
        fig_class = None
        if "matplotlib.figure" in sys.modules:
            fig_class = sys.modules["matplotlib.figure"].Figure
        if fig_class is not None and isinstance(obj, fig_class):
            _emit({"type": "display", "mime": "image/png", "data": _png(obj)})
            continue
        html = getattr(obj, "_repr_html_", None)
        if callable(html):
            try:
                text = html()
            except Exception:
                text = None
            if text:
                _emit({"type": "display", "mime": "text/html", "data": text})
                continue
        _emit({"type": "display", "mime": "text/plain", "data": repr(obj)})


def _png(fig):
    buffer = io.BytesIO()
    fig.savefig(buffer, format="png", bbox_inches="tight")
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def show_figures(*args, **kwargs):
    """plt.show() and the end of every cell: send open figures, then close them."""
    if "matplotlib.pyplot" not in sys.modules:
        return
    from matplotlib._pylab_helpers import Gcf
    import matplotlib.pyplot as plt

    if not _run["silent"]:
        _flush_streams()
        for manager in Gcf.get_all_fig_managers():
            _emit({"type": "display", "mime": "image/png", "data": _png(manager.canvas.figure)})
    plt.close("all")


# A matplotlib backend module, so that plt.show() reaches show_figures. Kept in
# its own directory: os.listdir() in the student's working directory stays clean.
os.makedirs("/cfs", exist_ok=True)
with open("/cfs/cfs_mpl_backend.py", "w") as f:
    f.write(
        "from matplotlib.backends.backend_agg import FigureCanvasAgg as FigureCanvas\n"
        "from matplotlib.backend_bases import FigureManagerBase as FigureManager\n"
        "def show(*args, **kwargs):\n"
        "    import cfs_live_runtime\n"
        "    cfs_live_runtime.show_figures()\n"
    )
sys.path.insert(0, "/cfs")


def _no_input(prompt=""):
    raise RuntimeError("input() is not available when code runs in the page. "
                       "Give the value in the code instead.")


builtins.display = display
builtins.input = _no_input


def warm_up(modules):
    """Import the modules the page's cells import, ahead of the first run.
    Returns the seconds each import took."""
    import importlib
    took = {}
    for name in modules:
        started = time.monotonic()
        try:
            importlib.import_module(name)
        except Exception:
            pass          # e.g. `from numpy import pi`: pi is not a module
        took["import " + name] = round(time.monotonic() - started, 2)
    return to_js(took, dict_converter=Object.fromEntries)


def versions(packages):
    import importlib.metadata
    found = {"python": sys.version.split()[0]}
    for name in packages:
        try:
            found[name] = importlib.metadata.version(name)
        except Exception:
            pass
    return to_js(found, dict_converter=Object.fromEntries)


def _short_traceback(exc):
    """The traceback without Pyodide's frames or this runner's, as Jupyter shows it."""
    frames = [f for f in traceback.extract_tb(exc.__traceback__)
              if "/_pyodide/" not in f.filename and "/pyodide/" not in f.filename
              and not f.filename.startswith("/cfs/")]
    lines = ["Traceback (most recent call last):\n"]
    lines += traceback.format_list(frames)
    lines += traceback.format_exception_only(type(exc), exc)
    error_line = None
    for f in reversed(frames):
        if f.filename == _run.get("filename"):
            error_line = f.lineno
            break
    if isinstance(exc, SyntaxError) and exc.filename == _run.get("filename"):
        error_line = exc.lineno
    return "".join(lines), error_line


async def run_cell(run_id, code, filename, silent):
    """Run one cell in the shared namespace. Returns a dict for the page."""
    _run.update(id=run_id, silent=bool(silent), sent=0, truncated=False, filename=filename)
    linecache.cache[filename] = (len(code), None, code.splitlines(True), filename)
    old_out, old_err = sys.stdout, sys.stderr
    sys.stdout, sys.stderr = STDOUT, STDERR
    started = time.monotonic()
    try:
        result = await eval_code_async(code, NAMESPACE, filename=filename)
        if result is not None and not silent:
            display(result)
        show_figures()
        _flush_streams()
        return to_js({"ok": True, "seconds": time.monotonic() - started},
                     dict_converter=Object.fromEntries)
    except BaseException as exc:            # KeyboardInterrupt and SystemExit too
        _flush_streams()
        try:
            show_figures()
        except Exception:
            pass
        text, line = _short_traceback(exc)
        return to_js({"ok": False, "seconds": time.monotonic() - started,
                      "ename": type(exc).__name__, "evalue": str(exc),
                      "traceback": text, "line": line},
                     dict_converter=Object.fromEntries)
    finally:
        sys.stdout, sys.stderr = old_out, old_err
