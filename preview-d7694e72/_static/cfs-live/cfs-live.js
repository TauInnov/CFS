/* Live code cells inside the page (weeks 1-13 of the CFS site).
 *
 * Every visible code cell becomes editable in place, with a Run button under
 * it. Python (Pyodide) runs in a Web Worker in the student's browser: no
 * server, no new tab, nothing to launch. Nothing runs by itself, and a cell's
 * output appears only when the student runs that cell: the output from the
 * build stays hidden on screen until then (it still prints, and it comes back
 * if Python cannot load). Outputs of cells whose code is hidden stay as they are.
 *
 * Running a cell first runs every cell above it that has not run yet, or that
 * changed (or follows a cell that changed) since it last ran. That includes
 * the hidden cells that prepare the page's data, so a cell never fails because
 * an earlier cell was skipped. Those catch-up runs are silent, unless the
 * student edited the cell.
 *
 * The cells come from <script id="cfs-live-data">, written by cfs_live.py at
 * build time: every code cell of the notebook, the hidden ones included, with
 * its tags. Edits are kept in localStorage per page. The Python side is
 * cfs-live-worker.js and cfs_live_runtime.py; the editor is editor.js
 * (CodeMirror 6, built from tools/cfs-live-editor/).
 */
(function () {
  "use strict";

  const SCRIPT_URL = document.currentScript ? document.currentScript.src : location.href;
  const BASE = new URL(".", SCRIPT_URL);
  // "?v=<version>" from the build: the worker and the editor get it too, so a
  // new version of the site never runs with a cached old part.
  const VERSION = new URL(SCRIPT_URL).search;

  const T = {
    run: "הרצה",
    runLabel: "הרצת התא",
    hint: "Shift+Enter להרצה",
    loading: "טוען את Python…",
    firstLoad: "בפעם הראשונה Python יורד לדפדפן, ולכן זה לוקח כמה שניות. בפעמים הבאות הוא נטען מהר יותר.",
    queued: "ממתין לתור…",
    prep: (n) => (n === 1 ? "מריץ קודם תא אחד שמעליו…" : `מריץ קודם ${n} תאים שמעליו…`),
    running: "רץ…",
    done: (s) => `הסתיים · ${s < 0.1 ? "פחות מ-0.1" : s.toFixed(1)} שנ׳`,
    error: "שגיאה",
    stopped: "נעצר",
    edited: "נערך",
    ready: "Python פעיל בדף",
    busy: "מריץ קוד…",
    failed: "לא ניתן היה לטעון את Python בדפדפן הזה.",
    retry: "ניסיון נוסף",
    stop: "עצירה",
    restart: "הפעלה מחדש",
    restartTitle: "הפעלה מחדש של Python. העריכות שלכם נשמרות.",
    reset: "שחזור",
    resetTitle: "שחזור הקוד המקורי של התא",
    copy: "העתקה",
    copied: "הועתק",
    copyTitle: "העתקת הקוד",
    stoppedNote: "ההרצה נעצרה, ו-Python הופעל מחדש. ההרצה הבאה תריץ שוב את התאים שמעל.",
    prereqError: "התא לא הורץ, כי תא קודם בדף נכשל.",
    hiddenError: "התא לא הורץ, כי קוד ההכנה המוסתר של הדף נכשל:",
    goTo: "מעבר לתא",
    staticNote: "הפלט שמתחת שייך לקוד המקורי. הריצו את התא כדי לראות את הפלט של הקוד שערכתם.",
    unsupported: "תא זה משתמש בפקודות מערכת, ולכן אינו רץ בדף.",
    loadFailed: "לא ניתן היה לטעון את Python. בדקו את החיבור לאינטרנט ונסו שוב.",
  };

  function main() {
    const dataEl = document.getElementById("cfs-live-data");
    if (!dataEl || typeof Worker === "undefined") return;
    const DATA = JSON.parse(dataEl.textContent);

    /* ---------- cells ---------- */

    const cells = [];            // every cell that runs, in page order
    let visibleCount = 0;
    for (const c of DATA.cells) {
      if (c.role === "skip") continue;
      const cell = {
        i: c.i, code: c.code, current: c.code, role: c.role, tags: c.tags || [],
        runnable: c.runnable !== false, fresh: false, edited: false, queued: false,
        el: null, inputEl: null, outEl: null, staticOut: null, editor: null,
        bar: null, statusEl: null, resetBtn: null, note: null,
      };
      if (c.role === "visible") {
        visibleCount += 1;
        cell.n = visibleCount;
        cell.filename = `<cell ${visibleCount}>`;
      } else {
        cell.filename = "<page setup>";
      }
      cells.push(cell);
    }
    const visible = () => cells.filter((c) => c.role === "visible" && c.el);

    /* ---------- storage (per page, best effort) ---------- */

    const KEY = "cfs-live:v1:" + location.pathname;
    function hash(s) {
      let h = 5381;
      for (let k = 0; k < s.length; k++) h = ((h << 5) + h + s.charCodeAt(k)) | 0;
      return (h >>> 0).toString(36);
    }
    function loadSaved() {
      try { return JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) { return {}; }
    }
    let saveTimer = null;
    function save() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        const out = {};
        for (const c of cells) if (c.edited) out[c.i] = { h: hash(c.code), code: c.current };
        try {
          if (Object.keys(out).length) localStorage.setItem(KEY, JSON.stringify(out));
          else localStorage.removeItem(KEY);
        } catch (e) { /* private mode or storage full: edits live until reload */ }
      }, 300);
    }

    /* ---------- Python in a worker ---------- */

    const kernel = {
      worker: null, ready: null, status: "off", runs: new Map(), nextId: 1, versions: null,
      everStarted: false,

      start() {
        if (this.ready) return this.ready;
        this.everStarted = true;
        this.setStatus("loading");
        const worker = new Worker(new URL("cfs-live-worker.js" + VERSION, BASE), { type: "module" });
        this.worker = worker;
        this.ready = new Promise((resolve, reject) => {
          worker.onmessage = (e) => this.onMessage(e.data, resolve, reject);
          worker.onerror = (e) => reject(new Error(e.message || "worker error"));
        });
        worker.postMessage({
        type: "init", pyodideUrl: DATA.pyodide, packages: DATA.packages,
        modules: DATA.modules || [],
        // data files the cells open by name, copied next to the page at build time
        files: (DATA.files || []).map((name) => ({ name, url: new URL(name, location.href).href })),
      });
        const ready = this.ready;
        ready.then(
          () => { if (this.ready === ready) this.setStatus(busyCount ? "busy" : "ready"); },
          () => {
            if (this.ready !== ready) return;
            worker.terminate();
            this.worker = null;
            this.ready = null;
            this.setStatus("failed");
            showBookOutputs();
          });
        return ready;
      },

      onMessage(m, resolve, reject) {
        if (m.type === "progress") pill.progress(m.text);
        else if (m.type === "ready") { this.versions = m.versions; this.timings = m.timings; resolve(); }
        else if (m.type === "failed") reject(new Error(m.error));
        else {
          const r = this.runs.get(m.run);
          if (!r) return;
          if (m.type === "done") { this.runs.delete(m.run); r.resolve(m); }
          else r.onOutput(m);
        }
      },

      async run(code, filename, silent, onOutput) {
        await this.start();
        const id = this.nextId++;
        return new Promise((resolve) => {
          this.runs.set(id, { resolve, onOutput });
          this.worker.postMessage({ type: "run", run: id, code, filename, silent });
        });
      },

      /** Terminate Python (the only way to stop a running loop) and start a fresh one. */
      restart() {
        if (this.worker) this.worker.terminate();
        this.worker = null;
        this.ready = null;
        for (const r of this.runs.values()) r.resolve({ ok: false, stopped: true });
        this.runs.clear();
        for (const c of cells) c.fresh = false;
        this.start().catch(() => {});
      },

      setStatus(s) { this.status = s; pill.render(); },
    };

    /* ---------- running cells ---------- */

    let generation = 0;          // bumped by stop/restart: queued runs are dropped
    let busyCount = 0;
    let chain = Promise.resolve();

    function request(cell) {
      if (cell.queued || !cell.runnable) return;
      cell.queued = true;
      const gen = generation;
      setStatus(cell, busyCount ? "queued" : (kernel.status === "ready" ? "running" : "loading"));
      busyCount += 1;
      pill.render();
      chain = chain
        .then(() => execute(cell, gen))
        .catch((err) => { console.error("cfs-live", err); setStatus(cell, "error"); })
        .finally(() => {
          cell.queued = false;
          busyCount -= 1;
          if (kernel.ready && kernel.status !== "loading") kernel.setStatus(busyCount ? "busy" : "ready");
          pill.render();
        });
    }

    async function execute(target, gen) {
      if (gen !== generation) { setStatus(target, target.edited ? "edited" : ""); return; }
      if (kernel.status !== "ready" && kernel.status !== "busy") setStatus(target, "loading");
      try {
        await kernel.start();
      } catch (err) {
        setStatus(target, "error");
        showNote(target, T.loadFailed);
        return;
      }
      if (gen !== generation) return;
      kernel.setStatus("busy");

      const before = cells.slice(0, cells.indexOf(target)).filter((c) => !c.fresh && c.runnable);
      if (before.length) setStatus(target, "prep", before.length);
      for (const c of before) {
        const show = c.role === "visible" && c.edited;
        const expected = c.tags.includes("raises-exception") && !c.edited;
        const res = await runOne(c, !show, expected);
        if (gen !== generation || res.stopped) { setStatus(target, "stopped"); return; }
        if (!res.ok && !expected) {
          if (c.role === "visible" && c.el && !show) {
            // Show the failing cell's error where it belongs.
            const out = beginOutput(c);
            out.end(res);
          }
          setStatus(target, "error");
          showPrereqError(target, c, res);
          return;
        }
      }

      setStatus(target, "running");
      const res = await runOne(target, false, true);
      if (res.stopped) { setStatus(target, "stopped"); return; }
      setStatus(target, res.ok ? "done" : "error", res.seconds);
    }

    /** Run one cell. `explicit`: an error still counts as having run (as in Jupyter). */
    async function runOne(c, silent, explicit) {
      const out = silent ? null : beginOutput(c);
      const res = await kernel.run(c.current, c.filename, silent, (m) => out && out.add(m));
      if (out) out.end(res);
      if (!res.stopped) c.fresh = res.ok || explicit;
      return res;
    }

    /** Mark this cell and every later one as needing to run again. */
    function invalidateFrom(cell) {
      let on = false;
      for (const c of cells) {
        if (c === cell) on = true;
        if (on) c.fresh = false;
      }
    }

    function stopAll() {
      generation += 1;
      kernel.restart();
    }

    /* ---------- output ---------- */

    function el(tag, cls, text) {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text != null) e.textContent = text;
      return e;
    }

    /** The same markup myst-nb writes for outputs, so the site's styles apply. */
    function block(kind, text) {
      const outer = el("div", `output ${kind} notranslate`);
      const hl = el("div", "highlight");
      const pre = el("pre", null, text);
      hl.append(pre);
      outer.append(hl);
      return { outer, pre };
    }

    function hideStatic(c) {
      if (c.staticOut) {
        c.staticOut.classList.add("cfs-hidden");
        c.staticOut.classList.remove("cfs-static-stale");
      }
      if (c.note) { c.note.remove(); c.note = null; }
    }

    // The build's output of a visible cell waits for its Run button (class
    // cfs-await, hidden on screen, still printed). If Python cannot load, the
    // book's outputs come back, so the page is still complete.
    function staticShown(c) {
      return !!c.staticOut && !c.staticOut.classList.contains("cfs-hidden") &&
        !c.staticOut.classList.contains("cfs-await");
    }

    function showBookOutputs() {
      for (const c of cells) if (c.staticOut) c.staticOut.classList.remove("cfs-await");
    }

    function beginOutput(c) {
      if (!c.outEl) {
        c.outEl = el("div", "cell_output docutils container cfs-output");
        c.outEl.setAttribute("dir", "ltr");
        (c.bar || c.inputEl).after(c.outEl);
      }
      const area = c.outEl;
      area.hidden = false;
      area.classList.add("cfs-pending");
      if (c.editor) c.editor.markErrorLine(null);
      let cleared = false;
      let last = null;
      const clearOnce = () => {
        if (cleared) return;
        cleared = true;
        area.replaceChildren();
        area.classList.remove("cfs-pending");
        hideStatic(c);
      };
      return {
        add(m) {
          clearOnce();
          if (m.type === "stream") {
            if (last && last.name === m.name) { last.pre.append(m.text); return; }
            const b = block(m.name === "stderr" ? "stderr highlight-myst-ansi" : "stream highlight-myst-ansi", m.text);
            area.append(b.outer);
            last = { name: m.name, pre: b.pre };
            return;
          }
          last = null;
          if (m.mime === "image/png") {
            const img = el("img");
            img.src = "data:image/png;base64," + m.data;
            img.alt = "Figure";
            area.append(img);
          } else if (m.mime === "text/html") {
            const d = el("div", "output text_html");
            d.innerHTML = m.data;
            area.append(d);
          } else {
            area.append(block("text_plain highlight-myst-ansi", m.data).outer);
          }
        },
        end(res) {
          if (res.stopped) {
            clearOnce();
            area.append(el("p", "cfs-note", T.stoppedNote));
          } else if (!res.ok) {
            clearOnce();
            const b = block("traceback highlight-ipythontb", "");
            const lines = res.traceback.replace(/\n$/, "").split("\n");
            const lastLine = lines.pop();
            b.pre.append(lines.join("\n") + (lines.length ? "\n" : ""));
            b.pre.append(el("span", "cfs-ename", lastLine));
            area.append(b.outer);
            if (res.line && c.editor) c.editor.markErrorLine(res.line);
          }
          clearOnce();
          area.hidden = area.childElementCount === 0;
        },
      };
    }

    function showNote(c, text, extra) {
      if (!c.outEl) {
        c.outEl = el("div", "cell_output docutils container cfs-output");
        (c.bar || c.inputEl).after(c.outEl);
      }
      c.outEl.hidden = false;
      c.outEl.classList.remove("cfs-pending");
      c.outEl.replaceChildren(el("p", "cfs-note cfs-note-error", text));
      if (extra) c.outEl.append(extra);
    }

    function showPrereqError(target, culprit, res) {
      if (culprit.role === "visible" && culprit.el) {
        const go = el("button", "cfs-tool cfs-goto", T.goTo + " " + culprit.n);
        go.type = "button";
        go.addEventListener("click", () => {
          culprit.el.scrollIntoView({ behavior: "smooth", block: "center" });
          if (culprit.editor) culprit.editor.focus();
        });
        showNote(target, T.prereqError, go);
      } else {
        showNote(target, T.hiddenError, block("traceback highlight-ipythontb", res.traceback).outer);
      }
    }

    /* ---------- per-cell bar and status ---------- */

    const ICON_PLAY = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4 2.5v11l9-5.5z" fill="currentColor"/></svg>';
    const ICON_COPY = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="5" y="5" width="8.5" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.5 10.5h-.5A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h5A1.5 1.5 0 0 1 9.5 3v.5" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
    const ICON_RESET = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M2.5 8a5.5 5.5 0 1 0 1.7-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M2 1.8v3.4h3.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    function setStatus(c, kind, extra) {
      if (!c.statusEl) return;
      const s = c.statusEl;
      s.className = "cfs-status" + (kind ? " cfs-" + kind : "");
      s.replaceChildren();
      const spin = () => s.append(el("span", "cfs-spinner"));
      switch (kind) {
        case "loading": spin(); s.append(T.loading); break;
        case "queued": s.append(T.queued); break;
        case "prep": spin(); s.append(T.prep(extra)); break;
        case "running": spin(); s.append(T.running); break;
        case "done": s.append(T.done(extra || 0)); break;
        case "error": s.append(T.error); break;
        case "stopped": s.append(T.stopped); break;
        case "edited": s.append(T.edited); break;
        default: break;
      }
      c.bar.classList.toggle("cfs-busy", ["loading", "queued", "prep", "running"].includes(kind));
    }

    function buildBar(c) {
      const bar = el("div", "cfs-bar");
      bar.setAttribute("dir", "ltr");
      const run = el("button", "cfs-run");
      run.type = "button";
      run.innerHTML = ICON_PLAY;
      run.append(el("span", null, T.run));
      run.setAttribute("aria-label", T.runLabel);
      run.title = T.hint;
      const status = el("span", "cfs-status");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      const spacer = el("span", "cfs-spacer");
      const reset = el("button", "cfs-tool cfs-reset");
      reset.type = "button";
      reset.innerHTML = ICON_RESET;
      reset.append(el("span", null, T.reset));
      reset.title = T.resetTitle;
      reset.hidden = true;
      const copy = el("button", "cfs-tool cfs-copy");
      copy.type = "button";
      copy.innerHTML = ICON_COPY;
      const copyText = el("span", null, T.copy);
      copy.append(copyText);
      copy.title = T.copyTitle;

      if (!c.runnable) {
        run.disabled = true;
        status.textContent = T.unsupported;
      }
      run.addEventListener("click", () => request(c));
      reset.addEventListener("click", () => resetCell(c));
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(c.current);
          copyText.textContent = T.copied;
          setTimeout(() => { copyText.textContent = T.copy; }, 1500);
        } catch (e) { /* clipboard blocked: nothing to do */ }
      });
      bar.append(run, status, spacer, reset, copy);
      c.bar = bar;
      c.statusEl = status;
      c.resetBtn = reset;
      return bar;
    }

    function warmUp() {
      if (!kernel.everStarted) kernel.start().catch(() => {});
    }

    function markEdited(c, code) {
      c.current = code;
      const was = c.edited;
      c.edited = code !== c.code;
      c.resetBtn.hidden = !c.edited;
      invalidateFrom(c);
      if (c.edited && !c.queued) setStatus(c, "edited");
      if (!c.edited && was && !c.queued) setStatus(c, "");
      if (c.edited && staticShown(c) && !c.note) {
        c.staticOut.classList.add("cfs-static-stale");
        c.note = el("p", "cfs-note", T.staticNote);
        c.staticOut.before(c.note);
      }
      if (!c.edited && c.note) {
        c.note.remove();
        c.note = null;
        if (c.staticOut) c.staticOut.classList.remove("cfs-static-stale");
      }
      save();
    }

    function resetCell(c) {
      if (c.editor) c.editor.setCode(c.code);   // calls markEdited through onChange
      else markEdited(c, c.code);
      if (c.outEl) { c.outEl.replaceChildren(); c.outEl.hidden = true; }
      if (c.staticOut) c.staticOut.classList.remove("cfs-hidden", "cfs-static-stale");
      setStatus(c, "");
    }

    /* ---------- editor ---------- */

    function mountEditor(c) {
      const original = c.inputEl.querySelector("div[class*='highlight-']");
      const pre = original && original.querySelector("pre");
      if (!pre || !window.CFSLiveEditor) return;
      // Sizes only. Colours come from cfs-live.css (theme variables), so that they
      // follow the reader when they switch between light and dark mode.
      const cs = getComputedStyle(pre);
      const wrap = el("div", "cfs-editor highlight notranslate");
      wrap.setAttribute("dir", "ltr");
      for (const p of ["fontFamily", "fontSize", "lineHeight", "paddingTop", "paddingRight",
                       "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth",
                       "borderBottomWidth", "borderLeftWidth", "borderStyle",
                       "borderRadius", "marginBottom", "tabSize"]) {
        wrap.style[p] = cs[p];
      }
      original.after(wrap);
      c.editor = window.CFSLiveEditor.create(wrap, {
        doc: c.current,
        label: `Python, cell ${c.n}`,
        onChange: (code) => markEdited(c, code),
        onRun: () => request(c),
      });
      original.classList.add("cfs-replaced");
      wrap.addEventListener("focusin", warmUp, { once: true });
    }

    function loadEditor() {
      return new Promise((resolve) => {
        if (window.CFSLiveEditor) return resolve();
        const s = document.createElement("script");
        s.src = new URL("editor.js" + VERSION, BASE).href;
        s.onload = () => resolve();
        s.onerror = () => resolve();      // cells still run; the code is just not editable
        document.head.append(s);
      });
    }

    /* ---------- the floating status pill ---------- */

    const pill = {
      el: null, text: null, detail: null, btn: null, progressText: "",
      build() {
        const p = el("div", "cfs-pill");
        p.hidden = true;
        p.setAttribute("role", "status");
        p.setAttribute("aria-live", "polite");
        const dot = el("span", "cfs-dot");
        const box = el("span", "cfs-pill-text");
        this.text = el("span", "cfs-pill-main");
        this.detail = el("span", "cfs-pill-detail");
        box.append(this.text, this.detail);
        this.btn = el("button", "cfs-pill-btn");
        this.btn.type = "button";
        this.btn.addEventListener("click", () => {
          if (kernel.status === "failed") kernel.start().catch(() => {});
          else stopAll();
        });
        p.append(dot, box, this.btn);
        document.body.append(p);
        this.el = p;
      },
      progress(text) { this.progressText = text; this.render(); },
      render() {
        if (!this.el) return;
        const s = kernel.status === "ready" && busyCount ? "busy" : kernel.status;
        this.el.hidden = s === "off" && !kernel.everStarted;
        this.el.dataset.state = s;
        this.btn.hidden = false;
        this.detail.textContent = "";
        if (s === "loading" || s === "off") {
          this.text.textContent = T.loading;
          // the note about the first download, not after a restart
          this.detail.textContent = kernel.versions ? "" : T.firstLoad;
          this.btn.hidden = true;
        } else if (s === "busy") {
          this.text.textContent = T.busy;
          this.btn.textContent = T.stop;
          this.btn.title = "";
        } else if (s === "ready") {
          this.text.textContent = T.ready;
          this.btn.textContent = T.restart;
          this.btn.title = T.restartTitle;
          if (kernel.versions) {
            this.el.title = Object.entries(kernel.versions).map(([k, v]) => `${k} ${v}`).join(" · ");
          }
        } else if (s === "failed") {
          this.text.textContent = T.failed;
          this.btn.textContent = T.retry;
        }
      },
    };

    /* ---------- start ---------- */

    function setup() {
      // This page runs its cells itself: drop the header's "Live Code" (Thebe
      // on Binder) entry, which would replace the editors. Binder stays.
      document.querySelectorAll(".btn-launch-thebe").forEach((b) => (b.closest("li") || b).remove());
      const saved = loadSaved();
      for (const c of cells) {
        if (c.role !== "visible") continue;
        const node = document.querySelector(".cfs-cell-" + c.i);
        // The code is directly under the cell, or inside the toggle of a
        // hide-input cell (data that the page shows collapsed).
        const input = node && (node.querySelector(":scope > .cell_input") ||
          node.querySelector(":scope > details.above-input > .cell_input"));
        if (!input) continue;
        c.el = node;
        c.inputEl = input;
        // The build's output: directly under the cell, or inside the toggle of a
        // hide-output cell. It waits for this cell's Run button.
        c.staticOut = node.querySelector(":scope > .cell_output") ||
          node.querySelector(":scope > details.below-input");
        if (c.staticOut && c.runnable) c.staticOut.classList.add("cfs-await");
        node.classList.add("cfs-live-cell");
        input.after(buildBar(c));
        // Start Python as soon as the student shows interest in a code cell
        // (pointer over it, or keyboard focus), not on every page view.
        node.addEventListener("pointerenter", warmUp, { once: true });
        node.addEventListener("focusin", warmUp, { once: true });
        const s = saved[c.i];
        if (s && s.h === hash(c.code) && typeof s.code === "string" && s.code !== c.code) {
          markEdited(c, s.code);
        }
      }
      pill.build();
      const idle = window.requestIdleCallback || ((f) => setTimeout(f, 200));
      idle(() => loadEditor().then(() => visible().forEach(mountEditor)));
    }

    // For the automated check (tools/live-code-proto/check_inpage.py): run every
    // cell in order, show the visible outputs, and return all outputs as data.
    async function runAllForCheck() {
      await kernel.start();
      const results = [];
      for (const c of cells) {
        if (!c.runnable) continue;
        const outputs = [];
        const area = c.role === "visible" && c.el ? beginOutput(c) : null;
        const res = await kernel.run(c.current, c.filename, false, (m) => {
          outputs.push(m);
          if (area) area.add(m);
        });
        if (area) area.end(res);
        c.fresh = true;
        results.push({
          i: c.i, role: c.role, tags: c.tags, ok: res.ok, ename: res.ename || null,
          outputs: outputs.map((o) => (o.type === "stream" ? { stream: o.name, text: o.text } : { mime: o.mime, data: o.data })),
        });
      }
      return results;
    }

    window.cfsLive = { kernel, cells, request, stopAll, runAllForCheck };
    setup();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", main);
  else main();
})();
