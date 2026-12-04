// Web Worker (a module worker) that runs Python (Pyodide) for the live cells.
// The page never blocks: a long loop runs here, and "stop" terminates the
// worker. Messages from the page:
//   {type: "init", pyodideUrl, packages: [...], modules: [...], files: [{name, url}]}
//   {type: "run", run, code, filename, silent}
// Messages to the page:
//   {type: "progress", text}            while loading
//   {type: "ready", versions, timings}  Python, the page's packages and data files are ready
//   {type: "failed", error}             loading failed
//   {type: "stream" | "display", run, ...}   output of a running cell
//   {type: "done", run, ok, ...}         a cell finished

let pyodide = null;
let runCell = null;
let queue = Promise.resolve();

self.cfs_emit = (message) => self.postMessage(message);

async function init({ pyodideUrl, packages, modules, files }) {
  const t0 = performance.now();
  const timings = {};
  const mark = (label) => { timings[label] = +((performance.now() - t0) / 1000).toFixed(2); };
  try {
    self.postMessage({ type: "progress", text: "python" });
    // A module worker: Pyodide 314's classic pyodide.js does not load through
    // importScripts (Chrome reports a network error), its pyodide.mjs does.
    const [{ loadPyodide }, source, data] = await Promise.all([
      import(pyodideUrl + "pyodide.mjs"),
      fetch(new URL("cfs_live_runtime.py" + self.location.search, self.location)).then((r) => r.text()),
      Promise.all((files || []).map(({ name, url }) =>
        fetch(url).then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => [name, b], () => [name, null]))),
    ]);
    pyodide = await loadPyodide({ indexURL: pyodideUrl, packages });
    mark("python_and_packages");
    // The page's data files, in Python's working directory (/home/pyodide),
    // so that pd.read_csv("launch_log.csv") works as in the notebook.
    for (const [name, buffer] of data) {
      if (buffer) pyodide.FS.writeFile(name, new Uint8Array(buffer));
    }
    pyodide.FS.mkdirTree("/cfs");
    pyodide.FS.writeFile("/cfs/cfs_live_runtime.py", source);
    await pyodide.runPythonAsync("import sys; sys.path.insert(0, '/cfs'); import cfs_live_runtime");
    const runtime = pyodide.pyimport("cfs_live_runtime");
    runCell = runtime.run_cell;
    mark("runtime");
    // Import what the page's cells import (numpy, matplotlib.pyplot, ...)
    // now, while the student is still reading, not on the first Run.
    self.postMessage({ type: "progress", text: "imports" });
    Object.assign(timings, runtime.warm_up(modules || []));
    mark("imports");
    const versions = runtime.versions(packages);   // already a JS object (to_js in Python)
    self.postMessage({ type: "ready", versions, timings });
  } catch (err) {
    self.postMessage({ type: "failed", error: String(err && err.message || err) });
  }
}

async function run({ run, code, filename, silent }) {
  try {
    await pyodide.loadPackagesFromImports(code, { messageCallback: () => {}, errorCallback: () => {} });
  } catch (err) {
    // A package that Pyodide does not have: the import itself will raise
    // ModuleNotFoundError, which the cell shows like any other error.
  }
  try {
    const result = await runCell(run, code, filename, silent);
    self.postMessage({ type: "done", run, ...result });
  } catch (err) {
    self.postMessage({ type: "done", run, ok: false, seconds: 0, ename: "Error",
                       evalue: String(err), traceback: String(err), line: null });
  }
}

self.onmessage = (event) => {
  const message = event.data;
  if (message.type === "init") queue = queue.then(() => init(message));
  else if (message.type === "run") queue = queue.then(() => run(message));
};
