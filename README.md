# CFS: Computers for Physics (self-study site)

Self-study site for the course *Computers for Physics* (Tel Aviv University, 03211121). Students read it on their own during the week. It is built with Jupyter Book 1 (Sphinx) and published to GitHub Pages from the `gh-pages` branch.

## Repository layout

| Path | What it is |
|---|---|
| `_toc.yml`, `_config.yml` | Table of contents (weeks and their pages) and build settings. Notebooks are executed again on every build. |
| `course/weeks/` | One page per week (objectives and the list of topics), plus the sub-pages of weeks 7 to 13. |
| `vendor/virtual-pyprog/` | The teaching notebooks (lists, loops, functions, ...), originally a git subtree from the CS department. They are edited in place here. |
| `exercises/` | Practice notebooks for download or Colab. They are not site pages. |
| `tools/scripts/` | Helper scripts: `build.sh`, `clean.sh`, `commit_push.sh`, `publish.sh`, `update_and_build.sh`. |
| `_ext/` | Live code inside the page (all weeks), see below. |
| `tools/cfs-live-editor/` | Source of `_ext/cfs_live_static/cfs-live/editor.js` (the code editor of the live cells). |
| `tools/check_live_cells.py`, `tools/serve_site.py` | Automated check of the live cells, and a local server for the built site. |
| `_static/question_bank/` | Questions of the random-question page (`course/random_questions.md`). Built by a separate tool; do not edit by hand. |
| `_build/` | Build output. It is tracked in git but out of date. Do not commit it (`commit_push.sh` skips it). |

## Build environment

Use a fresh virtual environment. `requirements.txt` pins the versions that were checked together on a full-site build:

```
python -m venv .venv
.venv\Scripts\activate        # Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
```

Why the pins matter:

- `jupyter-book<2`: Jupyter Book 2 is a different tool and cannot build this site.
- `sphinx-external-toc==1.0.1`: version 1.1.0 crashes on the numbered table of contents.
- `pandas<3`: pandas 3 changes the printed output that the pages show (for example dtype `object` becomes `str`).
- `scipy`: used by the week 7 and week 9 pages and by the git pages of week 13.
- `pydata-sphinx-theme`, `sphinx-book-theme`, `myst-nb`: the theme and notebook packages. Upgrade them together, on a separate branch, and compare every page with the live site before merging.

## Build

```
jupyter-book build .
```

The output is in `_build/html`. Open `_build/html/index.html` to look at it.

In the full build of 4 Dec 2026 (on Windows), one notebook stopped with an error: `13_3_github_remote` (week 13), at a `git clone` of a local folder. The notebooks of weeks 1 to 6 that this note used to list run without errors. The details are in `_build/html/reports`.

The live code cells (below) need a server, not `file://`: run `python tools/serve_site.py _build/html 8113` and open `http://localhost:8113/CFS/`.

## Live code in the page (weeks 1 to 13)

On the pages of weeks 1 to 13, every code cell can be edited in place and has a Run button under it. Python runs in the student's browser ([Pyodide](https://pyodide.org), in a Web Worker): no server, no new tab, nothing to launch.

- Nothing runs by itself. A cell's output appears only after the student presses its Run button (or Shift+Enter). The build's outputs stay in the page, hidden on screen: they are printed with the page, and they come back if Python cannot load (no internet, a blocked CDN). Outputs of cells whose code is hidden (`remove-input`, such as the figures of 10.1) are shown as before.
- Running a cell first runs every cell above it that has not run yet, or that changed since. That includes the hidden cells that prepare a page's data, so a cell never fails because an earlier cell was skipped. The catch-up runs are silent, unless the student edited that cell.
- Edits are kept in the browser per page (localStorage). The Restore button brings back the original code.
- A floating status shows when Python is loading or running. Its Stop button ends an endless loop (Python restarts; the next run catches up by itself).
- Python starts when the pointer first rests on a code cell, so it is usually ready by the time Run is pressed. The first time, it downloads from the CDN only what the page imports: about 6 MB for Python alone (the pages of weeks 1 to 6), 27 MB with NumPy and Matplotlib, 41 MB with SciPy. The browser then keeps them. On page 1.8 (`1_3_strings`) the first output appears about 4 seconds after Run with nothing cached; on 10.1, about 8 seconds.
- A data file that the code opens by name (`launch_log.csv`, `lab_measurements.csv`) is copied next to the page at build time and loaded into Python's working directory. Files that a cell writes (week 6, `13_1_files`) stay in the browser until the page is closed.
- Pages with shell commands or magics in their cells (the git pages of week 13) stay static. The Binder button stays in the header of every page as a backup; the header's Live Code (Thebe) entry is removed on pages with live cells, and stays on the pages without them.

How it is built:

| File | Role |
|---|---|
| `_ext/cfs_live.py` | Sphinx extension. Marks each code cell, embeds every code cell of the notebook as JSON (hidden ones too), copies data files, links the script on covered pages only. Which pages and which Pyodide: `cfs_live_include` and `cfs_live_pyodide_url` in `_config.yml`. |
| `_ext/cfs_live_static/cfs-live/` | The browser side, served as `_static/cfs-live/`. It is not in the book's `_static/` on purpose: Jupyter Book links every `.js` and `.css` file there from every page. |
| `cfs-live.js`, `cfs-live.css` | The page side: editors, Run buttons, outputs in the same markup as the build, the status, saving edits. |
| `cfs-live-worker.js`, `cfs_live_runtime.py` | The Python side: loads Pyodide, runs a cell, sends back text, tables and figures (matplotlib as in Jupyter's inline backend). |
| `editor.js` | CodeMirror 6, bundled from `tools/cfs-live-editor/` (`npm ci && npm run build` there: `npm ci` installs the exact versions of `package-lock.json`). Colours come from the site's own Pygments styles, in light and dark mode. |

Check after changing the notebooks, the live cells, or the Pyodide version:

```
python tools/serve_site.py _build/html 8113
python tools/check_live_cells.py _build/html http://localhost:8113/CFS/ <chrome-profile-dir> <output-dir>
```

To check only some pages, add the steps and a pattern, for example `compare 'vendor/*'` for weeks 1 to 6.

It opens every page with live cells in headless Chrome, runs all its cells in the browser and compares each output with the build's: text exactly, tables by their text, figures by their size. It also times the first run and checks editing, errors and the Stop button on page 10.1, and takes screenshots. It needs Chrome and `pip install websocket-client`.

Expected differences. With Pyodide 314.0.8, the checks of 3 and 4 Dec 2026 ran 520 cells on 84 pages (all weeks) with no errors. Fifteen outputs differ from the build, all for one of these reasons, so they are not regressions:

- pandas 3 in the browser, pandas 2 in the build (Pyodide ships only pandas 3). Type names are shorter (`pandas.Series` instead of `pandas.core.series.Series`, `pandas.api.typing.DataFrameGroupBy`), and a text column has dtype `str` instead of `object`. Pages 11.2, 11.3, 11.5 and 11.8. The text of 11.3 already says "`object` או `str`, תלוי בגרסת pandas".
- WebAssembly is 32-bit: NumPy's default integer is `int32`, not `int64` (page 7.3, `np.array([0, 1, 2, 3]).dtype`). pandas columns are still `int64`.
- Floating point: the last digit of a long float (pages 7.7 and 9.6), one `argmax` that falls on a tie between two equal heights (9.6), and figures up to 4 pixels wider or taller (10.1, 12.4).
- Outputs that change on every run: measured times (4.3, `6_1_ranges-and-for`, cell 31; the browser is about 2.5 times slower, 8 seconds instead of 3) and dice rolls that are not seeded (4.6, `7_0_while_loops`, cells 23 and 26).

## Publish

`tools/scripts/publish.sh` runs `ghp-import -n -p -f _build/html`, which replaces the content of the `gh-pages` branch and goes live after a minute or two.

- Publish only from a machine with a Hebrew font and a normal internet connection. Figures with Hebrew labels are drawn at build time, and a machine without a Hebrew font produces empty boxes in them.
- Look at the build before publishing, with the pages you changed and one figure page (for example week 8).
- Do not publish a build made on a branch that is not merged.

## Editing a week

1. Edit the notebooks under `vendor/virtual-pyprog/` (and the week page under `course/weeks/` if the objectives change).
2. Build, then check the pages in the browser: quizzes, the solution dropdowns, Hebrew text next to code.
3. Commit and push to `main`, then publish.

`tools/scripts/update_and_build.sh` pulls the upstream version of `vendor/virtual-pyprog` and regenerates the week notebooks from `course/map.yml`. This can overwrite local edits, so run it only on a clean branch and check `git diff` afterwards.
