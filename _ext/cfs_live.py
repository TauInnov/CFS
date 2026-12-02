"""Sphinx extension: live code cells inside the page (weeks 7-13).

Every visible code cell of a page becomes editable in place, with a Run button
under it. Python runs in the student's browser (Pyodide, in a Web Worker):
no server, no new tab. The browser side is cfs_live_static/cfs-live/, served
as _static/cfs-live/. It is kept out of the book's own _static/ on purpose:
Jupyter Book links every .js and .css file under _static/ from every page,
and these files belong on the covered pages only (the worker and the editor
are not page scripts at all). This file prepares the pages at build time.
For every notebook page that it covers it

- adds the class `cfs-cell-<index>` to each rendered code cell, so that the
  page script finds the cell that belongs to each notebook cell;
- embeds every code cell of the notebook, the hidden ones included, as JSON in
  <script type="application/json" id="cfs-live-data">. A cell whose input is
  removed from the page (`remove-input`) still has to run before the cells
  under it, so its code has to reach the browser too;
- copies the data files that the page's code opens by name (such as
  launch_log.csv next to the notebook) next to the page in the built site;
  the browser loads them into Python's working directory.

Pages are left as they are (static outputs, plus the Binder button) when they
are not listed in `cfs_live_include`, or when a cell runs a shell command or
an IPython magic (`!git ...`, `%%writefile ...`), which a browser cannot run.

Configuration (`sphinx: config:` in _config.yml):

    cfs_live_include       docnames (fnmatch patterns) that get live cells
    cfs_live_pyodide_url   where Pyodide is loaded from
"""

import fnmatch
import hashlib
import json
import re
import shutil
from pathlib import Path

from docutils import nodes

STATIC = Path(__file__).parent / "cfs_live_static"
# Changes whenever a file of the browser side changes, so that browsers do not
# keep an old copy (GitHub Pages lets them cache files for 10 minutes).
VERSION = hashlib.sha1(b"".join(
    f.read_bytes() for f in sorted(STATIC.rglob("*")) if f.is_file())).hexdigest()[:10]
PYODIDE_URL = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/"
# Packages that Pyodide ships and that the course imports. Loaded as soon as
# Python starts, so a cell's first run does not wait for them.
PRELOAD = {"numpy", "scipy", "matplotlib", "pandas"}
SHELL = re.compile(r"^\s*(!|%(?!%html))", re.M)
IMPORT = re.compile(r"^\s*(?:import|from)\s+([A-Za-z_]\w*)", re.M)
# Modules the cells import, imported in the browser while the student reads:
# `import matplotlib.pyplot as plt` -> matplotlib.pyplot,
# `from scipy import integrate` -> scipy.integrate (tried; not every name is a module).
IMPORT_MODULE = re.compile(r"^\s*import\s+([\w.]+)", re.M)
FROM_IMPORT = re.compile(r"^\s*from\s+([\w.]+)\s+import\s+\(?\s*([\w ,]+)", re.M)
# A data file named in the code: "launch_log.csv", 'lab_measurements.csv', ...
DATA_FILE = re.compile(r"""["']([\w\-. ]+\.(?:csv|tsv|txt|dat|json|npy|npz))["']""")


def source_of(cell):
    return "".join(cell["source"]) if isinstance(cell["source"], list) else cell["source"]


def cell_role(cell):
    """visible, hidden or skip."""
    tags = cell.get("metadata", {}).get("tags", [])
    source = source_of(cell)
    if "remove-cell" in tags:
        return "skip"
    if "jupyterquiz" in source or "display_quiz" in source or source.lstrip().startswith("%%html"):
        return "skip"     # quizzes and HTML snippets: their output stays on the page
    if "remove-input" in tags or "remove_input" in tags:
        return "hidden"
    return "visible"


def imported_modules(source):
    modules = IMPORT_MODULE.findall(source)
    for package, names in FROM_IMPORT.findall(source):
        modules.append(package)
        modules += [f"{package}.{n.strip()}" for n in names.split(",") if n.strip()]
    return modules


def page_data(notebook, notebook_dir, pyodide_url):
    """The page's cells for the browser, or None if the page stays static."""
    cells, imports, modules, files = [], set(), [], set()
    for index, cell in enumerate(notebook["cells"]):
        if cell["cell_type"] != "code":
            continue
        source = source_of(cell)
        role = cell_role(cell)
        if role != "skip" and SHELL.search(source):
            return None
        cells.append({"i": index, "code": source, "role": role,
                      "tags": cell.get("metadata", {}).get("tags", [])})
        if role == "skip":
            continue
        imports.update(IMPORT.findall(source))
        modules += [m for m in imported_modules(source)
                    if m.split(".")[0] in PRELOAD and m not in modules]
        files.update(name for name in DATA_FILE.findall(source)
                     if (notebook_dir / name).is_file())
    if not any(c["role"] == "visible" for c in cells):
        return None
    return {"pyodide": pyodide_url, "packages": sorted(imports & PRELOAD),
            "modules": modules, "files": sorted(files), "cells": cells}


def covered(app, docname):
    return any(fnmatch.fnmatch(docname, p) for p in app.config.cfs_live_include)


def label_cells(app, doctree, docname):
    if not covered(app, docname):
        return
    for node in doctree.findall(nodes.container):
        if node.get("nb_element") == "cell_code" and node.get("cell_index") is not None:
            node["classes"].append(f"cfs-cell-{node['cell_index']}")


def embed_cells(app, pagename, templatename, context, doctree):
    if doctree is None or "body" not in context or not covered(app, pagename):
        return
    source = Path(app.env.doc2path(pagename))
    if source.suffix != ".ipynb":
        return
    notebook = json.loads(source.read_text(encoding="utf-8"))
    data = page_data(notebook, source.parent, app.config.cfs_live_pyodide_url)
    if data is None:
        return
    target = Path(app.outdir) / Path(pagename).parent
    for name in data["files"]:
        target.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source.parent / name, target / name)
    payload = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    # The data, then the stylesheet and the script, at the end of this page
    # only (app.add_js_file from this event would add them to every later page).
    css = context["pathto"]("_static/cfs-live/cfs-live.css", 1)
    js = context["pathto"]("_static/cfs-live/cfs-live.js", 1)
    context["body"] += (
        f'\n<script type="application/json" id="cfs-live-data">{payload}</script>'
        f'\n<link rel="stylesheet" href="{css}?v={VERSION}">'
        f'\n<script src="{js}?v={VERSION}"></script>\n'
    )


def add_static_path(app):
    # Added here, after Jupyter Book has listed the files of html_static_path
    # to link from every page, so these are copied but not linked.
    app.config.html_static_path.append(str(STATIC))


def setup(app):
    app.add_config_value("cfs_live_include", [], "html")
    app.add_config_value("cfs_live_pyodide_url", PYODIDE_URL, "html")
    app.connect("builder-inited", add_static_path)
    app.connect("doctree-resolved", label_cells)
    app.connect("html-page-context", embed_cells)
    return {"version": "1.0", "parallel_read_safe": True, "parallel_write_safe": True}
