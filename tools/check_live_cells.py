"""Check the live code cells (_ext/cfs_live.py) in headless Chrome.

    python tools/check_live_cells.py SITE_DIR BASE_URL PROFILE_DIR SHOTS_DIR [steps] [pages]

SITE_DIR is the built site (_build/html) and BASE_URL the address it is
served at, for example with tools/serve_site.py:

    python tools/serve_site.py _build/html 8113    ->  http://localhost:8113/CFS/

PROFILE_DIR is a Chrome profile directory: a new one gives a cold start
(nothing cached), the same one again a warm start. Steps (default: all):

  compare   on every page with live cells, run every cell in the browser and
            compare each output with the output from the build: text exactly,
            tables by their text, figures by their size in pixels
  timing    open 10.1, press Run on its third code cell, time it until done
  interact  outputs waiting for Run, editing, saving across reloads, restoring,
            errors, an error in an earlier cell, stopping an endless loop, a new
            figure (on 10.1)
  shots     screenshots in light and dark mode and at phone width (10.1)

pages limits compare to the pages whose path matches it (fnmatch), for
example 'vendor/*' for weeks 1-6 or 'course/weeks/week_1[0-3]/*'.

Needs Chrome and websocket-client (pip install websocket-client).
"""

import base64
import fnmatch
import json
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import websocket

CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
PORT = 9334
DONE = "הסתיים"
ERROR = "שגיאה"


class Page:
    def __init__(self, ws_url):
        self.ws = websocket.create_connection(ws_url, timeout=600)
        self.n = 0

    def call(self, method, **params):
        self.n += 1
        self.ws.send(json.dumps({"id": self.n, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == self.n:
                if "error" in msg:
                    raise RuntimeError(msg["error"])
                return msg["result"]

    def js(self, expr, timeout=300):
        r = self.call("Runtime.evaluate", expression=expr, awaitPromise=True,
                      returnByValue=True, timeout=timeout * 1000)
        if "exceptionDetails" in r:
            raise RuntimeError(r["exceptionDetails"].get("exception", {}).get("description", r))
        return r["result"].get("value")

    def wait_for(self, expr, timeout=300, step=0.25):
        t0 = time.time()
        while time.time() - t0 < timeout:
            try:
                if self.js(expr):
                    return time.time() - t0
            except RuntimeError:
                pass
            time.sleep(step)
        return None

    def goto(self, url):
        self.call("Page.navigate", url=url)
        time.sleep(0.3)
        self.wait_for("document.readyState === 'complete' && !!window.cfsLive", 60)
        # the editors mount when the browser is idle
        self.wait_for("document.querySelectorAll('.cfs-editor').length === "
                      "document.querySelectorAll('.cfs-bar').length", 30)

    def click(self, selector):
        box = self.js(f"""(() => {{ const e = document.querySelector({json.dumps(selector)});
            e.scrollIntoView({{block: 'center'}}); const r = e.getBoundingClientRect();
            return [r.x + r.width / 2, r.y + r.height / 2]; }})()""")
        self.call("Input.dispatchMouseEvent", type="mouseMoved", x=box[0], y=box[1])
        time.sleep(0.15)
        for kind in ("mousePressed", "mouseReleased"):
            self.call("Input.dispatchMouseEvent", type=kind, x=box[0], y=box[1],
                      button="left", clickCount=1)

    def key(self, key, code, vk, modifiers=0, text=None):
        for kind in ("keyDown", "keyUp"):
            params = dict(type=kind, key=key, code=code, windowsVirtualKeyCode=vk, modifiers=modifiers)
            if text and kind == "keyDown":
                params["text"] = text
            self.call("Input.dispatchKeyEvent", **params)

    def status(self, i):
        return self.js(f"document.querySelector('.cfs-cell-{i} .cfs-status').textContent")

    def wait_status(self, i, timeout=300):
        return self.wait_for(f"/{DONE}|{ERROR}|נעצר/.test(document.querySelector('.cfs-cell-{i} .cfs-status').textContent)",
                             timeout, 0.1)

    def shot(self, selector, path, pad=16, max_height=1400, fixed=False):
        # A fixed element (the status pill) is taken where it is on screen:
        # capturing beyond the viewport stretches the viewport and moves it.
        scroll = "" if fixed else "e.scrollIntoView({block: 'start'}); window.scrollBy(0, -80);"
        r = self.js(f"""(() => {{ const e = document.querySelector({json.dumps(selector)});
            {scroll}
            const b = e.getBoundingClientRect();
            return [b.x + scrollX, b.y + scrollY, b.width, b.height]; }})()""")
        if not fixed:
            time.sleep(0.6)
        clip = {"x": max(r[0] - pad, 0), "y": max(r[1] - pad, 0), "width": r[2] + 2 * pad,
                "height": min(r[3] + 2 * pad, max_height), "scale": 1}
        data = self.call("Page.captureScreenshot", format="png", clip=clip,
                         captureBeyondViewport=not fixed)["data"]
        Path(path).write_bytes(base64.b64decode(data))


def png_size(b64):
    raw = base64.b64decode(b64[:100] + "=" * (-len(b64[:100]) % 4))
    return int.from_bytes(raw[16:20], "big"), int.from_bytes(raw[20:24], "big")


def norm(text):
    return re.sub(r"[ \t]+\n", "\n", text).strip()


# The outputs of every cell on the page, from the build (static) or from the
# browser run (live, in the same markup): text, tables as text, figure sizes.
OUTPUTS_JS = """((live) => {
  const out = {};
  document.querySelectorAll('[class*="cfs-cell-"]').forEach((n) => {
    const i = +[...n.classList].find((k) => k.startsWith('cfs-cell-')).slice(9);
    const so = n.querySelector(live ? ':scope > .cfs-output' : ':scope > .cell_output:not(.cfs-output)');
    if (!so || so.hidden) return;
    out[i] = {
      text: [...so.querySelectorAll('.output.stream pre, .output.text_plain pre')].map((p) => p.textContent).join('\\n'),
      html: [...so.querySelectorAll('.output.text_html')].map((h) => h.innerText).join('\\n'),
      imgs: [...so.querySelectorAll('img')].map((im) => [im.naturalWidth, im.naturalHeight]),
    };
  });
  return out;
})"""


def squash(text):
    return re.sub(r"\s+", " ", text).strip()


def step_timing(p, base, shots):
    url = base + "course/weeks/week_10/10_1_measured_series.html"
    t0 = time.time()
    p.goto(url)
    load = time.time() - t0
    p.click(".cfs-cell-11 .cfs-run")
    t1 = time.time()
    p.wait_for("cfsLive.kernel.status === 'ready' || cfsLive.kernel.status === 'busy'", 300, 0.1)
    python_ready = time.time() - t1
    p.wait_status(11)
    total = time.time() - t1
    status = p.status(11)
    out = p.js("document.querySelector('.cfs-cell-11 .cfs-output').innerText")
    versions = p.js("cfsLive.kernel.versions")
    worker_timings = p.js("cfsLive.kernel.timings")
    # A second cell on the same page, Python already running
    p.click(".cfs-cell-8 .cfs-run")
    t2 = time.time()
    p.wait_status(8)
    second = time.time() - t2
    p.shot(".cfs-cell-11", Path(shots) / "cell_after_run.png")

    # The usual case: the pointer rests on the code while the student reads it
    # (that starts Python), and Run comes a few seconds later.
    p.goto(url)
    box = p.js("""(() => { const e = document.querySelector('.cfs-cell-11 .cfs-editor');
        e.scrollIntoView({block: 'center'}); const r = e.getBoundingClientRect();
        return [r.x + 40, r.y + 10]; })()""")
    p.call("Input.dispatchMouseEvent", type="mouseMoved", x=box[0], y=box[1])
    time.sleep(8)
    p.click(".cfs-cell-11 .cfs-run")
    t3 = time.time()
    p.wait_status(11)
    after_reading = time.time() - t3
    return {"page_load_s": round(load, 1), "click_to_python_ready_s": round(python_ready, 1),
            "click_to_output_s": round(total, 1), "status": status, "output": out,
            "second_cell_s": round(second, 2),
            "hover_8s_then_click_to_output_s": round(after_reading, 1),
            "worker_timings_s": worker_timings, "versions": versions}


def live_pages(site, pattern="*"):
    site = Path(site)
    pages = (str(f.relative_to(site)).replace("\\", "/") for f in site.rglob("*.html"))
    return sorted(page for page in pages if fnmatch.fnmatch(page, pattern)
                  and 'id="cfs-live-data"' in (site / page).read_text(encoding="utf-8", errors="ignore"))


def same_figures(a, b):
    return len(a) == len(b) and all(abs(x[0] - y[0]) <= 3 and abs(x[1] - y[1]) <= 3
                                    for x, y in zip(a, b))


def step_compare(p, base, site, pattern="*"):
    report, problems = [], 0
    for page in live_pages(site, pattern):
        p.goto(base + page)
        # The build's outputs wait for Run (hidden on screen): show them to read them.
        p.js("document.querySelectorAll('.cfs-await').forEach((e) => e.classList.remove('cfs-await')); true")
        p.wait_for("[...document.querySelectorAll('.cell_output img')].every((i) => i.complete)", 30)
        static = p.js(OUTPUTS_JS + "(false)")
        t0 = time.time()
        results = p.js("cfsLive.runAllForCheck()", 900)
        secs = time.time() - t0
        p.wait_for("[...document.querySelectorAll('.cfs-output img')].every((i) => i.complete)", 30)
        live = p.js(OUTPUTS_JS + "(true)")
        for r in results:
            i = str(r["i"])
            row = {"page": page, "cell": r["i"], "role": r["role"]}
            if r["role"] == "visible":
                got = live.get(i, {"text": "", "html": "", "imgs": []})
            else:   # hidden cells are not shown: compare the data they sent
                got = {"text": "".join(o.get("text", "") for o in r["outputs"] if o.get("stream") == "stdout"),
                       "html": "", "imgs": [list(png_size(o["data"])) for o in r["outputs"]
                                            if o.get("mime") == "image/png"]}
            expected_error = "raises-exception" in r["tags"]
            if not r["ok"] and not expected_error:
                verdict = "ERROR " + str(r["ename"])
                row["traceback"] = (live.get(i) or {}).get("text", "")[-600:]
            elif i in static:
                st = static[i]
                diffs = []
                if norm(st["text"]) != norm(got["text"]):
                    diffs.append("TEXT DIFFERS")
                    row["static_text"], row["live_text"] = st["text"][:600], got["text"][:600]
                if squash(st["html"]) != squash(got["html"]):
                    diffs.append("TABLE DIFFERS")
                    row["static_html"], row["live_html"] = st["html"][:600], got["html"][:600]
                if not same_figures(st["imgs"], got["imgs"]):
                    diffs.append("FIGURES DIFFER")
                    row["figures"] = {"static": st["imgs"], "live": got["imgs"]}
                verdict = "; ".join(diffs) or "same"
            elif got["text"] or got["html"] or got["imgs"]:
                verdict = "live only (no output on the page)"
            else:
                verdict = "no output either way"
            row["verdict"] = verdict
            if verdict.startswith(("ERROR", "TEXT", "TABLE", "FIGURES")):
                problems += 1
            report.append(row)
        report.append({"page": page, "cells": len(results), "run_all_s": round(secs, 1)})
    return problems, report


def set_code(p, i, code):
    p.js(f"cfsLive.cells.find((c) => c.i === {i}).editor.setCode({json.dumps(code)}); true")


def step_interact(p, base):
    url = base + "course/weeks/week_10/10_1_measured_series.html"
    checks = {}
    p.goto(url)
    p.js("localStorage.clear(); true")
    p.goto(url)

    # 0. Nothing shows under a visible cell before its Run button; the outputs
    # of cells whose code is hidden (figures) stay
    shown = "(e) => !!e && getComputedStyle(e).display !== 'none'"
    checks["outputs_wait_for_run"] = {
        "visible_cells_showing_output": p.js(f"[...document.querySelectorAll('.cfs-live-cell')].filter((n) => ({shown})(n.querySelector(':scope > .cell_output, :scope > details.below-input'))).length"),
        "hidden_code_outputs_shown": p.js(f"[...document.querySelectorAll('[class*=\"cfs-cell-\"]:not(.cfs-live-cell) > .cell_output')].filter({shown}).length"),
    }
    checks["outputs_wait_for_run"]["ok"] = checks["outputs_wait_for_run"]["visible_cells_showing_output"] == 0

    # 1. Type into a cell with the keyboard and run it with Shift+Enter
    p.click(".cfs-cell-5 .cm-content")
    p.key("End", "End", 35, modifiers=2)                 # Ctrl+End: end of the cell
    p.call("Input.insertText", text="\nprint('typed:', vy.shape[1])")
    time.sleep(0.4)
    edited_status = p.status(5)
    p.key("Enter", "Enter", 13, modifiers=8, text="\r")  # Shift+Enter
    p.wait_status(5)
    out5 = p.js("document.querySelector('.cfs-cell-5 .cfs-output').innerText")
    checks["typed_and_shift_enter"] = {
        "status_while_edited": edited_status, "status": p.status(5),
        "ok": "typed: 64" in out5 and "(3, 64) (3, 63)" in out5,
        "static_output_hidden": p.js("document.querySelector('.cfs-cell-5 > .cell_output:not(.cfs-output)').classList.contains('cfs-hidden')"),
    }

    # 2. The edit survives a reload
    time.sleep(0.5)
    p.goto(url)
    checks["edit_kept_after_reload"] = {
        "ok": p.js("cfsLive.cells.find((c) => c.i === 5).editor.getCode().includes(\"typed:\")"),
        "status": p.status(5),
        "no_note_no_old_output": p.js("!document.querySelector('.cfs-cell-5 .cfs-note') && "
                                      "getComputedStyle(document.querySelector('.cfs-cell-5 > .cell_output')).display === 'none'"),
        "reset_button_shown": p.js("!document.querySelector('.cfs-cell-5 .cfs-reset').hidden"),
    }

    # 3. Restore the original code
    p.click(".cfs-cell-5 .cfs-reset")
    time.sleep(0.5)
    checks["reset"] = {
        "ok": p.js("cfsLive.cells.find((c) => c.i === 5).editor.getCode() === cfsLive.cells.find((c) => c.i === 5).code"),
        "note_removed": p.js("!document.querySelector('.cfs-cell-5 .cfs-note')"),
        "saved_cleared": p.js(f"localStorage.getItem('cfs-live:v1:' + location.pathname) === null"),
    }

    # 4. An error in the cell itself
    set_code(p, 8, "i_peak = y.argmax(axis=1)\nprint(i_peek)")
    p.click(".cfs-cell-8 .cfs-run")
    p.wait_status(8)
    checks["error_in_cell"] = {
        "status": p.status(8),
        "traceback": p.js("document.querySelector('.cfs-cell-8 .cfs-output').innerText"),
        "error_line_marked": p.js("!!document.querySelector('.cfs-cell-8 .cfs-error-line')"),
    }
    p.click(".cfs-cell-8 .cfs-reset")

    # 5. An error in an earlier cell stops a later one
    set_code(p, 5, "dt = t[1] - t[0]\nvy = np.diff(y, axis=1) / dt\nay = np.diff(vy, axis=1) / dt_typo")
    p.click(".cfs-cell-11 .cfs-run")
    p.wait_status(11)
    checks["error_in_earlier_cell"] = {
        "status": p.status(11),
        "note": p.js("document.querySelector('.cfs-cell-11 .cfs-output').innerText"),
        "earlier_cell_shows_error": p.js("document.querySelector('.cfs-cell-5 .cfs-output').innerText.includes('NameError')"),
    }
    p.click(".cfs-cell-5 .cfs-reset")

    # 6. Stop an endless loop, then run again
    set_code(p, 20, "n = 0\nwhile True:\n    n += 1")
    p.click(".cfs-cell-20 .cfs-run")
    p.wait_for("document.querySelector('.cfs-cell-20 .cfs-status').textContent.includes('רץ')", 120, 0.1)
    time.sleep(2)
    pill_text = p.js("document.querySelector('.cfs-pill').innerText")
    t0 = time.time()
    p.click(".cfs-pill-btn")
    p.wait_status(20, 30)
    stopped = {"pill_while_running": pill_text, "status": p.status(20),
               "note": p.js("document.querySelector('.cfs-cell-20 .cfs-output').innerText")}
    p.wait_for("cfsLive.kernel.status === 'ready'", 120, 0.1)
    stopped["python_back_s"] = round(time.time() - t0, 1)
    p.click(".cfs-cell-20 .cfs-reset")
    p.click(".cfs-cell-11 .cfs-run")
    p.wait_status(11)
    stopped["after_restart_status"] = p.status(11)
    stopped["after_restart_output_ok"] = p.js("document.querySelector('.cfs-cell-11 .cfs-output').innerText.includes('1.257')")
    checks["stop_endless_loop"] = stopped

    # 7. A new figure from an exercise cell
    set_code(p, 20, "import matplotlib.pyplot as plt\n"
                    "dt_glider = t_glider[1] - t_glider[0]\n"
                    "v_glider = np.diff(x_glider) / dt_glider\n"
                    "print(round(abs(v_glider).max(), 3))\n"
                    "plt.plot(t_mid_glider, v_glider)\nplt.xlabel('t (s)')\nplt.ylabel('v (m/s)')\nplt.show()")
    p.click(".cfs-cell-20 .cfs-run")
    p.wait_status(20)
    checks["new_figure"] = {
        "status": p.status(20),
        "text": p.js("document.querySelector('.cfs-cell-20 .cfs-output').innerText"),
        "figures": p.js("document.querySelectorAll('.cfs-cell-20 .cfs-output img').length"),
    }
    return checks


def step_shots(p, base, shots):
    url = base + "course/weeks/week_10/10_1_measured_series.html"
    shots = Path(shots)
    p.goto(url)
    p.js("document.documentElement.dataset.theme = 'light'; document.documentElement.dataset.mode = 'light'; true")
    p.shot(".cfs-cell-5", shots / "light_before_run.png")
    p.click(".cfs-cell-20 .cfs-run")
    time.sleep(0.4)
    p.shot(".cfs-pill", shots / "pill_loading.png", pad=6, fixed=True)
    p.wait_status(20)
    p.shot(".cfs-cell-20", shots / "light_exercise_cell.png")
    p.shot(".cfs-cell-11", shots / "light_cell_11.png")
    p.js("document.documentElement.dataset.theme = 'dark'; document.documentElement.dataset.mode = 'dark'; true")
    time.sleep(0.5)
    p.shot(".cfs-cell-11", shots / "dark_cell_11.png")
    p.shot(".cfs-cell-20", shots / "dark_exercise_cell.png")
    p.js("document.documentElement.dataset.theme = 'light'; document.documentElement.dataset.mode = 'light'; true")
    p.call("Emulation.setDeviceMetricsOverride", width=390, height=844, deviceScaleFactor=2, mobile=True)
    p.goto(url)
    p.shot(".cfs-cell-5", shots / "phone_cell.png")
    p.call("Emulation.clearDeviceMetricsOverride")


def main():
    if len(sys.argv) < 5:
        sys.exit(__doc__)
    site, base, profile, shots = sys.argv[1:5]
    steps = sys.argv[5].split(",") if len(sys.argv) > 5 else ["compare", "timing", "interact", "shots"]
    pattern = sys.argv[6] if len(sys.argv) > 6 else "*"
    Path(shots).mkdir(parents=True, exist_ok=True)
    chrome = subprocess.Popen([CHROME, "--headless=new", f"--remote-debugging-port={PORT}",
                               f"--user-data-dir={profile}", "--window-size=1300,1000",
                               "--no-first-run", "--disable-gpu", "about:blank"])
    try:
        for _ in range(60):
            try:
                targets = json.load(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json"))
                target = next(t for t in targets if t["type"] == "page")
                break
            except Exception:
                time.sleep(0.5)
        p = Page(target["webSocketDebuggerUrl"])
        p.call("Page.enable")
        p.call("Runtime.enable")
        if "timing" in steps:
            print(json.dumps({"timing": step_timing(p, base, shots)}, ensure_ascii=False), flush=True)
        if "compare" in steps:
            problems, report = step_compare(p, base, site, pattern)
            Path(shots, "compare.json").write_text(json.dumps(report, ensure_ascii=False, indent=1),
                                                   encoding="utf-8")
            print(json.dumps({"compare_problems": problems,
                              "not_same": [r for r in report
                                           if r.get("verdict", "same") not in ("same", "no output either way")],
                              "pages": [r for r in report if "run_all_s" in r]}, ensure_ascii=False), flush=True)
        if "interact" in steps:
            print(json.dumps({"interact": step_interact(p, base)}, ensure_ascii=False), flush=True)
        if "shots" in steps:
            step_shots(p, base, shots)
            print(json.dumps({"shots": sorted(x.name for x in Path(shots).glob("*.png"))}), flush=True)
    finally:
        subprocess.run(["taskkill", "/PID", str(chrome.pid), "/T", "/F"], capture_output=True)


if __name__ == "__main__":
    main()
