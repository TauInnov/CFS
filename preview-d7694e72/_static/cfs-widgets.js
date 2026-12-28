/* cfs-widgets.js: interactive widgets for the CFS course site.
 *
 * A widget on a page is a raw-HTML block in a markdown cell (no blank lines
 * inside it, so MyST passes it through as one block):
 *
 *   <div class="cfs-widget" data-widget="slice1d" dir="ltr" data-cfs='{...}'>
 *   <p dir="rtl"><strong>Title.</strong> Hebrew text for Colab / no JavaScript.</p>
 *   </div>
 *
 * When the page loads, every .cfs-widget[data-widget] is replaced by the
 * widget of that name, built from the JSON in data-cfs. The values in the
 * JSON come from the page's own code (computed in Python when the cell was
 * written); the functions in part 1 follow Python / NumPy exactly.
 *
 * Add a widget type:
 *   CFSWidgets.register('name', function (root, data, api) { ... });
 *   api.frame(root, data)            -> body element under the title and hint
 *   api.stepper(root, data, render)  -> Back / Next / Reset / dots around
 *                                       render(stage, step, index, previous)
 *   api.h, api.rich, api.core         DOM helpers and the Python semantics
 *
 * No external libraries; the site works offline. Colours and layout are in
 * cfs-widgets.css (light and dark palettes of tools/figures/cfsfig.py).
 */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* 1. Python and NumPy semantics (pure functions; tested under Node)   */
  /* ------------------------------------------------------------------ */

  function pyError(type, message) {
    var e = new Error(message);
    e.pyType = type;            // 'ValueError', 'IndexError', ... or 'hint'
    return e;
  }

  /* list(range(*slice(start, stop, step).indices(n))), as CPython does it */
  function sliceIndices(n, start, stop, step) {
    if (step === null || step === undefined) { step = 1; }
    if (step === 0) { throw pyError('ValueError', 'slice step cannot be zero'); }
    var neg = step < 0;
    var lower = neg ? -1 : 0;
    var upper = neg ? n - 1 : n;
    function adjust(v, dflt) {
      if (v === null || v === undefined) { return dflt; }
      if (v < 0) {
        v += n;
        if (v < lower) { v = lower; }
      } else if (v > upper) {
        v = upper;
      }
      return v;
    }
    var s = adjust(start, neg ? upper : lower);
    var e = adjust(stop, neg ? lower : upper);
    var out = [];
    var i;
    if (neg) {
      for (i = s; i > e; i += step) { out.push(i); }
    } else {
      for (i = s; i < e; i += step) { out.push(i); }
    }
    return out;
  }

  var INT_RE = /^[+-]?(0|[1-9][0-9]*)$/;
  var FLOAT_RE = /^[+-]?([0-9]+\.[0-9]*|\.[0-9]+|[0-9]+(\.[0-9]*)?e[+-]?[0-9]+)$/i;

  /* One number typed by a student: an int, or the real Python error. */
  function parseNumber(text, inSlice) {
    var p = String(text).replace(/\s+/g, '');
    if (inSlice && (p === '' || p === 'None')) { return null; }
    if (inSlice && p === 'True') { return 1; }
    if (inSlice && p === 'False') { return 0; }
    if (INT_RE.test(p)) { return parseInt(p, 10); }
    if (FLOAT_RE.test(p)) {
      if (inSlice) {
        throw pyError('TypeError', 'slice indices must be integers or None ' +
                      'or have an __index__ method');
      }
      throw pyError('IndexError', 'only integers, slices (`:`), ellipsis ' +
                    '(`...`), numpy.newaxis (`None`) and integer or boolean ' +
                    'arrays are valid indices');
    }
    throw pyError('hint', 'כתבו מספר שלם, למשל `2` או `-3`.');
  }

  /* "2:8:2" -> slice, "-1" -> int, "" -> null (an axis left out) */
  function parseIndex(text) {
    var s = String(text).replace(/\s+/g, '');
    if (s === '') { return null; }
    var parts = s.split(':');
    if (parts.length > 3) { throw pyError('SyntaxError', 'invalid syntax'); }
    if (parts.length === 1) {
      return { kind: 'int', value: parseNumber(parts[0], false) };
    }
    var v = parts.map(function (p) { return parseNumber(p, true); });
    return { kind: 'slice', start: v[0], stop: v[1],
             step: parts.length === 3 ? v[2] : null };
  }

  function sliceText(sl) {
    function part(v) { return v === null || v === undefined ? '' : String(v); }
    var t = part(sl.start) + ':' + part(sl.stop);
    if (sl.step !== null && sl.step !== undefined) { t += ':' + sl.step; }
    return t;
  }

  function indexText(ix) {
    if (ix === null) { return ':'; }
    return ix.kind === 'int' ? String(ix.value) : sliceText(ix);
  }

  /* The positions one index selects on an axis of size n. */
  function indexAxis(ix, n, axis) {
    if (ix === null) { ix = { kind: 'slice', start: null, stop: null, step: null }; }
    if (ix.kind === 'int') {
      var v = ix.value;
      if (v < -n || v >= n) {
        throw pyError('IndexError', 'index ' + v + ' is out of bounds for axis ' +
                      axis + ' with size ' + n);
      }
      return { indices: [v < 0 ? v + n : v], keep: false };
    }
    return { indices: sliceIndices(n, ix.start, ix.stop, ix.step), keep: true };
  }

  function sumOf(a) {
    var s = 0;
    for (var i = 0; i < a.length; i++) { s += a[i]; }
    return s;
  }

  var OPS = {
    sum: sumOf,
    mean: function (a) { return sumOf(a) / a.length; },
    max: function (a) { return Math.max.apply(null, a); },
    min: function (a) { return Math.min.apply(null, a); },
    std: function (a) {     // ddof=0, as NumPy's default
      var m = sumOf(a) / a.length;
      return Math.sqrt(sumOf(a.map(function (x) { return (x - m) * (x - m); })) /
                       a.length);
    }
  };

  /* M.op(axis=axis) for a 2-D list of rows; axis 0, 1 or null (no axis). */
  function reduce(M, op, axis) {
    var f = OPS[op];
    var R = M.length;
    var C = M[0].length;
    var i, j, col;
    if (axis === 0) {
      var out0 = [];
      for (j = 0; j < C; j++) {
        col = [];
        for (i = 0; i < R; i++) { col.push(M[i][j]); }
        out0.push(f(col));
      }
      return { shape: [C], values: out0 };
    }
    if (axis === 1) {
      return { shape: [R], values: M.map(function (row) { return f(row); }) };
    }
    var all = [];
    M.forEach(function (row) { all = all.concat(row); });
    return { shape: [], values: [f(all)] };
  }

  function pyShape(shape) {        // (5, 60)  (60,)  ()
    return '(' + shape.join(', ') + (shape.length === 1 ? ',' : '') + ')';
  }

  function npShape(shape) {        // NumPy's error text: (5,60)  (60,)
    return '(' + shape.join(',') + (shape.length === 1 ? ',' : '') + ')';
  }

  /* NumPy's broadcasting rule for two shapes, compared from the right. */
  function broadcast(a, b) {
    var n = Math.max(a.length, b.length);
    var pairs = [];
    var ok = true;
    for (var k = 1; k <= n; k++) {
      var ia = a.length - k;
      var ib = b.length - k;
      var x = ia >= 0 ? a[ia] : 1;
      var y = ib >= 0 ? b[ib] : 1;
      var good = x === y || x === 1 || y === 1;
      if (!good) { ok = false; }
      pairs.unshift({ a: x, b: y, padA: ia < 0, padB: ib < 0, ok: good,
                      out: good ? (x === 1 ? y : x) : null });
    }
    var res = { ok: ok, pairs: pairs };
    if (ok) {
      res.shape = pairs.map(function (p) { return p.out; });
    } else {
      res.error = 'operands could not be broadcast together with shapes ' +
                  npShape(a) + ' ' + npShape(b) + ' ';
      for (var m = pairs.length - 1; m >= 0; m--) {
        if (!pairs[m].ok) { res.failed = m; break; }
      }
    }
    return res;
  }

  /* repr() of a Python str, as the interpreter shows it */
  function pyStrRepr(t) {
    var q = (t.indexOf("'") >= 0 && t.indexOf('"') < 0) ? '"' : "'";
    var body = t.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t');
    if (q === "'") { body = body.replace(/'/g, "\\'"); }
    return q + body + q;
  }

  /* The value a slice of a list or a str gives: its repr and a short note
     (its len, and for a str what print shows). items: list item reprs or
     characters; idx: the indices the slice picks, in order. */
  function sliceValue(kind, items, idx) {
    if (kind === 'str') {
      var t = idx.map(function (i) { return items[i]; }).join('');
      return { repr: pyStrRepr(t),
               note: t.length ? 'len ' + t.length + ', print shows: ' + t
                              : 'an empty string: print shows an empty line' };
    }
    var parts = idx.map(function (i) { return String(items[i]); });
    return { repr: '[' + parts.join(', ') + ']',
             note: parts.length ? 'len ' + parts.length : 'an empty list' };
  }

  function fmt(x, d) {
    var s = Number(x).toFixed(d);
    if (Number(s) === 0) { s = s.replace('-', ''); }
    return s;
  }

  /* len(range(start, stop, step)), as Python computes it. */
  function rangeLen(start, stop, step) {
    if (step === 0) { throw pyError('ValueError', 'range() arg 3 must not be zero'); }
    var n = step > 0 ? Math.ceil((stop - start) / step) : Math.ceil((start - stop) / -step);
    return Math.max(0, n);
  }

  /* list(range(start, stop, step)); for long ranges only the first `cap`
     values and the last one are listed (values[k] = start + k * step). */
  function rangeValues(start, stop, step, cap) {
    var n = rangeLen(start, stop, step);
    var out = [];
    var k;
    if (cap === undefined || n <= cap) {
      for (k = 0; k < n; k++) { out.push(start + k * step); }
      return { len: n, values: out, cut: false };
    }
    for (k = 0; k < cap - 1; k++) { out.push(start + k * step); }
    return { len: n, values: out, last: start + (n - 1) * step, cut: true };
  }

  /* One argument of range() typed by a student: an int, null (left empty),
     or the real Python error. */
  function parseRangeArg(text) {
    var p = String(text).replace(/\s+/g, '');
    if (p === '') { return null; }
    if (INT_RE.test(p)) { return parseInt(p, 10); }
    if (p === 'True') { return 1; }
    if (p === 'False') { return 0; }
    if (FLOAT_RE.test(p)) {
      throw pyError('TypeError', "'float' object cannot be interpreted as an integer");
    }
    if (p === 'None') {
      throw pyError('TypeError', "'NoneType' object cannot be interpreted as an integer");
    }
    throw pyError('hint', 'כתבו מספר שלם, למשל `2` או `-3`.');
  }

  /* The call written in three boxes (start, stop, step), as Python reads it:
     range(stop), range(start, stop) or range(start, stop, step). */
  function rangeCall(startText, stopText, stepText) {
    var a = parseRangeArg(startText);
    var b = parseRangeArg(stopText);
    var c = parseRangeArg(stepText);
    if (b === null) {
      if (a === null && c === null) {
        throw pyError('TypeError', 'range expected at least 1 argument, got 0');
      }
      throw pyError('hint', 'כתבו ערך ל-`stop`.');
    }
    var text = a === null && c === null ? 'range(' + b + ')' :
               c === null ? 'range(' + a + ', ' + b + ')' :
               'range(' + (a === null ? 0 : a) + ', ' + b + ', ' + c + ')';
    var start = a === null ? 0 : a;
    var step = c === null ? 1 : c;
    rangeLen(start, b, step);          // raises for step 0
    return { text: text, start: start, stop: b, step: step };
  }

  var core = {
    pyError: pyError, sliceIndices: sliceIndices, parseNumber: parseNumber,
    parseIndex: parseIndex, sliceText: sliceText, indexText: indexText,
    indexAxis: indexAxis, reduce: reduce, pyShape: pyShape, npShape: npShape,
    broadcast: broadcast, fmt: fmt, pyStrRepr: pyStrRepr, sliceValue: sliceValue,
    rangeLen: rangeLen, rangeValues: rangeValues,
    parseRangeArg: parseRangeArg, rangeCall: rangeCall
  };

  if (typeof module === 'object' && module.exports) { module.exports = core; }
  if (typeof document === 'undefined') { return; }

  /* ------------------------------------------------------------------ */
  /* 2. DOM helpers                                                      */
  /* ------------------------------------------------------------------ */

  function append(el, c) {
    if (c === null || c === undefined || c === false) { return; }
    if (Array.isArray(c)) { c.forEach(function (x) { append(el, x); }); return; }
    el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }

  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) { return; }
        if (k === 'class') { el.className = v; }
        else if (k === 'text') { el.textContent = v; }
        else if (k.slice(0, 2) === 'on') { el.addEventListener(k.slice(2), v); }
        else { el.setAttribute(k, v === true ? '' : v); }
      });
    }
    for (var i = 2; i < arguments.length; i++) { append(el, arguments[i]); }
    return el;
  }

  var SVGNS = 'http://www.w3.org/2000/svg';
  function s(tag, attrs, text) {
    var el = document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    if (text !== undefined) { el.textContent = text; }
    return el;
  }

  /* Hebrew text with `code` spans: each span is an LTR island. */
  function rich(text) {
    return String(text).split('`').map(function (part, i) {
      if (i % 2 === 0) { return part; }
      return h('code', { class: 'cw-ic', dir: 'ltr' }, part);
    });
  }

  function button(label, onclick, attrs) {
    var a = { type: 'button', class: 'cw-btn', onclick: onclick };
    Object.keys(attrs || {}).forEach(function (k) { a[k] = attrs[k]; });
    return h('button', a, label);
  }

  function codeButton(label, onclick) {
    return button(label, onclick, { class: 'cw-btn cw-btn-code', dir: 'ltr' });
  }

  /* A group of toggle buttons; exactly one is pressed. */
  function toggleGroup(items, label, onpick) {
    var btns = [];
    var group = h('div', { class: 'cw-toggle', role: 'group', 'aria-label': label });
    items.forEach(function (it) {
      var b = button(it.label, function () { pick(it.value); onpick(it.value); },
                     { class: 'cw-btn' + (it.code ? ' cw-btn-code' : ''),
                       dir: it.code ? 'ltr' : 'rtl', 'aria-pressed': 'false' });
      b._value = it.value;
      btns.push(b);
      group.appendChild(b);
    });
    function pick(v) {
      btns.forEach(function (b) { b.setAttribute('aria-pressed', String(b._value === v)); });
    }
    group.pick = pick;
    return group;
  }

  function errorBox(e) {
    if (e.pyType === 'hint') {
      return h('div', { class: 'cw-error', dir: 'rtl' }, rich(e.message));
    }
    return h('div', { class: 'cw-error' },
             h('code', { dir: 'ltr' }, (e.pyType || 'Error') + ': ' + e.message));
  }

  function cell(text, cls) {
    return h('span', { class: 'cw-cell' + (cls ? ' ' + cls : '') }, text);
  }

  function clear(el) {
    while (el.firstChild) { el.removeChild(el.firstChild); }
  }

  /* A strip of n cells that wraps into even rows (16 -> 8 + 8, not 14 + 2):
     the fewest rows that fit, with the cells spread evenly over them. */
  function balance(strip, n, unitPx) {
    function layout() {
      var w = strip.clientWidth;
      if (!w) { return; }
      var fit = Math.max(1, Math.floor((w + 4) / (unitPx + 4)));
      var per = Math.ceil(n / Math.ceil(n / fit));
      strip.style.gridTemplateColumns = 'repeat(' + per + ', minmax(0, ' +
                                        Math.round(unitPx * 1.35) + 'px))';
    }
    strip.classList.add('cw-balanced');
    layout();
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(layout).observe(strip);
    } else {
      global.addEventListener('resize', layout);
    }
  }

  /* Title and short instruction (Hebrew, RTL) above the widget's body. */
  function frame(root, data, hint) {
    clear(root);
    root.classList.add('cw-ready');
    root.setAttribute('dir', 'ltr');
    var head = h('div', { class: 'cw-head', dir: 'rtl' },
      h('div', { class: 'cw-title', role: 'heading', 'aria-level': '4' },
        rich(data.title || '')),
      (data.hint || hint) ? h('div', { class: 'cw-hint' }, rich(data.hint || hint)) : null);
    var body = h('div', { class: 'cw-body' });
    root.appendChild(head);
    root.appendChild(body);
    return body;
  }

  /* A labelled text input: the label sits under the box (start, stop...). */
  function labelledInput(label, value, oninput, width) {
    var inp = h('input', { class: 'cw-in', type: 'text', value: value,
                           autocomplete: 'off', autocapitalize: 'off',
                           spellcheck: 'false', size: String(width || 4),
                           oninput: oninput });
    return { input: inp,
             el: h('label', { class: 'cw-lab' }, inp, h('span', { class: 'cw-lab-text' }, label)) };
  }

  /* ------------------------------------------------------------------ */
  /* 3. The stepper: steps, highlighted code lines, Back / Next / Reset  */
  /* ------------------------------------------------------------------ */
  /* data.code: optional full listing (each step lights data.steps[i].lines)
   * data.steps[i].code: optional commands of that step only
   * data.steps[i].caption: Hebrew, with `code`
   * render(stage, step, i, previous): draws the state of step i            */
  function stepper(root, data, render) {
    return stepperIn(frame(root, data, data.hint ||
                           'לחצו על "הבא" כדי להתקדם צעד אחד, ועל "הקודם" כדי לחזור.'),
                     data, render);
  }

  /* A widget made of a few short examples: a toggle picks the example, and
     each example (data.scenarios[k]: label, code, steps) is its own stepper.
     makeRender(scenario) returns a fresh render function for it. */
  function scenarioStepper(root, data, makeRender) {
    var body = frame(root, data, data.hint);
    var holder = h('div', { class: 'cw-scenario' });
    var group = toggleGroup(data.scenarios.map(function (sc, k) {
      /* labelCode: the label is code (left to right, monospace) */
      return { label: sc.label, value: k, code: !!sc.labelCode };
    }), 'דוגמאות', function (k) { show(k); });
    body.appendChild(group);
    body.appendChild(holder);
    function show(k) {
      clear(holder);
      group.pick(k);
      stepperIn(holder, data.scenarios[k], makeRender(data.scenarios[k]));
    }
    show(0);
  }

  /* The stepper inside a given element. */
  function stepperIn(parent, data, render) {
    var body = h('div', { class: 'cw-stepper' });
    parent.appendChild(body);
    var steps = data.steps;
    var cur = -1;
    var listing = null;
    var lineEls = [];
    if (data.code) {
      listing = h('pre', { class: 'cw-listing', dir: 'ltr' });
      data.code.forEach(function (line) {
        var el = h('span', { class: 'cw-line' + (/^\s*#/.test(line) ? ' cw-comment' : '') },
                   line === '' ? ' ' : line);
        lineEls.push(el);
        listing.appendChild(el);
      });
      body.appendChild(listing);
    }
    var cmds = data.code ? null : h('pre', { class: 'cw-listing', dir: 'ltr' });
    if (cmds) { body.appendChild(cmds); }
    var caption = h('div', { class: 'cw-caption', dir: 'rtl', 'aria-live': 'polite' });
    var stage = h('div', { class: 'cw-stage' });
    body.appendChild(caption);
    body.appendChild(stage);

    var back = button('הקודם', function () { go(cur - 1); }, { dir: 'rtl' });
    var next = button('הבא', function () { go(cur + 1); },
                      { dir: 'rtl', class: 'cw-btn cw-btn-main' });
    var reset = button('התחלה מחדש', function () { go(0); }, { dir: 'rtl' });
    var dots = h('div', { class: 'cw-dots', role: 'group', 'aria-label': 'צעדים' });
    var dotEls = steps.map(function (st, i) {
      var d = h('button', { type: 'button', class: 'cw-dot',
                            'aria-label': 'צעד ' + (i + 1) + ' מתוך ' + steps.length,
                            onclick: function () { go(i); } });
      dots.appendChild(d);
      return d;
    });
    var counter = h('span', { class: 'cw-counter', dir: 'ltr' });
    body.appendChild(h('div', { class: 'cw-controls' },
      reset, h('div', { class: 'cw-dotwrap' }, dots, counter), back, next));

    body.addEventListener('keydown', function (ev) {
      if (ev.target && /^(INPUT|SELECT|TEXTAREA)$/.test(ev.target.tagName)) { return; }
      if (ev.key === 'ArrowRight') { go(cur + 1); ev.preventDefault(); }
      if (ev.key === 'ArrowLeft') { go(cur - 1); ev.preventDefault(); }
    });

    function go(i) {
      if (i < 0 || i >= steps.length || i === cur) { return; }
      var prev = cur;
      cur = i;
      var st = steps[i];
      lineEls.forEach(function (el, k) {
        el.classList.toggle('cw-on', (st.lines || []).indexOf(k) >= 0);
      });
      if (cmds) {   // "# ..." a comment; "|..." printed output, "!..." an error
        clear(cmds);
        (st.code || []).forEach(function (line) {
          var c0 = line.charAt(0);
          var out = c0 === '|' || c0 === '!';
          cmds.appendChild(h('span', { class: 'cw-line' +
                                       (out ? ' cw-output' + (c0 === '!' ? ' cw-bad-text' : '') : ' cw-on') +
                                       (/^\s*#/.test(line) ? ' cw-comment' : '') },
                             out ? line.slice(1) : line));
        });
      }
      clear(caption);
      append(caption, rich(st.caption || ''));
      render(stage, st, i, prev);
      back.disabled = i === 0;
      next.disabled = i === steps.length - 1;
      dotEls.forEach(function (d, k) {
        d.classList.toggle('cw-done', k <= i);
        if (k === i) { d.setAttribute('aria-current', 'step'); }
        else { d.removeAttribute('aria-current'); }
      });
      counter.textContent = (i + 1) + ' / ' + steps.length;
    }
    go(data.start || 0);
    return { go: go };
  }

  /* ------------------------------------------------------------------ */
  /* 4. Registry and mounting                                            */
  /* ------------------------------------------------------------------ */

  var registry = {};
  function register(name, fn) { registry[name] = fn; }

  var api = { core: core, h: h, s: s, rich: rich, frame: frame, stepper: stepper,
              button: button, cell: cell, errorBox: errorBox, clear: clear };

  function mount(el) {
    if (el.classList.contains('cw-ready')) { return; }
    var fn = registry[el.getAttribute('data-widget')];
    if (!fn) { return; }
    var data;
    try {
      data = JSON.parse(el.getAttribute('data-cfs') || '{}');
    } catch (e) {
      if (global.console) { global.console.error('cfs-widgets: bad data-cfs', e); }
      return;       // the Hebrew fallback text stays on the page
    }
    try {
      fn(el, data, api);
    } catch (e2) {
      if (global.console) { global.console.error('cfs-widgets:', e2); }
    }
  }

  function mountAll() {
    var els = document.querySelectorAll('.cfs-widget[data-widget]');
    for (var i = 0; i < els.length; i++) { mount(els[i]); }
  }

  /* ------------------------------------------------------------------ */
  /* 5. The widgets                                                      */
  /* ------------------------------------------------------------------ */

  /* 7.4 -- one-dimensional slicing: y[start:stop:step] */
  register('slice1d', function (root, d) {
    var body = frame(root, d);
    /* kind: 'array' (NumPy, the default), 'list' (values are the Python
       reprs of the items) or 'str' (d.text, one character per cell) */
    var kind = d.kind || 'array';
    var items = kind === 'str' ? String(d.text).split('') : d.values;
    var n = items.length;
    var dec = d.decimals === undefined ? 1 : d.decimals;
    function show(v) {
      if (kind === 'str') { return v === ' ' ? '\u2423' : v; }
      if (kind === 'list') { return String(v); }
      return fmt(v, dec);
    }
    var init = (d.init || '2:8:2').split(':');
    var fields = ['start', 'stop', 'step'].map(function (lbl, k) {
      return labelledInput(lbl, init[k] || '', update, 4);
    });
    body.appendChild(h('div', { class: 'cw-expr', dir: 'ltr' },
      h('span', { class: 'cw-code' }, d.name + '['), fields[0].el,
      h('span', { class: 'cw-code' }, ':'), fields[1].el,
      h('span', { class: 'cw-code' }, ':'), fields[2].el,
      h('span', { class: 'cw-code' }, ']')));
    if (d.presets) {
      body.appendChild(h('div', { class: 'cw-chips', role: 'group', 'aria-label': 'דוגמאות' },
        d.presets.map(function (p) {
          return codeButton(d.name + '[' + p + ']', function () {
            var parts = p.split(':');
            fields.forEach(function (f, k) { f.input.value = parts[k] || ''; });
            update();
          });
        })));
    }
    var cells = [];
    var strip = h('div', { class: 'cw-strip' });
    items.forEach(function (v, i) {
      var c = cell(show(v));
      cells.push(c);
      strip.appendChild(h('div', { class: 'cw-unit' },
        h('span', { class: 'cw-idx' }, String(i)), c,
        h('span', { class: 'cw-nidx' }, String(i - n))));
    });
    body.appendChild(strip);
    balance(strip, n, 42);
    body.appendChild(h('div', { class: 'cw-legend' },
      h('span', { class: 'cw-key-idx' }, 'above: index'), '   ',
      h('span', { class: 'cw-key-nidx' }, 'below: index from the end')));
    var out = h('div', { class: 'cw-out', 'aria-live': 'polite' });
    body.appendChild(out);

    function update() {
      clear(out);
      var parts;
      var idx;
      try {
        parts = fields.map(function (f) { return parseNumber(f.input.value, true); });
        idx = sliceIndices(n, parts[0], parts[1], parts[2]);
      } catch (e) {
        cells.forEach(function (c) { c.classList.remove('cw-sel'); });
        out.appendChild(errorBox(e));
        return;
      }
      var chosen = {};
      idx.forEach(function (i) { chosen[i] = true; });
      cells.forEach(function (c, i) { c.classList.toggle('cw-sel', !!chosen[i]); });
      var expr = d.name + '[' + sliceText({ start: parts[0], stop: parts[1], step: parts[2] }) + ']';
      out.appendChild(h('div', { class: 'cw-line-out' },
        h('code', { class: 'cw-chip' }, expr),
        h('span', { class: 'cw-muted cw-mono' },
          idx.length ? '  indices ' + idx.join(', ') : '  no index')));
      if (idx.length) {
        out.appendChild(h('div', { class: 'cw-strip cw-result' },
          idx.map(function (i) { return cell(show(items[i]), 'cw-res'); })));
      }
      if (kind === 'array') {
        out.appendChild(h('div', { class: 'cw-muted cw-mono' },
          idx.length ? 'len ' + idx.length + ', shape ' + pyShape([idx.length])
                     : 'an empty array, shape (0,)'));
        return;
      }
      var r = sliceValue(kind, items, idx);
      out.appendChild(h('div', { class: 'cw-line-out' },
        h('code', { class: 'cw-chip' }, r.repr),
        h('span', { class: 'cw-muted cw-mono' }, '  ' + r.note)));
    }
    update();
  });

  /* 7.8 -- a boolean mask with a threshold: mask = y > h */
  register('mask', function (root, d) {
    var body = frame(root, d);
    var dec = d.decimals === undefined ? 2 : d.decimals;
    var op = d.ops[0];
    var hv = d.h.value;
    var ops = toggleGroup(d.ops.map(function (o) { return { label: o, value: o, code: true }; }),
                          'השוואה', function (v) { op = v; update(); });
    var hText = h('span', { class: 'cw-code' });
    var range = h('input', { type: 'range', class: 'cw-range', min: d.h.min, max: d.h.max,
                             step: d.h.step, value: hv, 'aria-label': 'h',
                             oninput: function () { hv = Number(range.value); update(); } });
    body.appendChild(h('div', { class: 'cw-expr cw-wrap', dir: 'ltr' },
      h('span', { class: 'cw-code' }, 'mask = ' + d.name), ops,
      h('label', { class: 'cw-slider' }, hText, range)));
    var code = h('div', { class: 'cw-line-out' });
    body.appendChild(code);
    var units = [];
    var strip = h('div', { class: 'cw-strip' });
    d.values.forEach(function (v, i) {
      var c = cell(fmt(v, dec));
      var m = h('span', { class: 'cw-flag' });
      units.push({ c: c, m: m });
      strip.appendChild(h('div', { class: 'cw-unit' },
        h('span', { class: 'cw-idx cw-idx-small' }, String(i)), c, m));
    });
    body.appendChild(strip);
    balance(strip, d.values.length, 46);
    var out = h('div', { class: 'cw-out', 'aria-live': 'polite' });
    body.appendChild(out);

    function update() {
      hText.textContent = 'h = ' + hv;
      clear(code);
      code.appendChild(h('code', { class: 'cw-chip' }, 'mask = ' + d.name + ' ' + op + ' ' + hv));
      var kept = [];
      d.values.forEach(function (v, i) {
        var t = op === '>' ? v > hv : op === '>=' ? v >= hv : op === '<' ? v < hv : v <= hv;
        units[i].c.classList.toggle('cw-sel', t);
        units[i].m.textContent = t ? 'True' : 'False';
        units[i].m.classList.toggle('cw-true', t);
        if (t) { kept.push(v); }
      });
      clear(out);
      out.appendChild(h('div', { class: 'cw-facts cw-mono' },
        h('span', {}, 'mask.sum() → ', h('b', {}, String(kept.length))),
        h('span', {}, 'np.any(mask) → ', h('b', {}, kept.length > 0 ? 'True' : 'False')),
        h('span', {}, 'np.all(mask) → ',
          h('b', {}, kept.length === d.values.length ? 'True' : 'False'))));
      out.appendChild(h('div', { class: 'cw-muted cw-mono' },
        d.name + '[mask]: ' + kept.length + ' values, shape ' + pyShape([kept.length])));
      if (kept.length) {
        out.appendChild(h('div', { class: 'cw-strip cw-result cw-compact' },
          kept.map(function (v) { return cell(fmt(v, dec), 'cw-res'); })));
      }
    }
    ops.pick(op);
    update();
  });

  /* Shorten a long list of positions: first 6, ..., last (as the figures do). */
  function shortList(list) {
    if (list.length <= 8) { return list.slice(); }
    return list.slice(0, 6).concat(['…', list[list.length - 1]]);
  }

  /* 9.2 -- slicing a 2-D array by axes: Y[row, col] */
  register('slice2d', function (root, d) {
    var body = frame(root, d);
    var R = d.shape[0];
    var C = d.shape[1];
    var dec = d.decimals === undefined ? 1 : d.decimals;
    var shown = d.cols;                 // the columns drawn, e.g. 0..5 and 59
    var init = d.init || ['1', ''];
    var fr = labelledInput('axis 0', init[0], update, 4);
    var fc = labelledInput('axis 1', init[1], update, 4);
    body.appendChild(h('div', { class: 'cw-expr', dir: 'ltr' },
      h('span', { class: 'cw-code' }, d.name + '['), fr.el,
      h('span', { class: 'cw-code' }, ','), fc.el,
      h('span', { class: 'cw-code' }, ']')));
    if (d.presets) {
      body.appendChild(h('div', { class: 'cw-chips', role: 'group', 'aria-label': 'דוגמאות' },
        d.presets.map(function (p) {
          var label = d.name + '[' + p[0] + (p[1] ? ', ' + p[1] : '') + ']';
          return codeButton(label, function () {
            fr.input.value = p[0];
            fc.input.value = p[1];
            update();
          });
        })));
    }
    /* the grid: header row of column indices, one row per run */
    var gridCols = [];
    shown.forEach(function (j, k) {
      if (k > 0 && j !== shown[k - 1] + 1) { gridCols.push({ gap: [shown[k - 1] + 1, j - 1] }); }
      gridCols.push({ j: j });
    });
    var grid = h('div', { class: 'cw-grid' });
    grid.style.gridTemplateColumns = 'auto repeat(' + gridCols.length + ', auto)';
    grid.appendChild(h('span', { class: 'cw-axis-note cw-ax0-text' }, 'axis 0 ↓'));
    gridCols.forEach(function (gc) {
      grid.appendChild(h('span', { class: 'cw-head-cell cw-ax1-text' },
                         gc.gap ? '…' : String(gc.j)));
    });
    var cellsAt = [];
    for (var i = 0; i < R; i++) {
      grid.appendChild(h('span', { class: 'cw-row-label cw-ax0-text' }, String(i)));
      var row = [];
      gridCols.forEach(function (gc) {
        var c = cell(gc.gap ? '…' : fmt(d.values[i][gc.j], dec), gc.gap ? 'cw-gapcell' : '');
        row.push({ c: c, gc: gc });
        grid.appendChild(c);
      });
      cellsAt.push(row);
    }
    body.appendChild(h('div', { class: 'cw-scroll' },
      h('div', { class: 'cw-axis-top cw-ax1-text' }, 'axis 1: ' + (d.colLabel || 'time') + ' →'),
      grid));
    var out = h('div', { class: 'cw-out', 'aria-live': 'polite' });
    body.appendChild(out);

    function describe(sel, n, word, plural, at) {
      if (!sel.keep) { return at + sel.indices[0]; }
      if (sel.indices.length === n && sel.indices.every(function (v, k) { return v === k; })) {
        return 'every ' + word;
      }
      if (!sel.indices.length) { return 'no ' + plural; }
      return plural + ' ' + shortList(sel.indices).join(', ');
    }

    function update() {
      clear(out);
      var rIx;
      var cIx;
      var rs;
      var cs;
      try {
        rIx = parseIndex(fr.input.value);
        cIx = parseIndex(fc.input.value);
        if (rIx === null) { throw pyError('hint', 'כתבו אינדקס או פריסה בציר 0, למשל `1` או `:`.'); }
        rs = indexAxis(rIx, R, 0);
        cs = indexAxis(cIx, C, 1);
      } catch (e) {
        cellsAt.forEach(function (row) { row.forEach(function (x) { x.c.classList.remove('cw-sel'); }); });
        out.appendChild(errorBox(e));
        return;
      }
      var colSet = {};
      cs.indices.forEach(function (j) { colSet[j] = true; });
      var rowSet = {};
      rs.indices.forEach(function (i) { rowSet[i] = true; });
      cellsAt.forEach(function (row, i) {
        row.forEach(function (x) {
          var on = false;
          if (rowSet[i]) {
            if (x.gc.gap) {
              for (var j = x.gc.gap[0]; j <= x.gc.gap[1]; j++) { if (colSet[j]) { on = true; break; } }
            } else {
              on = !!colSet[x.gc.j];
            }
          }
          x.c.classList.toggle('cw-sel', on);
        });
      });
      var shape = [];
      if (rs.keep) { shape.push(rs.indices.length); }
      if (cs.keep) { shape.push(cs.indices.length); }
      var expr = d.name + '[' + indexText(rIx) + ', ' + indexText(cIx) + ']';
      var line = h('div', { class: 'cw-line-out' }, h('code', { class: 'cw-chip' }, expr));
      if (cIx === null || (cIx.kind === 'slice' && cIx.start === null &&
                           cIx.stop === null && cIx.step === null)) {
        line.appendChild(h('span', { class: 'cw-muted cw-mono' },
                           '  same as ' + d.name + '[' + indexText(rIx) + ']'));
      }
      out.appendChild(line);
      var desc = describe(rs, R, d.rowLabel || 'run', (d.rowLabel || 'run') + 's', (d.rowLabel || 'run') + ' ') +
                 ', ' + describe(cs, C, d.colLabel || 'time', (d.colLabel || 'time') + 's', 'at ' + (d.colLabel || 'time') + ' ');
      var empty = shape.indexOf(0) >= 0;
      if (shape.length === 0) {
        out.appendChild(h('div', { class: 'cw-strip cw-result' },
          cell(fmt(d.values[rs.indices[0]][cs.indices[0]], dec), 'cw-res')));
        out.appendChild(h('div', { class: 'cw-res-text cw-mono' }, 'one number: ' + desc));
        return;
      }
      if (!empty && shape.length === 1) {       // a 1-D result prints as a row
        var list = rs.keep ? rs.indices.map(function (ri) { return [ri, cs.indices[0]]; })
                           : cs.indices.map(function (cj) { return [rs.indices[0], cj]; });
        out.appendChild(h('div', { class: 'cw-strip cw-result' },
          shortList(list).map(function (rc) {
            return cell(rc === '…' ? '…' : fmt(d.values[rc[0]][rc[1]], dec), 'cw-res');
          })));
      } else if (!empty) {
        var colsShown = shortList(cs.indices);
        var res = h('div', { class: 'cw-grid cw-result-grid' });
        res.style.gridTemplateColumns = 'repeat(' + colsShown.length + ', auto)';
        rs.indices.forEach(function (ri) {
          colsShown.forEach(function (cj) {
            res.appendChild(cell(cj === '…' ? '…' : fmt(d.values[ri][cj], dec), 'cw-res'));
          });
        });
        out.appendChild(h('div', { class: 'cw-scroll' }, res));
      }
      out.appendChild(h('div', { class: 'cw-res-text cw-mono' },
        'shape ' + pyShape(shape) + ': ' + desc));
    }
    update();
  });

  /* 9.6 -- reductions along an axis: Ys.mean(axis=0) */
  register('axis', function (root, d) {
    var body = frame(root, d);
    var dec = d.decimals === undefined ? 1 : d.decimals;
    var R = d.values.length;
    var C = d.values[0].length;
    var op = (d.init && d.init.op) || d.ops[0];
    var axis = d.init && d.init.axis !== undefined ? d.init.axis : 0;
    var opG = toggleGroup(d.ops.map(function (o) { return { label: o, value: o, code: true }; }),
                          'פעולה', function (v) { op = v; update(); });
    var axG = toggleGroup([{ label: 'axis=0', value: 0, code: true },
                           { label: 'axis=1', value: 1, code: true },
                           { label: 'no axis', value: null, code: true }],
                          'ציר', function (v) { axis = v; update(); });
    body.appendChild(h('div', { class: 'cw-expr cw-wrap', dir: 'ltr' }, opG, axG));
    if (d.def) { body.appendChild(h('div', { class: 'cw-muted cw-mono cw-def' }, d.def)); }
    var code = h('div', { class: 'cw-line-out' });
    body.appendChild(code);
    var grid = h('div', { class: 'cw-grid cw-axis-grid' });
    grid.style.gridTemplateColumns = 'auto repeat(' + C + ', auto) auto';
    grid.appendChild(h('span', {}));
    d.colLabels.forEach(function (l) { grid.appendChild(h('span', { class: 'cw-head-cell cw-ax1-text' }, l)); });
    var colRes = h('span', { class: 'cw-head-cell cw-res-text' });
    grid.appendChild(colRes);
    var cells = [];
    var rowOut = [];
    d.values.forEach(function (row, i) {
      grid.appendChild(h('span', { class: 'cw-row-label cw-ax0-text' }, d.rowLabels[i]));
      cells.push(row.map(function (v) { var c = cell(fmt(v, dec)); grid.appendChild(c); return c; }));
      var o = cell('', 'cw-res cw-slot');
      rowOut.push(o);
      grid.appendChild(o);
    });
    /* arrows and the result row under the grid (axis=0) */
    grid.appendChild(h('span', {}));
    var arrows = [];
    for (var j = 0; j < C; j++) {
      var a = h('span', { class: 'cw-arrow cw-ax0-text', 'aria-hidden': 'true' }, '↓');
      arrows.push(a);
      grid.appendChild(a);
    }
    grid.appendChild(h('span', {}));
    var rowLabelOut = h('span', { class: 'cw-row-label cw-res-text' });
    grid.appendChild(rowLabelOut);
    var colOut = [];
    for (j = 0; j < C; j++) {
      var o2 = cell('', 'cw-res cw-slot');
      colOut.push(o2);
      grid.appendChild(o2);
    }
    var corner = cell('', 'cw-res cw-slot');      // no axis: everything in one cell
    grid.appendChild(corner);
    body.appendChild(h('div', { class: 'cw-scroll' },
      h('div', { class: 'cw-axis-top cw-ax1-text' }, 'axis 1: time →'), grid));
    var note = h('div', { class: 'cw-res-text cw-mono', 'aria-live': 'polite' });
    body.appendChild(note);

    function update() {
      var r = reduce(d.values, op, axis);
      clear(code);
      var expr = d.name + '.' + op + '(' + (axis === null ? '' : 'axis=' + axis) + ')';
      code.appendChild(h('code', { class: 'cw-chip' }, expr));
      code.appendChild(h('span', { class: 'cw-muted cw-mono' },
        '  shape ' + pyShape([R, C]) + ' → ' + pyShape(r.shape)));
      arrows.forEach(function (a) { a.classList.toggle('cw-on', axis === 0); });
      cells.forEach(function (row) {
        row.forEach(function (c) {
          c.classList.toggle('cw-ax0-fill', axis === 0);
          c.classList.toggle('cw-ax1-fill', axis === 1);
          c.classList.toggle('cw-all-fill', axis === null);
        });
      });
      rowOut.forEach(function (o, i) {
        o.textContent = axis === 1 ? fmt(r.values[i], dec) : '';
        o.classList.toggle('cw-on', axis === 1);
      });
      colOut.forEach(function (o, k) {
        o.textContent = axis === 0 ? fmt(r.values[k], dec) : '';
        o.classList.toggle('cw-on', axis === 0);
      });
      rowLabelOut.textContent = axis === 0 ? op : '';
      corner.textContent = axis === null ? fmt(r.values[0], dec) : '';
      corner.classList.toggle('cw-on', axis === null);
      colRes.textContent = axis === 1 ? op : axis === null ? op + '()' : '';
      var what = { mean: 'mean', std: 'standard deviation', max: 'maximum', sum: 'sum' }[op] || op;
      note.textContent = axis === 0 ? 'axis 0 (run) disappears: one ' + what + ' per time' :
                         axis === 1 ? 'axis 1 (time) disappears: one ' + what + ' per run' :
                         'no axis: one number from all ' + (R * C) + ' values';
    }
    opG.pick(op);
    axG.pick(axis);
    update();
  });

  /* 9.5 -- broadcasting two shapes, or NumPy's error */
  register('broadcast', function (root, d) {
    var body = frame(root, d);
    var pick = 0;
    var chips = h('div', { class: 'cw-chips', role: 'group', 'aria-label': 'זוגות' });
    var chipEls = d.pairs.map(function (p, k) {
      var b = codeButton(p.expr, function () { pick = k; update(); });
      b.setAttribute('aria-pressed', 'false');
      chips.appendChild(b);
      return b;
    });
    body.appendChild(chips);
    var out = h('div', { class: 'cw-out', 'aria-live': 'polite' });
    body.appendChild(out);

    /* columns drawn for an axis of size c: all up to 5, else 4 and "..." */
    function drawnCols(c) { return c <= 5 ? { n: c, more: false } : { n: 4, more: true }; }

    /* An operand drawn at the result's shape (or its own, when target is
       null). A 1-D operand is a row. Cells repeated along an axis of size 1
       are dashed; values[i][j] holds the operand's own drawn cells. */
    function block(opnd, target, cls) {
      var sh = opnd.shape.length === 1 ? [1, opnd.shape[0]] : opnd.shape;
      var tr = target ? target[0] : sh[0];
      var dc = drawnCols(target ? target[1] : sh[1]);
      var g = h('div', { class: 'cw-grid cw-bgrid' });
      g.style.gridTemplateColumns = 'repeat(' + (dc.n + (dc.more ? 1 : 0)) + ', auto)';
      for (var i = 0; i < tr; i++) {
        var realRow = sh[0] !== 1 || i === 0;
        for (var j = 0; j < dc.n + (dc.more ? 1 : 0); j++) {
          var txt;
          var real;
          if (j === dc.n) {                       // the "..." column
            txt = '…';
            real = realRow && sh[1] !== 1;
          } else {
            txt = opnd.values[sh[0] === 1 ? 0 : i][sh[1] === 1 ? 0 : j];
            real = realRow && (sh[1] !== 1 || j === 0);
          }
          g.appendChild(cell(txt, cls + (real ? '' : ' cw-stretched')));
        }
      }
      return g;
    }

    function update() {
      chipEls.forEach(function (b, k) { b.setAttribute('aria-pressed', String(k === pick)); });
      clear(out);
      var p = d.pairs[pick];
      var A = d.operands[p.a];
      var B = d.operands[p.b];
      var res = broadcast(A.shape, B.shape);
      /* the rule, from the right: a table of sizes */
      var n = res.pairs.length;
      var t = h('div', { class: 'cw-rule' });
      t.style.gridTemplateColumns = 'auto auto repeat(' + n + ', 3.2em)';
      function rowOf(label, shape, key, padKey, cls) {
        t.appendChild(h('span', { class: 'cw-rule-name ' + cls }, label));
        t.appendChild(h('span', { class: 'cw-rule-shape cw-muted' }, pyShape(shape)));
        res.pairs.forEach(function (pr, k) {
          var bad = !pr.ok;
          t.appendChild(h('span', { class: 'cw-rule-size' + (pr[padKey] ? ' cw-padded' : '') +
                                    (bad ? ' cw-bad-text' : '') },
                          pr[padKey] ? '(1)' : String(pr[key])));
        });
      }
      rowOf(p.a, A.shape, 'a', 'padA', 'cw-ax0-text');
      rowOf(p.b, B.shape, 'b', 'padB', 'cw-ax1-text');
      t.appendChild(h('span', {}));
      t.appendChild(h('span', {}));
      res.pairs.forEach(function (pr) {
        t.appendChild(h('span', { class: 'cw-rule-size ' + (pr.ok ? 'cw-res-text' : 'cw-bad-text') },
                        pr.ok ? '✓' : '✗'));
      });
      if (res.ok) {
        t.appendChild(h('span', { class: 'cw-rule-name cw-res-text' }, 'result'));
        t.appendChild(h('span', { class: 'cw-rule-shape cw-res-text' }, pyShape(res.shape)));
        res.shape.forEach(function (v) { t.appendChild(h('span', { class: 'cw-rule-size cw-res-text' }, String(v))); });
      }
      out.appendChild(h('div', { class: 'cw-line-out' }, h('code', { class: 'cw-chip' }, p.expr)));
      out.appendChild(h('div', { class: 'cw-scroll' }, h('div', { class: 'cw-muted cw-small', dir: 'ltr' },
        'compared from the right; a missing axis counts as (1)'), t));
      if (!res.ok) {
        var bad = res.pairs[res.failed];
        out.appendChild(errorBox(pyError('ValueError', res.error)));
        out.appendChild(h('div', { class: 'cw-note', dir: 'rtl' },
          rich('מימין לשמאל: `' + bad.a + '` מול `' + bad.b + '`. הגדלים שונים, ואף אחד מהם אינו 1.')));
        out.appendChild(h('div', { class: 'cw-blocks' },
          h('div', { class: 'cw-block' }, h('div', { class: 'cw-block-title cw-ax0-text' }, p.a + '  ' + pyShape(A.shape)), block(A, null, 'cw-a')),
          h('div', { class: 'cw-block' }, h('div', { class: 'cw-block-title cw-ax1-text' }, p.b + '  ' + pyShape(B.shape)), block(B, null, 'cw-b'))));
        return;
      }
      var target = res.shape.length === 1 ? [1, res.shape[0]] : res.shape;
      function path(shape) {
        var steps = [pyShape(shape)];
        if (shape.length < res.shape.length) {
          var padded = [];
          for (var k = 0; k < res.shape.length - shape.length; k++) { padded.push(1); }
          steps.push(pyShape(padded.concat(shape)));
        }
        if (pyShape(res.shape) !== steps[steps.length - 1]) { steps.push(pyShape(res.shape)); }
        return steps.join(' → ');
      }
      var resGrid = h('div', { class: 'cw-grid cw-bgrid' });
      var rdc = drawnCols(target[1]);
      resGrid.style.gridTemplateColumns = 'repeat(' + (rdc.n + (rdc.more ? 1 : 0)) +
                                          ', auto)';
      p.result.forEach(function (row) { row.forEach(function (v) { resGrid.appendChild(cell(v, 'cw-res')); }); });
      out.appendChild(h('div', { class: 'cw-blocks' },
        h('div', { class: 'cw-block' }, h('div', { class: 'cw-block-title cw-ax0-text' }, p.a),
          block(A, target, 'cw-a'), h('div', { class: 'cw-muted cw-small' }, path(A.shape))),
        h('div', { class: 'cw-block' }, h('div', { class: 'cw-block-title cw-ax1-text' }, p.b),
          block(B, target, 'cw-b'), h('div', { class: 'cw-muted cw-small' }, path(B.shape))),
        h('div', { class: 'cw-block' }, h('div', { class: 'cw-block-title cw-res-text' }, 'result'),
          resGrid, h('div', { class: 'cw-res-text cw-small' }, 'shape ' + pyShape(res.shape)))));
      out.appendChild(h('div', { class: 'cw-muted cw-small', dir: 'ltr' },
        'dashed cells: values repeated along an axis of size 1'));
    }
    update();
  });

  /* 10.3 -- the update loop fills one column per round */
  register('loopgrid', function (root, d) {
    var sel = d.selectRow === undefined ? 1 : d.selectRow;
    var grid = null;
    var cellsAt = [];
    var heads = [];
    var rowBtns = [];
    var formula = h('pre', { class: 'cw-formula', dir: 'ltr', 'aria-live': 'polite' });
    var current = null;

    function build(stage) {
      grid = h('div', { class: 'cw-grid cw-loop-grid' });
      grid.style.gridTemplateColumns = 'auto repeat(' + d.colLabels.length + ', auto)';
      grid.appendChild(h('span', { class: 'cw-axis-note cw-ax0-text' }, d.rowAxis || 'axis 0'));
      d.colLabels.forEach(function (l) {
        var hc = h('span', { class: 'cw-head-cell cw-ax1-text' }, l);
        heads.push(hc);
        grid.appendChild(hc);
      });
      d.rowLabels.forEach(function (l, i) {
        var b = h('button', { type: 'button', class: 'cw-row-btn cw-ax0-text', 'aria-pressed': String(i === sel),
                              onclick: function () { sel = i; refreshRows(); showFormula(); } }, l);
        rowBtns.push(b);
        grid.appendChild(b);
        cellsAt.push(d.colLabels.map(function (lab) {
          var c = cell('', lab === '…' ? 'cw-gapcell' : '');
          grid.appendChild(c);
          return c;
        }));
      });
      stage.appendChild(h('div', { class: 'cw-scroll' },
        h('div', { class: 'cw-axis-top cw-ax1-text' }, d.colAxis || 'axis 1 →'), grid));
      stage.appendChild(h('div', { class: 'cw-muted cw-small', dir: 'rtl' },
        rich(d.rowHint || 'לחצו על שורה כדי לראות את החישוב שלה.')));
      stage.appendChild(formula);
    }
    function refreshRows() {
      rowBtns.forEach(function (b, i) { b.setAttribute('aria-pressed', String(i === sel)); });
    }
    function showFormula() {
      clear(formula);
      if (!current) { return; }
      var lines = current.formulas ? current.formulas[sel] : current.formula;
      append(formula, (lines || []).join('\n'));
    }
    stepper(root, d, function (stage, st) {
      if (!grid) { build(stage); }
      current = st;
      d.values.forEach(function (row, i) {
        row.forEach(function (v, j) {
          var filled = j < st.filled || (st.alsoFilled || []).indexOf(j) >= 0;
          var c = cellsAt[i][j];
          c.textContent = filled ? v : d.empty[j];
          c.classList.toggle('cw-faded', !filled);
          c.classList.toggle('cw-res', st.hl === j);
          c.classList.toggle('cw-src', st.src === j);
        });
      });
      heads.forEach(function (hc, j) { hc.classList.toggle('cw-res-text', st.hl === j); });
      showFormula();
    });
  });

  /* 13.4 -- commits, branches and HEAD, drawn as in the figure */
  register('gitgraph', function (root, d) {
    var W = d.width || 420;
    var H = d.height || 150;
    var fileBox = null;
    var svg = null;
    var prevNodes = {};
    function colour(c) { return 'var(--cw-' + c + ')'; }
    stepper(root, d, function (stage, st) {
      if (!svg) {
        svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'cw-svg', role: 'img' });
        stage.appendChild(svg);
        fileBox = h('div', { class: 'cw-file' });
        stage.appendChild(fileBox);
      }
      while (svg.firstChild) { svg.removeChild(svg.firstChild); }
      svg.setAttribute('aria-label', st.alt || '');
      var nodes = {};
      d.nodes.forEach(function (nd) { nodes[nd.id] = nd; });
      (st.refs || []).forEach(function (rf) {     // connectors go under the circles
        if (!rf.link) { return; }
        var nd = nodes[rf.node];
        svg.appendChild(s('line', { x1: nd.x, y1: nd.y, x2: nd.x + (rf.dx === undefined ? 16 : rf.dx),
                                    y2: nd.y + (rf.dy || 0), stroke: colour(rf.color || 'ax0'),
                                    'stroke-width': 1.5 }));
      });
      (st.edges || []).forEach(function (e) {
        var a = nodes[e[0]];
        var b = nodes[e[1]];
        svg.appendChild(s('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: 'cw-edge' +
                                    (prevNodes[e[1]] ? '' : ' cw-new') }));
      });
      var now = {};
      (st.nodes || []).forEach(function (sn) {
        var nd = nodes[sn.id];
        var c = sn.color || nd.color;
        now[sn.id] = true;
        var g = s('g', { class: prevNodes[sn.id] ? '' : 'cw-new' });
        g.appendChild(s('circle', { cx: nd.x, cy: nd.y, r: 11, fill: colour(c + '-fill'),
                                    stroke: colour(c), 'stroke-width': 2.5 }));
        var lab = sn.label || nd.label;
        if (lab) {
          var below = nd.labelBelow;
          g.appendChild(s('text', { x: nd.x, y: below ? nd.y + 30 : nd.y - 19, 'text-anchor': 'middle',
                                    fill: colour(sn.labelColor || c) }, lab));
        }
        svg.appendChild(g);
      });
      (st.refs || []).forEach(function (rf) {
        var nd = nodes[rf.node];
        var x = nd.x + (rf.dx === undefined ? 16 : rf.dx);
        var y = nd.y + (rf.dy || 0);
        var c = rf.color || 'ax0';
        var g = s('g', { class: 'cw-ref' });
        var rect = s('rect', { x: x, y: y - 10, rx: 4, height: 20, width: 10,
                               fill: colour(rf.fill || 'page'), stroke: colour(c), 'stroke-width': 1.5 });
        var txt = s('text', { x: x + 6, y: y + 4, fill: colour(c) }, rf.text);
        g.appendChild(rect);
        g.appendChild(txt);
        svg.appendChild(g);
        var w = 0;
        try { w = txt.getBBox().width; } catch (e) { w = 0; }
        rect.setAttribute('width', (w > 0 ? w : rf.text.length * 7.3) + 12);
      });
      prevNodes = now;
      clear(fileBox);
      if (st.file) {
        fileBox.appendChild(h('div', { class: 'cw-file-name cw-mono' }, st.fileName || d.fileName || ''));
        var pre = h('pre', { class: 'cw-file-text', dir: 'ltr' });
        st.file.forEach(function (line) {
          var cls = /^(<<<<<<<|=======|>>>>>>>)/.test(line) ? 'cw-bad-text' : '';
          if (line.charAt(0) === '+') { cls = 'cw-res-text'; line = line.slice(1); }
          pre.appendChild(h('span', { class: 'cw-line ' + cls }, line));
        });
        fileBox.appendChild(pre);
      }
    });
  });

  /* ------------------------------------------------------------------ */

  /* ---------------------------- weeks 4-6 ---------------------------- */

  var markerCount = 0;
  /* An arrowhead marker inside this svg; returns its url(#id). */
  function arrowMarker(svg, cls) {
    var id = 'cw-arrow-' + (++markerCount);
    var defs = svg.querySelector('defs') || svg.appendChild(s('defs', {}));
    var m = s('marker', { id: id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7,
                          markerHeight: 7, orient: 'auto-start-reverse' });
    m.appendChild(s('path', { d: 'M0,0 L10,5 L0,10 z', class: cls }));
    defs.appendChild(m);
    return 'url(#' + id + ')';
  }

  /* range values on a number line: chosen numbers violet, stop hollow red */
  function numberLine(box, call, r) {
    var lo = Math.min(call.start, call.stop);
    var hi = Math.max(call.start, call.stop);
    if (hi - lo > 30 || r.cut) {
      box.appendChild(h('div', { class: 'cw-muted cw-small', dir: 'rtl' },
                        rich('ציר המספרים מוצג לטווחים של עד 30 מספרים.')));
      return;
    }
    var W = 340;
    var y = 46;
    var sp = hi > lo ? Math.min(40, 296 / (hi - lo)) : 0;
    var x0 = (W - sp * (hi - lo)) / 2;
    function X(v) { return x0 + (v - lo) * sp; }
    var svg = s('svg', { viewBox: '0 0 ' + W + ' 104', class: 'cw-svg cw-numsvg', role: 'img',
                         'aria-label': 'list(' + call.text + ') on the number line' });
    var mk = arrowMarker(svg, 'cw-mark-sel');
    svg.appendChild(s('line', { x1: X(lo) - 14, y1: y, x2: X(hi) + 14, y2: y, class: 'cw-axisline' }));
    var chosen = {};
    r.values.forEach(function (v) { chosen[v] = true; });
    var every = sp >= 15 ? 1 : sp >= 9 ? 2 : 5;
    for (var v = lo; v <= hi; v++) {
      svg.appendChild(s('line', { x1: X(v), y1: y - 4, x2: X(v), y2: y + 4, class: 'cw-tick' }));
      var show = (v - lo) % every === 0 || v === call.start || v === call.stop ||
                 (chosen[v] && sp >= 12);
      if (show) {
        svg.appendChild(s('text', { x: X(v), y: y + 22, 'text-anchor': 'middle',
                                    class: chosen[v] ? 'cw-t-sel' : 'cw-t-muted' }, String(v)));
      }
    }
    if (r.values.length >= 2 && r.values.length <= 16) {      // one arc per step
      for (var k = 0; k + 1 < r.values.length; k++) {
        var x1 = X(r.values[k]);
        var x2 = X(r.values[k + 1]);
        var top = y - 10 - Math.min(24, Math.abs(x2 - x1) * 0.45 + 4);
        svg.appendChild(s('path', { d: 'M' + x1 + ',' + (y - 9) + ' Q' + ((x1 + x2) / 2) + ',' + top +
                                       ' ' + x2 + ',' + (y - 9), class: 'cw-arc', 'marker-end': mk }));
      }
    }
    svg.appendChild(s('circle', { cx: X(call.stop), cy: y, r: 6, class: 'cw-stopdot' }));
    r.values.forEach(function (val) {
      svg.appendChild(s('circle', { cx: X(val), cy: y, r: 6, class: 'cw-ondot' }));
    });
    if (call.start === call.stop) {
      svg.appendChild(s('text', { x: X(call.start), y: y + 42, 'text-anchor': 'middle',
                                  class: 'cw-t-bad' }, 'start = stop'));
    } else {
      svg.appendChild(s('text', { x: X(call.start), y: y + 42, 'text-anchor': 'middle',
                                  class: 'cw-t-muted' }, 'start'));
      svg.appendChild(s('text', { x: X(call.stop), y: y + 42, 'text-anchor': 'middle',
                                  class: 'cw-t-bad' }, 'stop'));
    }
    box.appendChild(svg);
  }

  /* 6.1 -- range(start, stop, step) on a number line */
  register('range1d', function (root, d) {
    var body = frame(root, d);
    var init = d.init || ['3', '10', '2'];
    var fields = ['start', 'stop', 'step'].map(function (lbl, k) {
      return labelledInput(lbl, init[k] || '', update, 4);
    });
    body.appendChild(h('div', { class: 'cw-expr', dir: 'ltr' },
      h('span', { class: 'cw-code' }, 'range('), fields[0].el,
      h('span', { class: 'cw-code' }, ','), fields[1].el,
      h('span', { class: 'cw-code' }, ','), fields[2].el,
      h('span', { class: 'cw-code' }, ')')));
    if (d.presets) {
      body.appendChild(h('div', { class: 'cw-chips', role: 'group', 'aria-label': 'דוגמאות' },
        d.presets.map(function (p) {
          return codeButton(rangeCall(p[0], p[1], p[2]).text, function () {
            fields.forEach(function (f, k) { f.input.value = p[k]; });
            update();
          });
        })));
    }
    var line = h('div', { class: 'cw-numline' });
    var out = h('div', { class: 'cw-out', 'aria-live': 'polite' });
    body.appendChild(line);
    body.appendChild(out);

    function update() {
      clear(line);
      clear(out);
      var call;
      var r;
      try {
        call = rangeCall(fields[0].input.value, fields[1].input.value, fields[2].input.value);
        r = rangeValues(call.start, call.stop, call.step, 40);
      } catch (e) {
        out.appendChild(errorBox(e));
        return;
      }
      numberLine(line, call, r);
      out.appendChild(h('div', { class: 'cw-line-out' },
                        h('code', { class: 'cw-chip' }, 'list(' + call.text + ')')));
      if (r.len) {
        var shown = r.cut ? r.values.slice(0, 6).concat(['…', r.last]) : r.values;
        out.appendChild(h('div', { class: 'cw-strip cw-result' }, shown.map(function (v) {
          return cell(String(v), v === '…' ? 'cw-gapcell' : 'cw-res');
        })));
        out.appendChild(h('div', { class: 'cw-muted cw-mono' },
                          'len(' + call.text + ') → ' + r.len));
      } else {
        out.appendChild(h('div', { class: 'cw-note', dir: 'rtl' },
                          rich('טווח ריק: לולאת `for` עליו לא תרוץ אף פעם.')));
      }
    }
    update();
  });

  /* 6.0, 8.2, 12.2 -- a loop step by step: the sequence it walks over (with a
     pointer) or the grid of pairs it visits, the variables, the condition, a
     dict, the printed output. Each part is drawn only if the data has it. */
  function buildLoop(stage, d) {
    var p = {};
    if (d.seq) {
      var g = h('div', { class: 'cw-grid cw-seq' });
      g.style.gridTemplateColumns = 'auto repeat(' + d.seq.items.length + ', auto)';
      g.appendChild(h('span', {}));
      d.seq.items.forEach(function (it, k) {
        g.appendChild(h('span', { class: 'cw-head-cell cw-ax1-text' }, String(k)));
      });
      g.appendChild(h('span', { class: 'cw-row-label' }, d.seq.name));
      p.items = d.seq.items.map(function (it) {
        var c = cell(it, 'cw-big');
        g.appendChild(c);
        return c;
      });
      g.appendChild(h('span', {}));
      p.ptr = d.seq.items.map(function () {
        var c = h('span', { class: 'cw-ptr' });
        g.appendChild(c);
        return c;
      });
      if (d.seq.trace) {
        g.appendChild(h('span', { class: 'cw-row-label cw-res-text' }, d.seq.trace));
        p.trace = d.seq.items.map(function () {
          var c = cell('', 'cw-res cw-slot');
          g.appendChild(c);
          return c;
        });
      }
      stage.appendChild(h('div', { class: 'cw-scroll' }, g));
      if (d.seq.traceNote) {
        stage.appendChild(h('div', { class: 'cw-muted cw-small', dir: 'ltr' }, d.seq.traceNote));
      }
    }
    if (d.grid) {
      var gr = h('div', { class: 'cw-grid cw-pairs' });
      gr.style.gridTemplateColumns = 'auto repeat(' + d.grid.cols.length + ', auto)';
      gr.appendChild(h('span', {}));
      d.grid.cols.forEach(function (c) {
        gr.appendChild(h('span', { class: 'cw-head-cell cw-ax1-text' }, d.grid.colName + ' = ' + c));
      });
      p.pairs = d.grid.rows.map(function (r) {
        gr.appendChild(h('span', { class: 'cw-row-label cw-ax0-text' }, d.grid.rowName + ' = ' + r));
        return d.grid.cols.map(function (c) {
          var el = h('span', { class: 'cw-cell cw-pair' },
                     h('span', {}, '(' + r + ', ' + c + ')'), h('span', { class: 'cw-order' }));
          gr.appendChild(el);
          return el;
        });
      });
      stage.appendChild(h('div', { class: 'cw-scroll' }, gr));
    }
    p.state = h('div', { class: 'cw-state' });
    stage.appendChild(p.state);
    if (d.output) {
      p.out = h('pre', { class: 'cw-listing cw-printed', dir: 'ltr', 'aria-live': 'polite' });
      stage.appendChild(h('div', { class: 'cw-muted cw-small', dir: 'ltr' }, d.output));
      stage.appendChild(p.out);
    }
    return p;
  }

  function drawLoop(p, d, st) {
    if (p.items) {
      p.items.forEach(function (c, k) {
        c.classList.toggle('cw-sel', st.ptr === k);
        c.classList.toggle('cw-faded', st.end ? true : (st.ptr !== null && st.ptr !== undefined && k < st.ptr));
      });
      p.ptr.forEach(function (c, k) { c.textContent = st.ptr === k ? '↑ ' + d.seq.var : ''; });
    }
    if (p.trace) {
      p.trace.forEach(function (c, k) {
        var v = st.trace ? st.trace[k] : null;
        c.textContent = v === null || v === undefined ? '' : v;
        c.classList.toggle('cw-on', v !== null && v !== undefined);
        c.classList.toggle('cw-hot', st.traceNew === k);
      });
    }
    if (p.pairs) {
      var order = {};
      (st.visited || []).forEach(function (rc, k) { order[rc[0] + ',' + rc[1]] = k + 1; });
      p.pairs.forEach(function (row, r) {
        row.forEach(function (el, c) {
          var o = order[r + ',' + c];
          el.classList.toggle('cw-visited', !!o);
          el.classList.toggle('cw-sel', !!st.cell && st.cell[0] === r && st.cell[1] === c);
          el.lastChild.textContent = o ? String(o) : '';
        });
      });
    }
    clear(p.state);
    if (st.vars && st.vars.length) {
      p.state.appendChild(h('div', { class: 'cw-vars' }, st.vars.map(function (v) {
        return h('div', { class: 'cw-var' + (v[2] ? ' cw-changed' : '') },
                 h('span', { class: 'cw-var-name' }, v[0]), h('span', { class: 'cw-var-val' }, v[1]));
      })));
    }
    if (st.cond) {
      p.state.appendChild(h('div', { class: 'cw-cond', dir: 'ltr' },
        h('code', {}, st.cond[0]), h('span', { class: 'cw-muted' }, ' → '),
        h('code', {}, st.cond[1]), h('span', { class: 'cw-muted' }, ' → '),
        h('b', { class: st.cond[2] ? 'cw-true' : 'cw-false' }, st.cond[2] ? 'True' : 'False')));
    }
    if (st.dict) {
      var box = h('div', { class: 'cw-dict', dir: 'ltr' },
                  h('div', { class: 'cw-var-name' }, st.dict.name));
      if (!st.dict.rows.length) {
        box.appendChild(h('div', { class: 'cw-dict-empty' }, '{}'));
      } else {
        var t = h('div', { class: 'cw-grid cw-dict-grid' });
        t.style.gridTemplateColumns = 'auto auto';
        t.appendChild(h('span', { class: 'cw-head-cell cw-muted' }, 'key'));
        t.appendChild(h('span', { class: 'cw-head-cell cw-muted' }, 'value'));
        st.dict.rows.forEach(function (kv) {
          var hot = kv[0] === st.dict.changed;
          t.appendChild(cell(kv[0], hot && st.dict.isNew ? 'cw-res cw-new' : ''));
          t.appendChild(cell(kv[1], hot ? 'cw-res cw-new' : ''));
        });
        box.appendChild(t);
      }
      p.state.appendChild(box);
    }
    if (p.out) {
      clear(p.out);
      (st.output || []).forEach(function (line, k, all) {
        p.out.appendChild(h('span', { class: 'cw-line' + (st.outNew && k === all.length - 1 ? ' cw-on' : '') }, line));
      });
      if (!(st.output || []).length) { p.out.appendChild(h('span', { class: 'cw-line cw-comment' }, ' ')); }
    }
  }

  register('loopstate', function (root, d) {
    var parts = null;
    stepper(root, d, function (stage, st) {
      if (!parts) { parts = buildLoop(stage, d); }
      drawLoop(parts, d, st);
    });
  });

  /* 10.0, 10.1 -- names (inside frames) and arrows to the objects they name.
     A fixed layout per example, so nothing jumps between steps. */
  var MEM = { nameX: 14, nameW: 88, objX: 172, cellW: 27, W: 344 };

  function memLayout(sc) {
    var frames = [];
    var fIndex = {};
    var objs = [];
    var oIndex = {};
    sc.steps.forEach(function (st) {
      st.frames.forEach(function (f) {
        var key = f.title || '';
        if (!(key in fIndex)) { fIndex[key] = frames.length; frames.push({ title: f.title, names: [] }); }
        var fr = frames[fIndex[key]];
        f.vars.forEach(function (v) { if (fr.names.indexOf(v[0]) < 0) { fr.names.push(v[0]); } });
      });
      Object.keys(st.objects).forEach(function (k) {
        var o = st.objects[k];
        if (!(k in oIndex)) { oIndex[k] = objs.length; objs.push({ key: k, kind: o.kind, maxLen: 1 }); }
        (o.items || []).forEach(function (it) {   // wide enough for the longest item ever shown
          objs[oIndex[k]].maxLen = Math.max(objs[oIndex[k]].maxLen, String(it).length);
        });
      });
    });
    var y = 26;
    var fpos = {};
    frames.forEach(function (fr) {
      var top = y;
      var head = fr.title ? 20 : 0;
      var rows = {};
      fr.names.forEach(function (nm, k) { rows[nm] = top + head + 17 + 32 * k; });
      var hgt = head + 32 * fr.names.length + 6;
      fpos[fr.title || ''] = { top: top, h: hgt, rows: rows };
      y = top + hgt + 14;
    });
    var yo = 26;
    var opos = {};
    objs.forEach(function (o) {
      opos[o.key] = { top: yo, kind: o.kind, cw: Math.max(MEM.cellW, Math.round(o.maxLen * 7.6 + 11)) };
      yo += o.kind === 'list' ? 50 : 38;
    });
    return { frames: frames, fpos: fpos, opos: opos, H: Math.max(y, yo) + 4,
             titled: frames.some(function (f) { return !!f.title; }) };
  }

  function objCentre(lay, key) {
    var o = lay.opos[key];
    return o.kind === 'list' ? o.top + 29 : o.top + 17;
  }

  function drawMemory(svg, lay, st) {
    while (svg.firstChild) { svg.removeChild(svg.firstChild); }
    var mk = arrowMarker(svg, 'cw-mark-text');
    var mkMoved = arrowMarker(svg, 'cw-mark-sel');
    svg.appendChild(s('text', { x: MEM.nameX - 6, y: 14, class: 'cw-t-muted cw-t-small' },
                      lay.titled ? 'frames' : 'names'));
    svg.appendChild(s('text', { x: MEM.objX, y: 14, class: 'cw-t-muted cw-t-small' }, 'objects'));
    var fresh = st.fresh || [];
    var moved = st.moved || [];
    /* objects first, so arrows end on top of them */
    Object.keys(st.objects).forEach(function (key) {
      var o = st.objects[key];
      var pos = lay.opos[key];
      var g = s('g', { class: fresh.indexOf(key) >= 0 ? 'cw-new' : '' });
      if (o.kind === 'list') {
        o.items.forEach(function (it, j) {
          var cw = pos.cw;
          var x = MEM.objX + cw * j;
          var hot = st.changed && st.changed[0] === key && st.changed[1] === j;
          g.appendChild(s('text', { x: x + (cw - 2) / 2, y: pos.top + 11, 'text-anchor': 'middle',
                                    class: 'cw-t-muted cw-t-small' }, String(j)));
          g.appendChild(s('rect', { x: x, y: pos.top + 15, width: cw - 2, height: 28, rx: 5,
                                    class: 'cw-objcell' + (hot ? ' cw-objcell-hot' : '') +
                                           (fresh.indexOf(key) >= 0 ? ' cw-objcell-new' : '') }));
          g.appendChild(s('text', { x: x + (cw - 2) / 2, y: pos.top + 33, 'text-anchor': 'middle',
                                    class: 'cw-t-obj' }, it));
        });
        if (!o.items.length) {
          g.appendChild(s('rect', { x: MEM.objX, y: pos.top + 15, width: 30, height: 28, rx: 5, class: 'cw-objcell' }));
        }
      } else {
        var w = Math.max(34, String(o.value).length * 8 + 16);
        g.appendChild(s('rect', { x: MEM.objX, y: pos.top + 3, width: w, height: 28, rx: 6,
                                  class: 'cw-objcell' + (fresh.indexOf(key) >= 0 ? ' cw-objcell-new' : '') }));
        g.appendChild(s('text', { x: MEM.objX + w / 2, y: pos.top + 21, 'text-anchor': 'middle',
                                  class: 'cw-t-obj' }, String(o.value)));
      }
      svg.appendChild(g);
    });
    st.frames.forEach(function (f) {
      var fp = lay.fpos[f.title || ''];
      var isFn = !!f.title && f.title !== 'global';
      var g = s('g', { class: (st.newFrame && st.newFrame === f.title) ? 'cw-new' : '' });
      if (f.title) {
        g.appendChild(s('rect', { x: 6, y: fp.top, width: MEM.nameX + MEM.nameW, height: fp.h, rx: 8,
                                  class: 'cw-frame' + (isFn ? ' cw-frame-fn' : '') }));
        g.appendChild(s('text', { x: 14, y: fp.top + 14, class: isFn ? 'cw-t-ax1 cw-t-small' : 'cw-t-muted cw-t-small' },
                        f.title));
      }
      f.vars.forEach(function (v) {
        var yc = fp.rows[v[0]];
        var isMoved = moved.indexOf(v[0]) >= 0 && (!st.movedFrame || st.movedFrame === (f.title || ''));
        var x1 = MEM.nameX + MEM.nameW - 6;
        var x2 = MEM.objX - 3;
        var y2 = objCentre(lay, v[1]);
        g.appendChild(s('path', { d: 'M' + x1 + ',' + yc + ' C' + (x1 + 34) + ',' + yc + ' ' + (x2 - 34) + ',' + y2 +
                                     ' ' + x2 + ',' + y2,
                                  class: 'cw-ref-arrow' + (isMoved ? ' cw-ref-moved' : ''),
                                  'marker-end': isMoved ? mkMoved : mk }));
        g.appendChild(s('rect', { x: MEM.nameX, y: yc - 12, width: MEM.nameW - 6, height: 24, rx: 5,
                                  class: 'cw-namebox' + (isMoved ? ' cw-namebox-moved' : '') }));
        g.appendChild(s('text', { x: MEM.nameX + 7, y: yc + 4, class: 'cw-t-name' }, v[0]));
      });
      svg.appendChild(g);
    });
    svg.setAttribute('aria-label', st.alt || '');
  }

  register('memory', function (root, d) {
    scenarioStepper(root, d, function (sc) {
      var lay = memLayout(sc);
      var svg = null;
      var out = null;
      return function (stage, st) {
        if (!svg) {
          svg = s('svg', { viewBox: '0 0 ' + MEM.W + ' ' + lay.H, class: 'cw-svg cw-memsvg', role: 'img' });
          stage.appendChild(svg);
          if (sc.output) {
            stage.appendChild(h('div', { class: 'cw-muted cw-small', dir: 'ltr' }, sc.output));
            out = h('pre', { class: 'cw-listing cw-printed', dir: 'ltr', 'aria-live': 'polite' });
            stage.appendChild(out);
          }
        }
        drawMemory(svg, lay, st);
        if (out) {
          clear(out);
          (st.output || []).forEach(function (line, k, all) {
            out.appendChild(h('span', { class: 'cw-line' + (st.outNew && k >= all.length - st.outNew ? ' cw-on' : '') }, line));
          });
          if (!(st.output || []).length) { out.appendChild(h('span', { class: 'cw-line' }, ' ')); }
        }
      };
    });
  });

  /* ------------------------------------------------------------------ */
  /* Weeks 10-11                                                         */
  /* ------------------------------------------------------------------ */

  /* A clickable cell: a click (or Enter / space) calls onpick. */
  function pickable(el, onpick) {
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    el.classList.add('cw-clickable');
    el.addEventListener('click', onpick);
    el.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { onpick(); ev.preventDefault(); }
    });
    return el;
  }

  /* A number with dec decimals, trailing zeros dropped (0.50 -> 0.5,
     2.550 -> 2.55, 1.00 -> 1.0), close to how NumPy prints it. */
  function trimFmt(v, dec) {
    var t = fmt(v, dec);
    if (t.indexOf('.') < 0) { return t; }
    t = t.replace(/0+$/, '');
    return t.charAt(t.length - 1) === '.' ? t + '0' : t;
  }

  /* 10.1, 10.2 -- neighbouring pairs: x[:-1], x[1:], x[1:] - x[:-1] and
     (x[:-1] + x[1:]) / 2. data.arrays[i]: name, values, dec, resDec, names
     (optional result names per op, for example {"mid": "t_mid"}). */
  register('pairs', function (root, d) {
    var body = frame(root, d);
    var ai = 0;
    var op = d.start || d.ops[0];
    var k = d.pick === undefined ? 1 : d.pick;

    function opLabel(o, n) {
      if (o === 'lo') { return n + '[:-1]'; }
      if (o === 'hi') { return n + '[1:]'; }
      if (o === 'diff') { return n + '[1:] - ' + n + '[:-1]'; }
      return '(' + n + '[:-1] + ' + n + '[1:]) / 2';
    }

    var controls = h('div', { class: 'cw-expr cw-wrap', dir: 'ltr' });
    var arrGroup = null;
    if (d.arrays.length > 1) {
      arrGroup = toggleGroup(d.arrays.map(function (a, i) {
        return { label: a.name, value: i, code: true };
      }), 'מערך', function (v) { ai = v; update(); });
      controls.appendChild(arrGroup);
    }
    var opGroup = h('div', { class: 'cw-toggle', role: 'group', 'aria-label': 'ביטוי' });
    var opBtns = d.ops.map(function (o) {
      var b = button('', function () { op = o; update(); },
                     { class: 'cw-btn cw-btn-code', dir: 'ltr', 'aria-pressed': 'false' });
      opGroup.appendChild(b);
      return b;
    });
    controls.appendChild(opGroup);
    body.appendChild(controls);
    var chip = h('div', { class: 'cw-line-out' });
    body.appendChild(chip);
    var stage = h('div', { class: 'cw-scroll' });
    body.appendChild(stage);
    var formula = h('pre', { class: 'cw-formula', dir: 'ltr', 'aria-live': 'polite' });
    body.appendChild(formula);
    var facts = h('div', { class: 'cw-facts cw-mono' });
    body.appendChild(facts);

    function update() {
      var a = d.arrays[ai];
      var n = a.values.length;
      var x = a.values;
      var dec = a.dec === undefined ? 2 : a.dec;
      var rdec = a.resDec === undefined ? dec : a.resDec;
      var names = a.names || {};
      if (arrGroup) { arrGroup.pick(ai); }
      opBtns.forEach(function (b, i) {
        b.textContent = opLabel(d.ops[i], a.name);
        b.setAttribute('aria-pressed', String(d.ops[i] === op));
      });
      if (k > n - 2) { k = n - 2; }
      var lo = x.slice(0, n - 1);
      var hi = x.slice(1);
      var res = null;
      if (op === 'diff') { res = lo.map(function (v, i) { return hi[i] - v; }); }
      if (op === 'mid') { res = lo.map(function (v, i) { return (v + hi[i]) / 2; }); }
      var showLo = op !== 'hi';
      var showHi = op !== 'lo';
      var resName = names[op] || opLabel(op, a.name);

      clear(chip);
      chip.appendChild(h('code', { class: 'cw-chip cw-chip-wrap' },
        names[op] ? names[op] + ' = ' + opLabel(op, a.name) : opLabel(op, a.name)));

      clear(stage);
      var grid = h('div', { class: 'cw-grid cw-pr-grid' });
      grid.style.gridTemplateColumns = 'auto repeat(' + n + ', auto)';
      grid.appendChild(h('span', { class: 'cw-row-label cw-muted' }, 'index'));
      for (var j = 0; j < n; j++) {
        grid.appendChild(h('span', { class: 'cw-head-cell cw-muted' }, String(j)));
      }
      /* the array itself */
      grid.appendChild(h('span', { class: 'cw-row-label' }, a.name));
      x.forEach(function (v, j) {
        var cls = '';
        if (op === 'lo' && j === n - 1) { cls = 'cw-drop'; }
        if (op === 'hi' && j === 0) { cls = 'cw-drop'; }
        if (showLo && j === k) { cls += ' cw-ax0-fill cw-pick'; }
        if (showHi && j === k + 1) { cls += ' cw-ax1-fill cw-pick'; }
        grid.appendChild(cell(fmt(v, dec), cls));
      });
      function sliceRow(label, vals, cls, vdec) {
        grid.appendChild(h('span', { class: 'cw-row-label' }, label));
        vals.forEach(function (v, j) {
          var c = cell(vdec === null ? fmt(v, dec) : trimFmt(v, vdec), cls + (j === k ? ' cw-pick' : ''));
          pickable(c, function () { k = j; update(); });
          grid.appendChild(c);
        });
        grid.appendChild(h('span', {}));
      }
      if (showLo) { sliceRow(a.name + '[:-1]', lo, 'cw-ax0-fill', null); }
      if (showHi) { sliceRow(a.name + '[1:]', hi, 'cw-ax1-fill', null); }
      if (res) { sliceRow(resName, res, 'cw-res', rdec); }
      stage.appendChild(grid);

      clear(formula);
      var nm = a.name;
      var lines;
      if (op === 'lo') {
        lines = [nm + '[:-1][' + k + '] = ' + nm + '[' + k + '] = ' + fmt(x[k], dec)];
      } else if (op === 'hi') {
        lines = [nm + '[1:][' + k + '] = ' + nm + '[' + (k + 1) + '] = ' + fmt(x[k + 1], dec)];
      } else {
        var left = (names[op] || '(' + opLabel(op, nm) + ')') + '[' + k + '] = ';
        var pad = new Array(left.length - 1).join(' ') + '= ';
        if (op === 'diff') {
          lines = [left + nm + '[' + (k + 1) + '] - ' + nm + '[' + k + ']',
                   pad + fmt(x[k + 1], dec) + ' - ' + fmt(x[k], dec),
                   pad + trimFmt(res[k], rdec)];
        } else {
          lines = [left + '(' + nm + '[' + k + '] + ' + nm + '[' + (k + 1) + ']) / 2',
                   pad + '(' + fmt(x[k], dec) + ' + ' + fmt(x[k + 1], dec) + ') / 2',
                   pad + trimFmt(res[k], rdec)];
        }
      }
      append(formula, lines.join('\n'));

      clear(facts);
      facts.appendChild(h('span', {}, 'len(' + nm + ') → ', h('b', {}, String(n))));
      facts.appendChild(h('span', {}, 'len(' + (names[op] || opLabel(op, nm)) + ') → ',
                          h('b', {}, String(n - 1))));
    }
    update();
  });

  /* 10.2 -- accumulation: the trapezoids of F_mid * dt and their running
     sum, or (the bug) one slice of F * dt per reading. All numbers come in
     data, computed in Python; this only draws them. */
  var ACC = { W: 440, H: 225, L: 46, R: 14, T: 14, B: 40 };
  register('accumulate', function (root, d) {
    scenarioStepper(root, d, function (sc) {
      var svg = null;
      var rowCells = [];
      var formula = null;
      var total = null;
      var X = function (v) {
        return ACC.L + (v - d.xMin) / (d.xMax - d.xMin) * (ACC.W - ACC.L - ACC.R);
      };
      var Y = function (v) { return ACC.H - ACC.B - v / d.yMax * (ACC.H - ACC.T - ACC.B); };
      function build(stage) {
        svg = s('svg', { viewBox: '0 0 ' + ACC.W + ' ' + ACC.H, class: 'cw-svg cw-acc-svg',
                         role: 'img', 'aria-label': d.yLabel + ' / ' + d.xLabel });
        stage.appendChild(svg);
        var row = h('div', { class: 'cw-scroll' });
        var grid = h('div', { class: 'cw-grid' });
        grid.style.gridTemplateColumns = 'auto repeat(' + sc.row.length + ', auto)';
        grid.appendChild(h('span', { class: 'cw-row-label' }, sc.rowName));
        sc.row.forEach(function (v) {
          var c = cell(v);
          rowCells.push(c);
          grid.appendChild(c);
        });
        row.appendChild(grid);
        stage.appendChild(row);
        formula = h('pre', { class: 'cw-formula', dir: 'ltr', 'aria-live': 'polite' });
        stage.appendChild(formula);
        total = h('div', { class: 'cw-facts cw-mono' });
        stage.appendChild(total);
      }
      function draw(st) {
        while (svg.firstChild) { svg.removeChild(svg.firstChild); }
        var x0 = ACC.L;
        var y0 = ACC.H - ACC.B;
        svg.appendChild(s('line', { x1: x0, y1: y0, x2: ACC.W - ACC.R, y2: y0, class: 'cw-axisline' }));
        svg.appendChild(s('line', { x1: x0, y1: y0, x2: x0, y2: ACC.T, class: 'cw-axisline' }));
        d.yTicks.forEach(function (v) {
          svg.appendChild(s('line', { x1: x0 - 4, y1: Y(v), x2: x0, y2: Y(v), class: 'cw-tick' }));
          svg.appendChild(s('text', { x: x0 - 7, y: Y(v) + 4, 'text-anchor': 'end',
                                      class: 'cw-t-muted cw-t-small' }, String(v)));
        });
        d.xTicks.forEach(function (v) {
          svg.appendChild(s('line', { x1: X(v), y1: y0, x2: X(v), y2: y0 + 4, class: 'cw-tick' }));
          svg.appendChild(s('text', { x: X(v), y: y0 + 16, 'text-anchor': 'middle',
                                      class: 'cw-t-muted cw-t-small' }, String(v)));
        });
        svg.appendChild(s('text', { x: (ACC.L + ACC.W - ACC.R) / 2, y: ACC.H - 6, 'text-anchor': 'middle',
                                    class: 'cw-t-muted' }, d.xLabel));
        svg.appendChild(s('text', { x: 12, y: (ACC.T + y0) / 2, 'text-anchor': 'middle',
                                    transform: 'rotate(-90 12 ' + (ACC.T + y0) / 2 + ')',
                                    class: 'cw-t-muted' }, d.yLabel));
        var t = d.t;
        var F = d.values;
        var n = t.length;
        var i;
        if (sc.mode === 'trap') {
          for (i = 0; i <= st.k && i < n - 1; i++) {
            var pts = [X(t[i]) + ',' + y0, X(t[i]) + ',' + Y(F[i]),
                       X(t[i + 1]) + ',' + Y(F[i + 1]), X(t[i + 1]) + ',' + y0].join(' ');
            svg.appendChild(s('polygon', { points: pts,
              class: 'cw-acc-trap' + (i === st.k && !st.final ? '' : ' cw-acc-old') }));
          }
          if (st.k >= 0 && !st.final) {
            var m = (F[st.k] + F[st.k + 1]) / 2;
            svg.appendChild(s('line', { x1: X(t[st.k]), y1: Y(m), x2: X(t[st.k + 1]), y2: Y(m),
                                        class: 'cw-acc-mid' }));
            svg.appendChild(s('text', { x: (X(t[st.k]) + X(t[st.k + 1])) / 2, y: Y(m) - 5,
                                        'text-anchor': 'middle', class: 'cw-t-res cw-t-small' },
                              sc.midLabel || 'F_mid'));
          }
        } else {
          var w = d.dtPlot;
          for (i = 0; i <= st.k && i < n; i++) {
            svg.appendChild(s('rect', { x: X(t[i]), y: Y(F[i]), width: X(t[i] + w) - X(t[i]),
                                        height: y0 - Y(F[i]),
                                        class: i === n - 1 ? 'cw-acc-bad' : 'cw-acc-rect' }));
          }
          svg.appendChild(s('line', { x1: X(t[n - 1]), y1: ACC.T, x2: X(t[n - 1]), y2: y0,
                                      class: 'cw-acc-last' }));
          if (st.k === n - 1 && sc.badLabel) {
            var lab = s('text', { x: X(t[n - 1] + w / 2), y: Y(F[n - 1] / 2) - 4,
                                  'text-anchor': 'middle', class: 'cw-t-bad cw-t-heb' });
            sc.badLabel.split('\n').forEach(function (part, q) {
              lab.appendChild(s('tspan', { x: X(t[n - 1] + w / 2), dy: q ? '1.25em' : '0' }, part));
            });
            svg.appendChild(lab);
          }
        }
        var line = t.map(function (v, j) { return X(v) + ',' + Y(F[j]); }).join(' ');
        svg.appendChild(s('polyline', { points: line, class: 'cw-acc-line' }));
        t.forEach(function (v, j) {
          svg.appendChild(s('circle', { cx: X(v), cy: Y(F[j]), r: 4, class: 'cw-acc-pt' }));
          svg.appendChild(s('text', { x: X(v) - 6, y: Y(F[j]) - 8, 'text-anchor': 'end',
                                      class: 'cw-t-obj cw-t-small' }, d.valueLabels[j]));
        });
      }
      return function (stage, st) {
        if (!svg) { build(stage); }
        draw(st);
        rowCells.forEach(function (c, j) {
          var on = j <= st.k;
          c.textContent = on ? sc.row[j] : '';
          c.classList.toggle('cw-res', on && sc.mode === 'trap');
          c.classList.toggle('cw-bad-cell', on && sc.mode !== 'trap' && j === sc.row.length - 1);
          c.classList.toggle('cw-pick', j === st.k && !st.final);
        });
        clear(formula);
        append(formula, (st.formula || []).join('\n') || ' ');
        clear(total);
        if (st.total) {
          total.appendChild(h('span', {}, st.total[0] + ' → ', h('b', {}, st.total[1])));
        }
      };
    });
  });

  /* A small DataFrame as a grid: index labels on the left, column names on
     top. Returns the grid and its cells (cells[row][col]), index labels and
     column heads, for the widget to colour. */
  function dfGrid(columns, index, rows, extraHeads) {
    var grid = h('div', { class: 'cw-grid cw-df' });
    var ncol = columns.length + (extraHeads ? extraHeads.length : 0);
    grid.style.gridTemplateColumns = 'auto repeat(' + ncol + ', auto)';
    grid.appendChild(h('span', {}));
    var heads = columns.concat(extraHeads || []).map(function (c) {
      var el = h('span', { class: 'cw-head-cell cw-df-head' }, c);
      grid.appendChild(el);
      return el;
    });
    var idx = [];
    var cells = rows.map(function (r, i) {
      var il = h('span', { class: 'cw-row-label cw-df-idx' }, String(index[i]));
      idx.push(il);
      grid.appendChild(il);
      return r.map(function (v) {
        var c = cell(String(v));
        grid.appendChild(c);
        return c;
      });
    });
    return { grid: grid, cells: cells, idx: idx, heads: heads };
  }

  /* 11.2, 11.4 -- what df[...], df.iloc[...] and df.loc[...] select:
     data.exprs[k]: code, rows, cols (positions), type, shape, out (print). */
  register('dfselect', function (root, d) {
    var body = frame(root, d);
    var pick = d.start || 0;
    var chips = h('div', { class: 'cw-chips', role: 'group', 'aria-label': 'ביטויים' });
    var btns = d.exprs.map(function (e, k) {
      var b = codeButton(e.code, function () { pick = k; update(); });
      b.setAttribute('aria-pressed', 'false');
      chips.appendChild(b);
      return b;
    });
    body.appendChild(chips);
    if (d.tableNote) { body.appendChild(h('div', { class: 'cw-muted cw-small', dir: 'rtl' }, rich(d.tableNote))); }
    var g = dfGrid(d.columns, d.index, d.rows);
    body.appendChild(h('div', { class: 'cw-scroll' }, g.grid));
    var out = h('div', { class: 'cw-out', 'aria-live': 'polite' });
    body.appendChild(out);
    function update() {
      var e = d.exprs[pick];
      btns.forEach(function (b, k) { b.setAttribute('aria-pressed', String(k === pick)); });
      g.cells.forEach(function (row, i) {
        row.forEach(function (c, j) {
          var on = e.rows.indexOf(i) >= 0 && e.cols.indexOf(j) >= 0;
          c.classList.toggle('cw-sel', on);
          c.classList.toggle('cw-faded', !on);
        });
        g.idx[i].classList.toggle('cw-sel-text', e.rows.indexOf(i) >= 0);
      });
      g.heads.forEach(function (hd, j) { hd.classList.toggle('cw-sel-text', e.cols.indexOf(j) >= 0); });
      clear(out);
      out.appendChild(h('div', { class: 'cw-facts cw-mono' },
        h('span', {}, 'type → ', h('b', {}, e.type)),
        h('span', {}, '.shape → ', h('b', {}, e.shape))));
      if (e.note) { out.appendChild(h('div', { class: 'cw-note', dir: 'rtl' }, rich(e.note))); }
      out.appendChild(h('div', { class: 'cw-muted cw-mono cw-small', dir: 'ltr' }, 'print(' + e.code + ')'));
      out.appendChild(h('pre', { class: 'cw-listing', dir: 'ltr' }, e.out.join('\n')));
    }
    update();
  });

  /* 11.4 -- filtering rows with one or two conditions: df[mask].
     data.conds[0..1]: col (position), name, ops, min, max, step, value, dec */
  register('dfmask', function (root, d) {
    var body = frame(root, d);
    var c1 = { op: d.conds[0].ops[0], v: d.conds[0].value };
    var c2 = { op: d.conds[1].ops[0], v: d.conds[1].value };
    var join = d.join || '';
    function condControls(spec, state) {
      var opG = toggleGroup(spec.ops.map(function (o) { return { label: o, value: o, code: true }; }),
                            'השוואה', function (v) { state.op = v; update(); });
      var val = h('span', { class: 'cw-code' });
      var range = h('input', { type: 'range', class: 'cw-range', min: spec.min, max: spec.max,
                               step: spec.step, value: state.v, 'aria-label': spec.name,
                               oninput: function () { state.v = Number(range.value); update(); } });
      opG.pick(state.op);
      return { el: h('div', { class: 'cw-expr cw-wrap', dir: 'ltr' },
                     h('span', { class: 'cw-code' }, d.name + '["' + spec.name + '"]'), opG,
                     h('label', { class: 'cw-slider' }, val, range)),
               val: val, range: range, opG: opG };
    }
    var k1 = condControls(d.conds[0], c1);
    var joinG = toggleGroup([{ label: 'תנאי אחד', value: '' },
                             { label: '&', value: '&', code: true },
                             { label: '|', value: '|', code: true }],
                            'חיבור', function (v) { join = v; update(); });
    var k2 = condControls(d.conds[1], c2);
    body.appendChild(k1.el);
    body.appendChild(h('div', { class: 'cw-expr cw-wrap' }, joinG));
    body.appendChild(k2.el);
    var chip = h('div', { class: 'cw-line-out' });
    body.appendChild(chip);
    var tableBox = h('div', { class: 'cw-scroll' });
    body.appendChild(tableBox);
    var out = h('div', { class: 'cw-out', 'aria-live': 'polite' });
    body.appendChild(out);

    function test(spec, state, row) {
      var x = row[spec.col];
      var v = state.v;
      switch (state.op) {
        case '==': return x === v;
        case '!=': return x !== v;
        case '>': return x > v;
        case '>=': return x >= v;
        case '<': return x < v;
        default: return x <= v;
      }
    }
    function fmtv(spec, v) { return fmt(v, spec.dec || 0); }
    function condText(spec, state) {
      return d.name + '["' + spec.name + '"] ' + state.op + ' ' + fmtv(spec, state.v);
    }
    function update() {
      k1.val.textContent = fmtv(d.conds[0], c1.v);
      k2.val.textContent = fmtv(d.conds[1], c2.v);
      joinG.pick(join);
      k2.el.classList.toggle('cw-off', !join);
      k2.range.disabled = !join;
      var code = join ? d.name + '[(' + condText(d.conds[0], c1) + ') ' + join + ' (' +
                        condText(d.conds[1], c2) + ')]'
                      : d.name + '[' + condText(d.conds[0], c1) + ']';
      clear(chip);
      chip.appendChild(h('code', { class: 'cw-chip cw-chip-wrap' }, code));
      /* short heads (the column names are in the controls above), so the
         mask column fits on a phone */
      var extra = [c1.op + ' ' + fmtv(d.conds[0], c1.v)];
      if (join) { extra.push(c2.op + ' ' + fmtv(d.conds[1], c2.v), 'mask'); }
      var shown = d.rows.map(function (r, i) { return d.shown[i]; });
      var g = dfGrid(d.columns, d.index, shown, extra);
      var kept = [];
      d.rows.forEach(function (r, i) {
        var a = test(d.conds[0], c1, r);
        var b = test(d.conds[1], c2, r);
        var m = !join ? a : join === '&' ? a && b : a || b;
        var flags = join ? [a, b, m] : [a];
        flags.forEach(function (f, q) {
          var c = cell(f ? 'True' : 'False', 'cw-flagcell' + (f ? ' cw-true-cell' : ''));
          if (q === flags.length - 1) { c.classList.add('cw-maskcell'); }
          g.grid.insertBefore(c, g.idx[i + 1] || null);
        });
        g.cells[i].forEach(function (c) {
          c.classList.toggle('cw-sel', m);
          c.classList.toggle('cw-faded', !m);
        });
        g.idx[i].classList.toggle('cw-sel-text', m);
        if (m) { kept.push(i); }
      });
      clear(tableBox);
      tableBox.appendChild(g.grid);
      clear(out);
      out.appendChild(h('div', { class: 'cw-facts cw-mono' },
        h('span', {}, 'len(' + code + ') → ', h('b', {}, String(kept.length)))));
      if (!kept.length) {
        out.appendChild(h('div', { class: 'cw-note', dir: 'rtl' }, rich(d.emptyNote || '')));
        return;
      }
      var res = dfGrid(d.columns, kept.map(function (i) { return d.index[i]; }),
                       kept.map(function (i) { return d.shown[i]; }));
      res.cells.forEach(function (row) { row.forEach(function (c) { c.classList.add('cw-res'); }); });
      out.appendChild(h('div', { class: 'cw-scroll' }, res.grid));
      out.appendChild(h('div', { class: 'cw-note', dir: 'rtl' },
        rich((d.keptNote || '').replace('{first}', String(d.index[kept[0]])))));
    }
    update();
  });

  /* 11.5 -- groupby step by step: mark the groups, split, apply, combine.
     data.ops[k]: name, formulas (one per group), results, printed. */
  register('groupby', function (root, d) {
    var opi = 0;
    var lastStage = null;
    var lastStep = null;
    var body = frame(root, d, d.hint);
    var opG = toggleGroup(d.ops.map(function (o, k) { return { label: '.' + o.name + '()', value: k, code: true }; }),
                          'פעולה', function (v) { opi = v; if (lastStage) { render(lastStage, lastStep); } });
    body.appendChild(h('div', { class: 'cw-expr cw-wrap', dir: 'ltr' },
      h('span', { class: 'cw-muted cw-small', dir: 'rtl' }, d.opLabel || 'הפעולה:'), opG));
    opG.pick(0);
    var holder = h('div', {});
    body.appendChild(holder);
    function groupClass(gi) { return gi === 0 ? 'cw-ax0-fill' : 'cw-ax1-fill'; }
    var listingLines = null;
    function render(stage, st) {
      lastStage = stage;
      lastStep = st;
      clear(stage);
      var op = d.ops[opi];
      if (listingLines) {
        listingLines.forEach(function (el, k) { el.textContent = d.code[k].replace('{op}', op.name); });
      }
      if (st.phase === 'mark') {
        var g = dfGrid([d.key, d.val], d.index, d.keys.map(function (kv, i) { return [kv, d.vals[i]]; }));
        g.cells.forEach(function (row, i) {
          var gi = d.groupOf[i];
          row.forEach(function (c) { c.classList.add(groupClass(gi)); });
        });
        stage.appendChild(h('div', { class: 'cw-scroll' }, g.grid));
        return;
      }
      var blocks = h('div', { class: 'cw-blocks' });
      d.groups.forEach(function (grp, gi) {
        var b = h('div', { class: 'cw-block' });
        b.appendChild(h('div', { class: 'cw-block-title' }, d.key + ' = ' + grp.key));
        var g2 = dfGrid([d.key, d.val], grp.rows.map(function (i) { return d.index[i]; }),
                        grp.rows.map(function (i) { return [d.keys[i], d.vals[i]]; }));
        g2.cells.forEach(function (row) { row.forEach(function (c) { c.classList.add(groupClass(gi)); }); });
        b.appendChild(g2.grid);
        if (st.phase === 'apply' || st.phase === 'combine') {
          b.appendChild(h('pre', { class: 'cw-formula', dir: 'ltr' }, op.formulas[gi]));
        }
        blocks.appendChild(b);
      });
      if (st.phase === 'combine') {
        var r = h('div', { class: 'cw-block' });
        r.appendChild(h('div', { class: 'cw-block-title' }, 'Series'));
        var rg = dfGrid([d.val], d.groups.map(function (grp) { return grp.key; }),
                        op.results.map(function (v) { return [v]; }));
        rg.cells.forEach(function (row) { row.forEach(function (c) { c.classList.add('cw-res'); }); });
        r.appendChild(rg.grid);
        blocks.appendChild(r);
      }
      stage.appendChild(blocks);
      if (st.phase === 'combine') {
        stage.appendChild(h('div', { class: 'cw-muted cw-mono cw-small', dir: 'ltr' }, d.printLabel || 'print(result)'));
        stage.appendChild(h('pre', { class: 'cw-listing', dir: 'ltr' }, op.printed.join('\n')));
      }
    }
    var shown = { code: d.code.map(function (l) { return l.replace('{op}', d.ops[0].name); }),
                  steps: d.steps };
    var started = false;
    stepperIn(holder, shown, function (stage, st) {
      if (!started) {
        started = true;
        listingLines = Array.prototype.slice.call(holder.querySelectorAll('.cw-listing .cw-line'));
      }
      render(stage, st);
    });
  });

  /* 10.1, 10.2 -- what axis means in a reduction, in np.diff and in
     np.cumsum: the axis the operation runs along. A reduction removes it,
     np.diff shortens it by one, np.cumsum keeps it. data.values: a small
     2-D array of ints (run, time); data.ops: keys of OPS_AX below. */
  var OPS_AX = {
    max: { kind: 'reduce', expr: function (n, a) { return n + '.max(axis=' + a + ')'; } },
    argmax: { kind: 'reduce', expr: function (n, a) { return n + '.argmax(axis=' + a + ')'; } },
    sum: { kind: 'reduce', expr: function (n, a) { return n + '.sum(axis=' + a + ')'; } },
    diff: { kind: 'diff', expr: function (n, a) { return 'np.diff(' + n + ', axis=' + a + ')'; } },
    cumsum: { kind: 'cumsum', expr: function (n, a) { return 'np.cumsum(' + n + ', axis=' + a + ')'; } }
  };
  register('axisops', function (root, d) {
    var body = frame(root, d);
    var V = d.values;
    var R = V.length;
    var C = V[0].length;
    var nm = d.name;
    var op = d.start || d.ops[0];
    var axis = d.axis === undefined ? 1 : d.axis;
    var pick = [0, 0];
    var opG = toggleGroup(d.ops.map(function (o) {
      return { label: OPS_AX[o].expr(nm, '…'), value: o, code: true };
    }), 'פעולה', function (v) { op = v; pick = [0, 0]; update(); });
    var axG = toggleGroup([{ label: 'axis=0', value: 0, code: true },
                           { label: 'axis=1', value: 1, code: true }],
                          'ציר', function (v) { axis = v; pick = [0, 0]; update(); });
    body.appendChild(h('div', { class: 'cw-expr cw-wrap', dir: 'ltr' }, opG));
    body.appendChild(h('div', { class: 'cw-expr cw-wrap', dir: 'ltr' }, axG));
    var chip = h('div', { class: 'cw-line-out' });
    body.appendChild(chip);
    var shapeBox = h('div', { class: 'cw-shp-box', dir: 'ltr' });
    body.appendChild(shapeBox);
    var stage = h('div', { class: 'cw-scroll' });
    body.appendChild(stage);
    var rule = h('div', { class: 'cw-note', dir: 'rtl', 'aria-live': 'polite' });
    body.appendChild(rule);
    var formula = h('pre', { class: 'cw-formula', dir: 'ltr', 'aria-live': 'polite' });
    body.appendChild(formula);

    function compute() {
      var k = OPS_AX[op].kind;
      var i, j, out = [];
      if (k === 'reduce') {
        var lines = axis === 1 ? V.map(function (r) { return r.slice(); })
                               : V[0].map(function (x, c) { return V.map(function (r) { return r[c]; }); });
        out = lines.map(function (L) {
          if (op === 'sum') { return L.reduce(function (s, x) { return s + x; }, 0); }
          var m = Math.max.apply(null, L);
          return op === 'max' ? m : L.indexOf(m);
        });
        return { kind: k, values: out, shape: [axis === 1 ? R : C] };
      }
      if (k === 'diff') {
        if (axis === 1) {
          for (i = 0; i < R; i++) {
            out.push([]);
            for (j = 0; j < C - 1; j++) { out[i].push(V[i][j + 1] - V[i][j]); }
          }
          return { kind: k, values: out, shape: [R, C - 1] };
        }
        for (i = 0; i < R - 1; i++) {
          out.push([]);
          for (j = 0; j < C; j++) { out[i].push(V[i + 1][j] - V[i][j]); }
        }
        return { kind: k, values: out, shape: [R - 1, C] };
      }
      for (i = 0; i < R; i++) {
        out.push([]);
        for (j = 0; j < C; j++) {
          var prev = axis === 1 ? (j > 0 ? out[i][j - 1] : 0) : (i > 0 ? out[i - 1][j] : 0);
          out[i].push(prev + V[i][j]);
        }
      }
      return { kind: k, values: out, shape: [R, C] };
    }

    /* the input cells one result cell comes from */
    function sources(res, p) {
      var src = [];
      var i, j;
      if (res.kind === 'reduce') {
        for (i = 0; i < (axis === 1 ? C : R); i++) {
          src.push(axis === 1 ? [p[0], i] : [i, p[0]]);
        }
      } else if (res.kind === 'diff') {
        src = axis === 1 ? [[p[0], p[1]], [p[0], p[1] + 1]] : [[p[0], p[1]], [p[0] + 1, p[1]]];
      } else {
        for (i = 0; i <= (axis === 1 ? p[1] : p[0]); i++) {
          src.push(axis === 1 ? [p[0], i] : [i, p[1]]);
        }
      }
      return src;
    }

    function formulaFor(res, p) {
      var src = sources(res, p);
      var vals = src.map(function (s) { return V[s[0]][s[1]]; });
      var names = src.map(function (s) { return nm + '[' + s[0] + ', ' + s[1] + ']'; });
      if (res.kind === 'reduce') {
        var r = res.values[p[0]];
        if (op === 'sum') { return vals.join(' + ') + ' = ' + r; }
        if (op === 'max') { return 'max(' + vals.join(', ') + ') = ' + r; }
        return 'max(' + vals.join(', ') + ') = ' + vals[r] + ', at index ' + r;
      }
      if (res.kind === 'diff') {
        return names[1] + ' - ' + names[0] + ' = ' + vals[1] + ' - ' + vals[0] + ' = ' +
               res.values[p[0]][p[1]];
      }
      return vals.join(' + ') + ' = ' + res.values[p[0]][p[1]];
    }

    function update() {
      var res = compute();
      opG.pick(op);
      axG.pick(axis);
      clear(chip);
      chip.appendChild(h('code', { class: 'cw-chip cw-chip-wrap' }, OPS_AX[op].expr(nm, axis)));
      /* the mnemonic: axis=k is place k in the shape (and in y[i, j]) */
      var names = d.axisNames || ['axis 0', 'axis 1'];
      function slot(size, k, on, gone, withAxis) {
        return h('span', { class: 'cw-shp-slot cw-shp-ax' + k + (on ? ' cw-shp-on' : '') +
                                  (gone ? ' cw-shp-gone' : '') },
                 h('b', {}, String(size)),
                 withAxis ? h('span', { class: 'cw-shp-lab' }, 'axis ' + k) : null,
                 h('span', { class: 'cw-shp-lab' }, names[k]));
      }
      function shapeOf(slots, single) {
        var parts = ['('];
        slots.forEach(function (sl, q) { if (q) { parts.push(','); } parts.push(sl); });
        if (single) { parts.push(','); }
        parts.push(')');
        return h('span', { class: 'cw-shp' }, parts);
      }
      var sizes = [R, C];
      var inShape = shapeOf([slot(R, 0, axis === 0, false, true), slot(C, 1, axis === 1, false, true)]);
      var outShape;
      if (res.kind === 'reduce') {
        var keep = 1 - axis;
        outShape = shapeOf([slot(sizes[keep], keep, false, false, false)], true);
      } else {
        outShape = shapeOf([0, 1].map(function (k) {
          return slot(res.shape[k], k, k === axis, false, false);
        }));
      }
      clear(shapeBox);
      shapeBox.appendChild(h('span', { class: 'cw-shp-name' }, nm + '.shape'));
      shapeBox.appendChild(inShape);
      shapeBox.appendChild(h('span', { class: 'cw-shp-arrow' }, '→'));
      shapeBox.appendChild(outShape);
      shapeBox.appendChild(h('span', { class: 'cw-shp-what', dir: 'rtl' },
        res.kind === 'reduce' ? 'הציר ' + axis + ' נעלם' :
        res.kind === 'diff' ? 'הציר ' + axis + ' מתקצר באחד' : 'הצורה לא משתנה'));
      var src = sources(res, pick);
      function isSrc(i, j) { return src.some(function (s) { return s[0] === i && s[1] === j; }); }

      clear(stage);
      /* the input, with the direction of the operation */
      var g = h('div', { class: 'cw-grid cw-axis-grid' });
      var reduce1 = res.kind === 'reduce' && axis === 1;
      g.style.gridTemplateColumns = 'auto repeat(' + C + ', auto)' + (reduce1 ? ' auto' : '');
      g.appendChild(h('span', { class: 'cw-row-label cw-muted' }, nm));
      d.colLabels.forEach(function (l) { g.appendChild(h('span', { class: 'cw-head-cell cw-ax1-text' }, l)); });
      if (reduce1) { g.appendChild(h('span', { class: 'cw-head-cell cw-res-text' }, op)); }
      V.forEach(function (row, i) {
        g.appendChild(h('span', { class: 'cw-row-label cw-ax0-text' }, d.rowLabels[i]));
        row.forEach(function (v, j) {
          var cls = axis === 0 ? 'cw-ax0-fill' : 'cw-ax1-fill';
          g.appendChild(cell(String(v), cls + (isSrc(i, j) ? ' cw-pick' : '')));
        });
        if (reduce1) {
          var c = cell(String(res.values[i]), 'cw-res' + (pick[0] === i ? ' cw-pick' : ''));
          pickable(c, function () { pick = [i, 0]; update(); });
          g.appendChild(c);
        }
      });
      if (res.kind === 'reduce' && axis === 0) {
        g.appendChild(h('span', { class: 'cw-row-label cw-res-text' }, op));
        res.values.forEach(function (v, j) {
          var c = cell(String(v), 'cw-res' + (pick[0] === j ? ' cw-pick' : ''));
          pickable(c, function () { pick = [j, 0]; update(); });
          g.appendChild(c);
        });
      }
      stage.appendChild(h('div', { class: 'cw-axis-top' },
        h('span', { class: 'cw-ax0-text' + (axis === 0 ? ' cw-shp-bold' : '') },
          (d.rowAxis || 'axis 0') + ' ↓'),
        '    ',
        h('span', { class: 'cw-ax1-text' + (axis === 1 ? ' cw-shp-bold' : '') },
          (d.colAxis || 'axis 1') + ' →')));
      stage.appendChild(h('div', {}, g));
      if (res.kind !== 'reduce') {
        var rr = res.shape[0];
        var cc = res.shape[1];
        var g2 = h('div', { class: 'cw-grid cw-axis-grid cw-ax-res' });
        g2.style.gridTemplateColumns = 'auto repeat(' + cc + ', auto)';
        g2.appendChild(h('span', { class: 'cw-row-label cw-res-text' }, 'result'));
        for (var j2 = 0; j2 < cc; j2++) {
          var lab = res.kind === 'diff' && axis === 1 ? (j2 + 1) + '−' + j2 : d.colLabels[j2];
          g2.appendChild(h('span', { class: 'cw-head-cell cw-res-text' }, lab));
        }
        res.values.forEach(function (row, i) {
          var rl = res.kind === 'diff' && axis === 0 ? 'row ' + (i + 1) + '−' + i : d.rowLabels[i];
          g2.appendChild(h('span', { class: 'cw-row-label cw-res-text' }, rl));
          row.forEach(function (v, j) {
            var c = cell(String(v), 'cw-res' + (pick[0] === i && pick[1] === j ? ' cw-pick' : ''));
            pickable(c, function () { pick = [i, j]; update(); });
            g2.appendChild(c);
          });
        });
        stage.appendChild(h('div', {}, g2));
      }
      clear(rule);
      var note = (d.notes && d.notes[op] && d.notes[op][axis]) || '';
      append(rule, rich(note));
      clear(formula);
      append(formula, formulaFor(res, pick));
    }
    update();
  });

  /* Random practice question (page "תרגול חוזר: שאלות אקראיות").
   * The questions are in _static/question_bank/ (index.json and one file per
   * topic, loaded when first needed), built from the course pages and the
   * tutorials by a separate tool: every value in them was printed by running the
   * code. A question carries its id, topic and content, and three opaque keys:
   * g (the idea it practises), s (its situation) and k (its kinds of parts),
   * used only to vary the draw: a new question differs from the last five in all
   * three when the topic allows, and the constraints are relaxed in that order
   * (k, s, g) when it does not. The history is kept in memory only.
   * Layout: a toolbar (the topic list and "שאלה חדשה" on the right, the clock on
   * the left), then the question: the introduction (with a figure and formulas
   * when the long introduction is used), the numbered code and one or two parts.
   * Each part has a place for the student's answer: options to mark, a box for
   * the printed output, the bug's line and the fix, the missing lines, or the
   * code to write.
   * "סיימתי" stops the clock and checks the answers. An option, an output or a
   * line number is right or wrong; code is "זהה" when it is ours up to spaces
   * and quotes, otherwise "להשוואה" (another way of writing it can be right
   * too). Then the solutions, the links to where the material is taught and a
   * second "שאלה חדשה" open. Each question has a link (#q-<topic>-<id>). No
   * answer is kept or sent; difficulty is not shown and does not steer the draw.
   * data-cfs: {"title", "bank": "question_bank/index.json",
   *            "usage": {"intro": "...", "items": ["...", ...]}}: the explanation,
   *            behind an "אופן השימוש" toggle under the title (closed at first) */
  var SCRIPT_BASE = (function () {
    var el = document.currentScript;
    if (!el || !el.src) {
      var all = document.querySelectorAll('script[src*="cfs-widgets.js"]');
      el = all.length ? all[all.length - 1] : null;
    }
    return el && el.src ? el.src.replace(/[^/]*$/, '') : '_static/';
  })();
  var SITE_ROOT = SCRIPT_BASE.replace(/_static\/$/, '');

  function store(key, value) {
    try {
      if (value === undefined) { return global.localStorage.getItem('cfs-qgen-' + key); }
      global.localStorage.setItem('cfs-qgen-' + key, value);
    } catch (e) { /* storage off (private mode, embedded view): the defaults hold */ }
    return null;
  }

  function mmss(sec) {
    var a = Math.abs(Math.round(sec));
    var m = Math.floor(a / 60);
    var s2 = a % 60;
    return m + ':' + (s2 < 10 ? '0' : '') + s2;
  }

  /* Formulas ($...$ in the introductions) are typeset with MathJax, from the
     address the other pages use, loaded when this page has none. */
  var mathjax = null;
  function typeset(el) {
    if (!el.querySelector('.cw-qg-math')) { return; }
    if (!mathjax) {
      mathjax = new Promise(function (resolve, reject) {
        var MJ = global.MathJax;
        if (MJ && MJ.typesetPromise) { resolve(MJ); return; }
        if (MJ && MJ.startup && MJ.startup.promise) {
          MJ.startup.promise.then(function () { resolve(global.MathJax); }, reject);
          return;
        }
        global.MathJax = { tex: { inlineMath: [['\\(', '\\)']] }, startup: { typeset: false } };
        var sc = document.createElement('script');
        sc.src = 'https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-mml-chtml.js';
        sc.async = true;
        sc.onload = function () {
          global.MathJax.startup.promise.then(function () { resolve(global.MathJax); }, reject);
        };
        sc.onerror = reject;
        document.head.appendChild(sc);
      });
    }
    mathjax.then(function (MJ) { return MJ.typesetPromise([el]); })
      .catch(function () { /* offline: the formula stays as text */ });
  }

  /* Hebrew text with `code` spans and $formulas$ (each an LTR island). */
  function richMath(text) {
    var out = [];
    rich(text).forEach(function (part) {
      if (typeof part !== 'string') { out.push(part); return; }
      part.split(/\$([^$]+)\$/).forEach(function (bit, i) {
        out.push(i % 2 ? h('span', { class: 'cw-qg-math', dir: 'ltr' }, '\\(' + bit + '\\)') : bit);
      });
    });
    return out;
  }

  /* graph-svg:start
     A small SVG of a figure as the question builder recorded it from matplotlib:
     for each axes its place in the subplot grid, limits, ticks, scales, labels and
     title, and its lines, markers, scatter points, bars (hist) and error bars,
     with the horizontal lines (axhline) and the legend. Drawn in the page's colours. */
  var GRAPH_COLORS = ['var(--cw-ax0)', 'var(--cw-ax1)', 'var(--cw-res)', 'var(--cw-sel)'];
  var graphUid = 0;
  function graphTick(v) {
    var a = Math.abs(v);
    if (a !== 0 && (a >= 1e5 || a < 1e-3)) { return v.toExponential(0).replace('e+', 'e'); }
    return String(Math.round(v * 1000) / 1000);
  }
  function graphEsc(t) {
    return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function graphAxes(ax, ox, oy, w, ht, o) {
    var L = ox + 42, T = oy + (ax.title ? 22 : 10);
    var B = ax.xlabel ? 34 : 22, pw = w - 52, ph = ht - (T - oy) - B;
    var lx = ax.xscale === 'log', ly = ax.yscale === 'log';
    function f(v, log) { return log ? Math.log(v) / Math.LN10 : v; }
    function X(v) { var a = f(ax.xlim[0], lx), b = f(ax.xlim[1], lx); return L + (f(v, lx) - a) / (b - a) * pw; }
    function Y(v) { var a = f(ax.ylim[0], ly), b = f(ax.ylim[1], ly); return T + ph - (f(v, ly) - a) / (b - a) * ph; }
    function n(v) { return Math.round(v * 10) / 10; }
    var id = 'cwg' + (++graphUid);
    o.push('<defs><clipPath id="' + id + '"><rect x="' + L + '" y="' + T + '" width="' + pw +
           '" height="' + ph + '"/></clipPath></defs>');
    if (ax.title) {
      o.push('<text x="' + (L + pw / 2) + '" y="' + (oy + 14) + '" text-anchor="middle" stroke="none" ' +
             'fill="currentColor" font-weight="600">' + graphEsc(ax.title) + '</text>');
    }
    (ax.xticks || []).forEach(function (v) {
      var x = n(X(v));
      o.push('<line x1="' + x + '" y1="' + (T + ph) + '" x2="' + x + '" y2="' + (T + ph + 3) + '" stroke-opacity=".6"/>');
      o.push('<text x="' + x + '" y="' + (T + ph + 13) + '" text-anchor="middle" stroke="none" fill="currentColor">' +
             graphTick(v) + '</text>');
    });
    (ax.yticks || []).forEach(function (v) {
      var y = n(Y(v));
      o.push('<line x1="' + (L - 3) + '" y1="' + y + '" x2="' + L + '" y2="' + y + '" stroke-opacity=".6"/>');
      o.push('<text x="' + (L - 5) + '" y="' + (y + 3.5) + '" text-anchor="end" stroke="none" fill="currentColor">' +
             graphTick(v) + '</text>');
    });
    o.push('<rect x="' + L + '" y="' + T + '" width="' + pw + '" height="' + ph + '" stroke-opacity=".55"/>');
    if (ax.xlabel) {
      o.push('<text x="' + (L + pw / 2) + '" y="' + (T + ph + 28) + '" text-anchor="middle" stroke="none" ' +
             'fill="currentColor">' + graphEsc(ax.xlabel) + '</text>');
    }
    if (ax.ylabel) {
      o.push('<text transform="translate(' + (ox + 10) + ' ' + (T + ph / 2) + ') rotate(-90)" ' +
             'text-anchor="middle" stroke="none" fill="currentColor">' + graphEsc(ax.ylabel) + '</text>');
    }
    o.push('<g clip-path="url(#' + id + ')">');
    (ax.hlines || []).forEach(function (v) {
      var y = n(Y(v));
      o.push('<line x1="' + L + '" y1="' + y + '" x2="' + (L + pw) + '" y2="' + y + '" stroke-opacity=".55"/>');
    });
    var legend = [], k = 0;
    (ax.series || []).forEach(function (s) {
      var c = GRAPH_COLORS[k % GRAPH_COLORS.length];
      if (s.k === 'segs') {               /* error bars: same colour as the line they belong to */
        var cc = GRAPH_COLORS[Math.max(k - 1, 0) % GRAPH_COLORS.length];
        s.s.forEach(function (sg) {
          o.push('<line x1="' + n(X(sg[0][0])) + '" y1="' + n(Y(sg[0][1])) + '" x2="' + n(X(sg[1][0])) +
                 '" y2="' + n(Y(sg[1][1])) + '" stroke="' + cc + '" stroke-width="1.3"/>');
        });
        return;
      }
      k++;
      if (s.k === 'bars') {
        s.r.forEach(function (r) {
          var x0 = X(r[0]), x1 = X(r[0] + r[2]), y0 = Y(r[1]), y1 = Y(r[1] + r[3]);
          o.push('<rect x="' + n(Math.min(x0, x1)) + '" y="' + n(Math.min(y0, y1)) + '" width="' +
                 n(Math.abs(x1 - x0)) + '" height="' + n(Math.abs(y1 - y0)) + '" fill="' + c +
                 '" fill-opacity=".55" stroke="' + c + '"/>');
        });
        if (s.label) { legend.push([s.label, c]); }
        return;
      }
      var pts = s.x.map(function (x, j) { return [n(X(x)), n(Y(s.y[j]))]; });
      if (s.k === 'line' && s.ls) {
        var dash = s.ls === '--' ? ' stroke-dasharray="5 3"' : s.ls === ':' ? ' stroke-dasharray="1.5 2.5"' :
                   s.ls === '-.' ? ' stroke-dasharray="5 2 1.5 2"' : '';
        o.push('<polyline points="' + pts.map(function (p) { return p.join(','); }).join(' ') +
               '" stroke="' + c + '" stroke-width="1.6"' + dash + '/>');
      }
      if (s.mk) {
        pts.forEach(function (p) {
          if (s.mk === 's') {
            o.push('<rect x="' + (p[0] - 3) + '" y="' + (p[1] - 3) + '" width="6" height="6" fill="' + c + '" stroke="none"/>');
          } else if (s.mk === '^') {
            o.push('<path d="M' + p[0] + ' ' + (p[1] - 3.5) + 'l3.5 6h-7z" fill="' + c + '" stroke="none"/>');
          } else if (s.mk === 'x' || s.mk === '+') {
            o.push('<path d="M' + (p[0] - 3) + ' ' + (p[1] - 3) + 'l6 6m0 -6l-6 6" stroke="' + c + '"/>');
          } else if (s.mk === '_') {
            o.push('<line x1="' + (p[0] - 3) + '" y1="' + p[1] + '" x2="' + (p[0] + 3) + '" y2="' + p[1] + '" stroke="' + c + '"/>');
          } else {
            o.push('<circle cx="' + p[0] + '" cy="' + p[1] + '" r="2.8" fill="' + c + '" stroke="none"/>');
          }
        });
      }
      if (s.label) { legend.push([s.label, c]); }
    });
    o.push('</g>');
    if (ax.legend && legend.length) {
      legend.forEach(function (lg, i) {
        var y = T + 12 + i * 13;
        o.push('<line x1="' + (L + 6) + '" y1="' + (y - 3) + '" x2="' + (L + 20) + '" y2="' + (y - 3) +
               '" stroke="' + lg[1] + '" stroke-width="2"/>');
        o.push('<text x="' + (L + 24) + '" y="' + y + '" stroke="none" fill="currentColor">' +
               graphEsc(lg[0]) + '</text>');
      });
    }
  }
  function graphSvg(spec) {
    var axes = (spec && spec.axes) || [];
    if (!axes.length) { return ''; }
    var rows = 1, cols = 1;
    axes.forEach(function (ax) { if (ax.pos) { rows = Math.max(rows, ax.pos[0]); cols = Math.max(cols, ax.pos[1]); } });
    var w = cols > 1 ? 230 : 280, ht = rows > 1 ? 170 : 190;
    var o = ['<svg viewBox="0 0 ' + (w * cols) + ' ' + (ht * rows) + '" xmlns="http://www.w3.org/2000/svg" ' +
             'role="img" class="cw-qg-graph" direction="ltr" style="direction:ltr" font-size="10" ' +
             'font-family="var(--cw-mono)" fill="none" stroke="currentColor">'];
    axes.forEach(function (ax, i) {
      var idx = ax.pos ? ax.pos[2] : i;
      graphAxes(ax, (idx % cols) * w, Math.floor(idx / cols) * ht, w, ht, o);
    });
    o.push('</svg>');
    return o.join('');
  }
  function graphNode(spec) {
    var span = h('span', { class: 'cw-qg-graphbox', dir: 'ltr' });
    span.innerHTML = graphSvg(spec);      /* drawn from numbers in the bank, not from user text */
    return span;
  }
  /* graph-svg:end */

  /* Comparing a student's answer with ours: spaces and the kind of quotes do
     not count; in code, a comment and a final ; do not count either. */
  function squeeze(t) { return String(t).replace(/\s+/g, '').replace(/'/g, '"'); }
  function outKey(lines) { return lines.map(squeeze).filter(Boolean).join('\n'); }
  function codeKey(lines) {
    return lines.map(function (l) { return squeeze(String(l).replace(/#.*$/, '')).replace(/;+$/, ''); })
                .filter(Boolean).join('\n');
  }
  function linesOf(t) { return String(t).split(/\r?\n/); }

  var QG_NOTICE = 'השאלות בעמוד זה נוצרות באופן אוטומטי. כל ערך בהן מחושב בהרצה של הקוד, ' +
    'אך הניסוח, האפשרויות וההסברים עלולים להכיל טעויות, והשאלות אינן נבדקות בידי הצוות אחת-אחת. ' +
    'במקרה של סתירה, החומר בקורס הוא הקובע. על טעות ניתן לדווח בקישור "דיווח על תקלה בשאלה".';
  var QG_LINE = 'השאלה נוצרה באופן אוטומטי, וייתכנו בה טעויות.';

  register('qgen', function (root, d) {
    var body = frame(root, d);
    root.classList.add('cw-qgen');
    /* the notice is part of the widget and always shown: it cannot be folded or left out */
    body.appendChild(h('div', { class: 'cw-qg-notice', dir: 'rtl', role: 'note' }, QG_NOTICE));
    if (d.usage) {
      var usage = h('div', { class: 'cw-qg-usage', dir: 'rtl', hidden: true },
        d.usage.intro ? h('p', {}, rich(d.usage.intro)) : null,
        h('ul', {}, (d.usage.items || []).map(function (t) { return h('li', {}, rich(t)); })));
      var usageBtn = h('button', { type: 'button', class: 'cw-qg-link', 'aria-expanded': 'false',
        onclick: function () {
          usage.hidden = !usage.hidden;
          usageBtn.setAttribute('aria-expanded', String(!usage.hidden));
          usageBtn.textContent = usage.hidden ? 'אופן השימוש ▾' : 'אופן השימוש ▴';
        } }, 'אופן השימוש ▾');
      root.querySelector('.cw-head').appendChild(h('div', {}, usageBtn));
      body.appendChild(usage);
    }
    var status = h('div', { class: 'cw-muted', dir: 'rtl' }, 'השאלות נטענות…');
    body.appendChild(status);
    var url = SCRIPT_BASE + (d.bank || 'question_bank/index.json');
    var folder = url.replace(/[^/]*$/, '');
    function getJSON(u) {
      return fetch(u, { cache: 'no-cache' }).then(function (r) {
        if (!r.ok) { throw new Error(r.status); }
        return r.json();
      });
    }
    getJSON(url).then(function (bank) {
      body.removeChild(status);
      start(bank);
    }).catch(function () {
      status.textContent = 'לא ניתן לטעון את השאלות. רעננו את הדף.';
    });

    function start(bank) {
      var LETTERS = ['א', 'ב', 'ג', 'ד'];
      var MARKS = { right: '✓', wrong: '✗', empty: '–', compare: '?' };
      var MARK_NAMES = { right: 'נכון', wrong: 'לא נכון', empty: 'לא נענה', compare: 'להשוואה' };
      var limit = (bank.timer_minutes || 10) * 60;
      var topics = bank.topics.filter(function (tp) { return tp.count > 0; });
      var files = {};             /* topic id -> Promise of its questions */
      function load(id) {
        if (!files[id]) {
          var tp = topics.filter(function (x) { return x.id === id; })[0];
          files[id] = getJSON(folder + tp.file).then(function (f) { return f.questions; });
        }
        return files[id];
      }
      var topicLabel = {};
      topics.forEach(function (tp) { topicLabel[tp.id] = tp.label; });
      var topic = store('topic') || 'all';
      if (topic !== 'all' && !topicLabel[topic]) { topic = 'all'; }
      var useTimer = store('timer') !== 'off';
      var recent = [];
      var lastFive = [];         /* {g, s, k} of the last questions shown */
      var current = null;         /* the question on the page: {setTimed, sync} */
      var statsSent = {};         /* ids already counted during this visit */
      /* time spent while the tab is hidden does not count */
      global.document.addEventListener('visibilitychange', function () {
        if (current && current.sync) { current.sync(); }
      });

      function weeksText(w) {
        if (!w || !w.length) { return ''; }
        return w.length === 1 ? 'שבוע ' + w[0] : 'שבועות ' + w[0] + '–' + w[w.length - 1];
      }

      /* toolbar: the topic list and a new question on the right, the clock on the left */
      var select = h('select', { class: 'cw-qg-select', dir: 'rtl',
        onchange: function () { topic = select.value; store('topic', topic); next(); } },
        h('option', { value: 'all' }, 'כל הנושאים'),
        topics.map(function (tp) {
          var w = weeksText(tp.weeks);
          return h('option', { value: tp.id }, tp.label + (w ? ', ' + w : ''));
        }));
      select.value = topic;
      var newBtn = button('שאלה חדשה', function () { next(); },
                          { dir: 'rtl', class: 'cw-btn cw-btn-main' });
      var clockSlot = h('div', { class: 'cw-qg-clockslot' });
      var timerBtn = h('button', { type: 'button', class: 'cw-qg-switch', role: 'switch',
        'aria-checked': String(useTimer), dir: 'rtl',
        onclick: function () {
          useTimer = !useTimer;
          timerBtn.setAttribute('aria-checked', String(useTimer));
          store('timer', useTimer ? 'on' : 'off');
          if (current) { current.setTimed(useTimer); }
        } }, h('span', { class: 'cw-qg-knob', 'aria-hidden': 'true' }), 'טיימר');
      body.appendChild(h('div', { class: 'cw-qg-bar', dir: 'rtl' },
        h('div', { class: 'cw-qg-bar-start' },
          h('label', { class: 'cw-qg-topic' },
            h('span', { class: 'cw-qg-topic-label' }, 'נושא'),
            h('span', { class: 'cw-qg-select-wrap' }, select,
              h('span', { class: 'cw-qg-chevron', 'aria-hidden': 'true' }))),
          newBtn),
        h('div', { class: 'cw-qg-bar-end' }, timerBtn, clockSlot)));   /* the clock at the far left */
      var area = h('div', { class: 'cw-qg-area' });
      body.appendChild(area);

      var tick = null;
      function stopTick() { if (tick) { global.clearInterval(tick); tick = null; } }

      /* every idea gets about the same share: a topic is drawn by its number of
         ideas (groups), then an idea other than the last one, then a question */
      /* an idea's weight: 1, or more for the ideas the page draws more often */
      function ideaWeight(g) { return (bank.weights && bank.weights[g]) || 1; }

      function pickTopic() {
        if (topic !== 'all') { return topic; }
        /* weight: the weights of the topic's ideas that did not come up in the last five questions */
        var weights = topics.map(function (tp) {
          var seen = {};
          lastFive.forEach(function (x) { if (x.topic === tp.id) { seen[x.g] = true; } });
          var gone = Object.keys(seen).reduce(function (a, g) { return a + ideaWeight(g); }, 0);
          return Math.max((tp.weight || tp.groups) - gone, 0);
        });
        var total = weights.reduce(function (a, w) { return a + w; }, 0);
        if (!total) {
          weights = topics.map(function (tp) { return tp.weight || tp.groups; });
          total = weights.reduce(function (a, w) { return a + w; }, 0);
        }
        var r = Math.random() * total;
        for (var i = 0; i < topics.length; i++) {
          r -= weights[i];
          if (r < 0) { return topics[i].id; }
        }
        return topics[topics.length - 1].id;
      }

      function pickFrom(qs) {
        var fresh = qs.filter(function (q) { return recent.indexOf(q.id) < 0; });
        if (!fresh.length) { fresh = qs; }
        function used(key) { return lastFive.map(function (x) { return x[key]; }); }
        var G = used('g'), S = used('s'), K = used('k');
        var last = lastFive.length ? lastFive[lastFive.length - 1] : null;
        var tiers = [
          function (q) { return G.indexOf(q.g) < 0 && S.indexOf(q.s) < 0 && K.indexOf(q.k) < 0; },
          function (q) { return G.indexOf(q.g) < 0 && S.indexOf(q.s) < 0; },
          function (q) { return G.indexOf(q.g) < 0; },
          function (q) { return !last || (q.g !== last.g && q.s !== last.s); },
          function (q) { return !last || q.g !== last.g; }
        ];
        var pool = fresh;
        for (var t = 0; t < tiers.length; t++) {
          var c = fresh.filter(tiers[t]);
          if (c.length) { pool = c; break; }
        }
        /* an idea first, by its weight (most ideas the same), then one of its questions */
        var byGroup = {};
        pool.forEach(function (q) { (byGroup[q.g] = byGroup[q.g] || []).push(q); });
        var groups = Object.keys(byGroup);
        var total = groups.reduce(function (a, g) { return a + ideaWeight(g); }, 0);
        var r = Math.random() * total, pick = groups[groups.length - 1];
        for (var i = 0; i < groups.length; i++) {
          r -= ideaWeight(groups[i]);
          if (r < 0) { pick = groups[i]; break; }
        }
        var list = byGroup[pick];
        return list[Math.floor(Math.random() * list.length)];
      }

      function next(wanted) {
        stopTick();
        current = null;
        clear(area);
        clear(clockSlot);
        if (!topics.length) {
          area.appendChild(h('div', { class: 'cw-muted', dir: 'rtl' }, 'אין עדיין שאלות.'));
          return;
        }
        var id = wanted ? wanted.split('-')[1] : pickTopic();
        if (!topicLabel[id]) { id = pickTopic(); wanted = null; }
        load(id).then(function (qs) {
          var q = null;
          if (wanted) { q = qs.filter(function (x) { return x.id === wanted; })[0] || null; }
          if (!q) { q = pickFrom(qs); }
          recent.push(q.id);
          if (recent.length > 60) { recent.shift(); }
          lastFive.push({ topic: q.topic, g: q.g, s: q.s, k: q.k });
          if (lastFive.length > 5) { lastFive.shift(); }
          try { global.history.replaceState(null, '', '#' + q.id); } catch (e) { /* embedded view */ }
          show(q, !!wanted && q.id === wanted);
        }).catch(function () {
          area.appendChild(h('div', { class: 'cw-muted', dir: 'rtl' },
                              'לא ניתן לטעון את השאלות. רעננו את הדף.'));
        });
      }

      function show(v, fromLink) {
        var sheet = h('div', { class: 'cw-qg-sheet' });
        var copyBtn = h('button', { type: 'button', class: 'cw-qg-link', onclick: function () {
          var link = global.location.href.split('#')[0] + '#' + v.id;
          try {
            global.navigator.clipboard.writeText(link).then(function () {
              copyBtn.textContent = 'הקישור הועתק';
            }, function () { copyBtn.textContent = link; });
          } catch (e) { copyBtn.textContent = link; }
        } }, 'העתקת קישור לשאלה');
        sheet.appendChild(h('div', { class: 'cw-qg-meta', dir: 'rtl' },
          h('span', { class: 'cw-qg-auto' }, QG_LINE), copyBtn));   // no topic name over the question
        var content = h('div', { class: 'cw-qg-content' });
        var after = h('div', { class: 'cw-qg-after', dir: 'rtl', hidden: true });
        sheet.appendChild(content);
        sheet.appendChild(after);
        sheet.appendChild(reportBox(v));
        area.appendChild(sheet);

        /* the clock belongs to the student: it can be paused or switched off;
           "סיימתי" stops it */
        var timed = false;
        var elapsed = 0;
        var running = false;
        var done = false;
        var lastStamp = 0;
        var clock = h('span', { class: 'cw-qg-clock', dir: 'ltr' });
        var clockLabel = h('span', { class: 'cw-qg-clocklabel', dir: 'rtl' });
        var pauseBtn = button('השהיה', function () {
          if (running) { pause(); } else { resume(); }
        }, { dir: 'rtl', class: 'cw-btn cw-qg-small', hidden: true });
        var clockBox = h('div', { class: 'cw-qg-timer', role: 'timer', 'aria-live': 'off', hidden: true },
          pauseBtn, h('span', { class: 'cw-qg-clockcol' }, clockLabel, clock));
        clockSlot.appendChild(clockBox);
        function now() { return Date.now() / 1000; }
        /* the time spent on the question, for the anonymous statistics: counted from
           the moment it is shown, without pauses and without time in a hidden tab,
           also when the timer is off */
        var visible = false, act = 0, actOn = false, actStamp = 0;
        function sync() {
          var n = now();
          if (actOn) { act += n - actStamp; }
          actStamp = n;
          actOn = visible && !done && !global.document.hidden && !(timed && !running);
        }
        function paint() {
          var left = limit - elapsed;
          clockBox.classList.toggle('cw-qg-paused', timed && !running && !done && elapsed > 0);
          if (done) {
            clockLabel.textContent = 'הזמן שלקח';
            clock.textContent = mmss(elapsed);
            clockBox.classList.remove('cw-qg-over');
          } else if (left >= 0) {
            clockLabel.textContent = running ? 'זמן שנותר' : (elapsed > 0 ? 'מושהה' : 'זמן לשאלה');
            clock.textContent = mmss(left);
          } else {
            clockLabel.textContent = 'זמן נוסף';
            clock.textContent = '+' + mmss(-left);
            clockBox.classList.add('cw-qg-over');
          }
        }
        function update() {
          var n = now();
          elapsed += n - lastStamp;
          lastStamp = n;
          paint();
        }
        function resume() {
          running = true;
          pauseBtn.hidden = false;
          pauseBtn.textContent = 'השהיה';
          lastStamp = now();
          stopTick();
          tick = global.setInterval(update, 1000);
          paint();
          sync();
        }
        function pause() {
          update();
          running = false;
          stopTick();
          pauseBtn.textContent = 'המשך';
          paint();
          sync();
        }
        function finish() {
          if (running) { update(); }
          running = false;
          done = true;
          stopTick();
          pauseBtn.remove();
          if (timed) { paint(); }
          sync();
        }

        var cover = null;
        function openCover() {
          if (cover) { cover.remove(); cover = null; }
          content.hidden = false;
          visible = true;
          sync();
          typeset(content);
        }
        function setTimed(on) {
          if (done || on === timed) { return; }
          timed = on;
          clockBox.hidden = !on;
          if (on) {
            if (!cover) { resume(); }
          } else {
            if (running) { pause(); }
            pauseBtn.hidden = true;
            openCover();
          }
          paint();
          sync();
        }
        current = { setTimed: setTimed, sync: sync };

        buildContent(content, v, function finished(parts) {
          finish();
          var results = parts.map(function (pt) { return pt.grade(); });
          after.hidden = false;
          sendStats(v, results, act, [
            'timer=' + (timed ? 1 : 0), 'over=' + (timed && elapsed > limit ? 1 : 0),
            'link=' + (fromLink ? 1 : 0), 'topic=' + topic, 'src=' + sourceName()].join(';'));
        });
        buildAfter(after, v);

        if (useTimer) {
          timed = true;
          clockBox.hidden = false;
          content.hidden = true;
          cover = h('div', { class: 'cw-qg-cover', dir: 'rtl' },
            h('p', {}, 'השאלה תוצג לאחר לחיצה על "התחלה", ובאותו רגע יתחיל הטיימר.'),
            button('התחלה', function () { openCover(); resume(); },
                   { dir: 'rtl', class: 'cw-btn cw-btn-main' }));
          sheet.insertBefore(cover, content);
          paint();
        } else {
          visible = true;
          sync();
          typeset(content);
        }
      }

      /* the engine and the build: after a rebuild an id can name another question */
      function bankVersion() { return 'e' + bank.engine + (bank.build ? '.' + bank.build : ''); }

      /* where the page runs: the course site, the review copy, a local test */
      function sourceName() {
        var loc = global.location;
        if (loc.protocol === 'file:' || /^(localhost|127\.0\.0\.1)$/.test(loc.hostname)) { return 'local'; }
        if (/\/preview-[0-9a-f]+\//.test(loc.pathname)) { return 'preview'; }
        return loc.hostname === 'tauinnov.github.io' ? 'site' : 'other';
      }

      /* anonymous statistics, sent once when "סיימתי" is pressed: the question id, the
         active time, a result per part, the options marked and the answers typed. Not
         sent: a question with no part answered, one finished within min_seconds, or
         one already counted during this visit. Nothing that names the student. */
      function sendStats(v, results, seconds, flags) {
        var st = bank.stats;
        if (!st || !st.action || statsSent[v.id]) { return; }
        if (seconds < (st.min_seconds || 30)) { return; }
        if (results.every(function (r) { return r.r === 'e'; })) { return; }
        statsSent[v.id] = true;
        var data = new URLSearchParams();
        data.append(st.question, v.id);
        data.append(st.version, bankVersion());
        data.append(st.seconds, String(Math.round(seconds)));
        data.append(st.results, results.map(function (r) { return r.r; }).join('|'));
        data.append(st.options, results.map(function (r) { return r.o || ''; }).join('|'));
        data.append(st.answers, JSON.stringify(results.map(function (r) {
          return r.a ? r.a.slice(0, 1500) : null;
        })).slice(0, 6000));
        data.append(st.flags, flags);
        try {
          fetch(st.action, { method: 'POST', mode: 'no-cors', body: data, keepalive: true })
            .catch(function () { /* the statistics never get in the student's way */ });
        } catch (e) { /* idem */ }
      }

      function codeBlock(lines, numbered, cls) {
        var pre = h('pre', { class: 'cw-listing' + (cls ? ' ' + cls : ''), dir: 'ltr' });
        lines.forEach(function (line, i) {
          pre.appendChild(h('span', { class: 'cw-line' },
            numbered ? h('span', { class: 'cw-qg-ln', 'aria-hidden': 'true' }, String(i + 1)) : null,
            line === '' ? ' ' : line));
        });
        return pre;
      }

      function grow(t) { t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; }
      function box(placeholder, cls) {
        var t = h('textarea', { class: 'cw-qg-input' + (cls ? ' ' + cls : ''), rows: '1', dir: 'ltr',
                                spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off',
                                autocorrect: 'off', placeholder: placeholder || '' });
        t.addEventListener('input', function () { grow(t); });
        return t;
      }
      function field(label, input, cls) {
        return h('label', { class: 'cw-qg-field' + (cls ? ' ' + cls : '') },
                 h('span', { class: 'cw-qg-flabel', dir: 'rtl' }, label), input);
      }
      function lock(t) { t.readOnly = true; t.classList.add('cw-qg-locked'); }

      function buildContent(el, v, onFinish) {
        var intro = h('div', { class: 'cw-qg-intro', dir: 'rtl' });
        var svg = v.figure && bank.figures && bank.figures[v.figure];
        if (svg) {
          var fig = h('div', { class: 'cw-qg-figure', 'aria-hidden': 'true' });
          fig.innerHTML = svg;      /* drawn by the bank builder, not typed by users */
          intro.appendChild(fig);
        }
        intro.appendChild(h('p', {}, richMath(v.intro)));
        el.appendChild(intro);
        Object.keys(v.files || {}).forEach(function (name) {
          var f = h('div', { class: 'cw-qg-file' });
          f.appendChild(h('div', { class: 'cw-qg-filename', dir: 'rtl' }, 'תוכן הקובץ ',
                          h('code', { class: 'cw-ic', dir: 'ltr' }, name), ':'));
          f.appendChild(codeBlock(v.files[name].replace(/\n$/, '').split('\n'), false, 'cw-qg-filebody'));
          el.appendChild(f);
        });
        el.appendChild(codeBlock(v.code, true, 'cw-qg-code'));
        var parts = v.parts.map(function (p, i) {
          var pt = buildPart(p, i, v.parts.length);
          el.appendChild(pt.el);
          return pt;
        });
        var finishBar = h('div', { class: 'cw-qg-finish', dir: 'rtl' },
          button('סיימתי', function () {
            finishBar.remove();
            onFinish(parts);
          }, { dir: 'rtl', class: 'cw-btn cw-btn-main' }));
        el.appendChild(finishBar);
      }

      function buildPart(p, i, n) {
        var check = p.check || {};
        var mark = h('span', { class: 'cw-qg-mark' });
        var margin = h('div', { class: 'cw-qg-margin', 'aria-hidden': n > 1 ? null : 'true' },
          n > 1 ? h('span', { class: 'cw-qg-plabel' }, LETTERS[i]) : null, mark);
        var main = h('div', { class: 'cw-qg-pmain' });
        var el = h('div', { class: 'cw-qg-part', dir: 'rtl' }, margin, main);
        main.appendChild(h('div', { class: 'cw-qg-prompt' }, richMath(p.prompt)));
        if (p.show && p.show.length) {
          main.appendChild(codeBlock(p.show, false,
            /Error\b/.test(p.show[0]) ? 'cw-qg-shown cw-qg-err' : 'cw-qg-shown'));
        }
        if (p.graph) {
          main.appendChild(h('div', { class: 'cw-qg-figure-shown' }, graphNode(p.graph)));
        }
        if (p.tests && p.tests.length) {
          /* tests of a function: the call, the right value and the returned one */
          var tt2 = h('table', { class: 'cw-qg-tests' },
            h('tr', {}, h('th', {}, 'הקריאה'), h('th', {}, 'הערך הנכון'), h('th', {}, 'הערך שהוחזר')));
          p.tests.forEach(function (rw) {
            tt2.appendChild(h('tr', { class: rw[1] === rw[2] ? '' : 'cw-qg-failed' },
              rw.map(function (c) { return h('td', { dir: 'ltr' }, h('code', { class: 'cw-ic' }, c)); })));
          });
          main.appendChild(h('div', { class: 'cw-qg-tracebox' }, tt2));
        }
        var verdict = h('div', { class: 'cw-qg-verdict', 'aria-live': 'polite', hidden: true });

        function setMark(kind) {
          el.classList.remove('cw-qg-is-right', 'cw-qg-is-wrong', 'cw-qg-is-empty', 'cw-qg-is-compare');
          el.classList.add('cw-qg-is-' + kind);
          mark.textContent = MARKS[kind];
          mark.setAttribute('title', MARK_NAMES[kind]);
        }
        function say(kind, text, lines) {
          setMark(kind);
          clear(verdict);
          verdict.hidden = false;
          verdict.appendChild(h('div', { class: 'cw-qg-verdict-text' },
            h('b', {}, MARK_NAMES[kind] + '. '), text ? rich(text) : null));
          if (lines && lines.length) { verdict.appendChild(codeBlock(lines, false, 'cw-qg-anscode')); }
          return kind;
        }
        function compare(text) { return say('compare', text); }

        /* for the statistics: the options marked (o) and the answer typed (a) */
        var marked = function () { return ''; };
        var typed = function () { return ''; };
        var cellsRight = null;            /* trace tables: right cells out of all */

        var grade;
        if (p.options) {
          var chosen = -1;
          var picked = {};                 /* the options marked, when several may be right */
          var locked = false;
          var group = h('div', { class: 'cw-qg-options' + (p.multi ? ' cw-qg-multi' : ''),
                                 role: p.multi ? 'group' : 'radiogroup', 'aria-label': 'האפשרויות' });
          var optBtns = p.options.map(function (o, k) {
            var b = h('button', { type: 'button', class: 'cw-qg-option', role: p.multi ? 'checkbox' : 'radio',
              'aria-checked': 'false', dir: 'rtl',
              onclick: function () {
                if (locked) { return; }
                if (p.multi) {
                  picked[k] = !picked[k];
                  b.setAttribute('aria-checked', String(!!picked[k]));
                  return;
                }
                chosen = k;
                optBtns.forEach(function (x, j) { x.setAttribute('aria-checked', String(j === k)); });
              } },
              h('span', { class: 'cw-qg-letter' }, LETTERS[k]),
              p.optkind === 'graph' ? graphNode(JSON.parse(o))
                : o.indexOf('\n') >= 0 ? h('pre', { class: 'cw-qg-optpre', dir: 'ltr' }, o)
                : /[\u0590-\u05FF]/.test(o) ? h('span', {}, rich(o))
                : h('code', { class: 'cw-ic', dir: 'ltr' }, o));
            group.appendChild(b);
            return b;
          });
          if (p.optkind === 'graph') {
            group.classList.add('cw-qg-graphs');
            if (p.options.some(function (o) { return JSON.parse(o).axes.length > 1; })) { group.classList.add('cw-qg-graphs2'); }
          }
          else if (p.options.some(function (o) { return o.indexOf('\n') >= 0; })) { group.classList.add('cw-qg-wide'); }
          else if (p.options.some(function (o) { return o.length > 34; })) { group.classList.add('cw-qg-long', 'cw-qg-one'); }
          /* code with spaces wraps in four narrow columns: two columns from 13 characters */
          else if (p.options.some(function (o) { return o.length > 16 || (o.length > 12 && / /.test(o)) || /^ | {2}/.test(o); })) { group.classList.add('cw-qg-long'); }
          main.appendChild(group);
          marked = function () {
            if (!p.multi) { return chosen < 0 ? '' : String(chosen); }
            return optBtns.map(function (x, j) { return picked[j] ? j : -1; })
                          .filter(function (j) { return j >= 0; }).join(',');
          };
          grade = p.multi ? function () {
            locked = true;
            group.classList.add('cw-qg-locked');
            var right = p.correct.map(function (j) { return LETTERS[j]; });
            var rightText = right.length > 1
              ? 'התשובות הנכונות הן ' + right.slice(0, -1).join(', ') + ' ו-' + right[right.length - 1] + '.'
              : 'התשובה הנכונה היא ' + right[0] + '.';
            var any = false, exact = true;
            optBtns.forEach(function (x, j) {
              var should = p.correct.indexOf(j) >= 0;
              if (picked[j]) { any = true; }
              if (should) { x.classList.add('cw-qg-right'); }
              else if (picked[j]) { x.classList.add('cw-qg-wrong'); }
              if (!!picked[j] !== should) { exact = false; }
            });
            if (!any) { return say('empty', 'לא סומנה אפשרות. ' + rightText); }
            return exact ? say('right') : say('wrong', rightText);
          } : function () {
            locked = true;
            group.classList.add('cw-qg-locked');
            optBtns.forEach(function (x, j) {
              if (j === p.correct) { x.classList.add('cw-qg-right'); }
              else if (j === chosen) { x.classList.add('cw-qg-wrong'); }
            });
            var right = 'התשובה הנכונה היא ' + LETTERS[p.correct] + '.';
            if (chosen < 0) { return say('empty', 'לא סומנה אפשרות. ' + right); }
            return chosen === p.correct ? say('right') : say('wrong', right);
          };
        } else if (check.type === 'output') {
          var out = box('הפלט, כפי שיודפס');
          main.appendChild(field('הפלט שלכם', out));
          typed = function () { return out.value; };
          grade = function () {
            lock(out);
            var mine = outKey(linesOf(out.value));
            if (!mine) { return say('empty', 'הפלט הנכון:', check.lines); }
            return mine === outKey(check.lines) ? say('right')
                                                : say('wrong', 'הפלט הנכון:', check.lines);
          };
        } else if (check.type === 'fix') {
          var ln = h('input', { class: 'cw-qg-input cw-qg-lineno', type: 'text', inputmode: 'numeric',
                                dir: 'ltr', autocomplete: 'off', maxlength: '3' });
          var fx = box('השורה אחרי התיקון');
          main.appendChild(h('div', { class: 'cw-qg-fields' },
            field('שורה', ln, 'cw-qg-field-short'), field('השורה המתוקנת', fx)));
          typed = function () {
            return (ln.value.trim() || fx.value.trim()) ? ln.value.trim() + ': ' + fx.value : '';
          };
          grade = function () {
            lock(ln);
            lock(fx);
            var where = 'הבאג נמצא בשורה ' + check.line + ', והתיקון מופיע בפתרון.';
            if (!ln.value.trim() && !fx.value.trim()) { return say('empty', where); }
            if (parseInt(ln.value, 10) !== check.line) { return say('wrong', where); }
            if (codeKey(linesOf(fx.value)) === codeKey(check.code)) {
              return say('right', 'השורה והתיקון זהים לפתרון.');
            }
            return compare('מספר השורה נכון. השוו את התיקון שלכם לתיקון שבפתרון.');
          };
        } else if (check.type === 'blanks') {
          var boxes = (p.steps || []).map(function (st) {
            var t = box('');
            main.appendChild(field([h('b', { dir: 'ltr' }, '(' + st.label + ')'), ' ', richMath(st.hint)], t,
                                   'cw-qg-field-blank'));
            return t;
          });
          typed = function () {
            var vals = boxes.map(function (t) { return t.value; });
            return vals.some(function (x) { return x.trim(); })
              ? vals.map(function (x, k) { return '(' + p.steps[k].label + ') ' + x; }).join('\n') : '';
          };
          grade = function () {
            boxes.forEach(lock);
            var vals = boxes.map(function (t) { return t.value; });
            if (vals.every(function (x) { return !x.trim(); })) { return say('empty', 'השורות החסרות מופיעות בפתרון.'); }
            var same = vals.every(function (x, k) { return codeKey(linesOf(x)) === codeKey([check.code[k]]); });
            return same ? say('right', 'זהה לפתרון.')
                        : compare('השוו את תשובתכם לפתרון. ייתכן שגם כתיבה אחרת נכונה.');
          };
        } else if (check.type === 'trace') {
          /* a trace table: the first pass and the loop variable are given, the rest is filled in */
          /* also a table of variants or of steps: Hebrew headings, text columns, no given row */
          var cells = [];
          var textCols = check.text || [];
          var tt = h('table', { class: 'cw-qg-trace cw-qg-traceinput' + (check.rtl ? ' cw-qg-gridrtl' : ''),
                                dir: check.rtl ? 'rtl' : 'ltr' });
          tt.appendChild(h('tr', {}, h('th', {}, ''), check.vars.map(function (vn, c) {
            return h('th', {}, check.heads ? check.heads[c] : h('code', {}, vn));
          })));
          check.rows.forEach(function (row, r) {
            tt.appendChild(h('tr', {}, h('td', { class: 'cw-qg-pass' }, String(r + 1)),
              row.map(function (val, c) {
                if ((r === 0 && check.first !== false) || check.given.indexOf(c) >= 0) {
                  return textCols.indexOf(c) >= 0 ? h('td', { class: 'cw-qg-steptext' }, rich(val))
                                                  : h('td', {}, h('code', { dir: 'ltr' }, val));
                }
                var inp = h('input', { class: 'cw-qg-input cw-qg-cell', type: 'text', dir: 'ltr',
                                       autocomplete: 'off', spellcheck: 'false', 'aria-label':
                                       check.vars[c] + ', סיבוב ' + (r + 1) });
                cells.push({ input: inp, want: val });
                return h('td', {}, inp);
              })));
          });
          main.appendChild(h('div', { class: 'cw-qg-tracebox' }, tt));
          typed = function () {
            return cells.some(function (c) { return c.input.value.trim(); })
              ? cells.map(function (c) { return c.input.value.trim(); }).join(' | ') : '';
          };
          grade = function () {
            var empty = 0, bad = 0;
            cells.forEach(function (c) {
              lock(c.input);
              var mine = squeeze(c.input.value);
              if (!mine) { empty += 1; bad += 1; c.input.classList.add('cw-qg-cell-wrong'); return; }
              var same = mine === squeeze(c.want) ||
                (/^-?[\d.]+$/.test(mine) && /^-?[\d.]+$/.test(c.want) && parseFloat(mine) === parseFloat(c.want));
              c.input.classList.add(same ? 'cw-qg-cell-right' : 'cw-qg-cell-wrong');
              if (!same) { bad += 1; }
            });
            if (empty === cells.length) { return say('empty', 'הטבלה המלאה מופיעה בפתרון.'); }
            cellsRight = (cells.length - bad) + '/' + cells.length;
            return bad ? say('wrong', 'הערכים המסומנים שגויים או חסרים. הטבלה המלאה מופיעה בפתרון.')
                       : say('right', 'כל הערכים נכונים.');
          };
        } else if (check.type === 'write') {
          /* code to write: a larger box; Tab indents by four spaces, Esc leaves the box */
          var wr = box('הקוד שלכם', 'cw-qg-write');
          wr.rows = Math.max(3, (check.code || []).length + 1);
          wr.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') { wr.blur(); return; }
            if (e.key !== 'Tab' || e.shiftKey || wr.readOnly) { return; }
            e.preventDefault();
            var a = wr.selectionStart, z = wr.selectionEnd;
            wr.value = wr.value.slice(0, a) + '    ' + wr.value.slice(z);
            wr.selectionStart = wr.selectionEnd = a + 4;
          });
          main.appendChild(field('הקוד שלכם', wr));
          typed = function () { return wr.value; };
          grade = function () {
            lock(wr);
            if (!wr.value.trim()) { return say('empty', 'הפתרון מופיע בהמשך.'); }
            return codeKey(linesOf(wr.value)) === codeKey(check.code)
              ? say('right', 'זהה לפתרון.')
              : compare('השוו את הקוד שלכם לפתרון. ייתכן שגם כתיבה אחרת נכונה.');
          };
        } else {
          grade = function () { return say('empty'); };
        }
        main.appendChild(verdict);

        /* the solution and the explanation */
        var ans = h('div', { class: 'cw-qg-answer', hidden: true });
        if (p.options) {
          (p.notes || []).forEach(function (nt, k) {
            if (nt && (p.multi || k !== p.correct)) {
              ans.appendChild(h('div', { class: 'cw-note' }, h('b', {}, LETTERS[k] + '. '), richMath(nt)));
            }
          });
        }
        if (check.type !== 'output') {
          (p.answer || []).forEach(function (a) {
            if (a.code) { ans.appendChild(codeBlock(a.code, false, 'cw-qg-anscode')); }
            if (a.text) { ans.appendChild(h('div', {}, richMath(a.text))); }
          });
        }
        if (p.explain) {
          ans.appendChild(h('div', { class: 'cw-qg-explain' }, richMath(p.explain)));
        }
        if (p.trace && p.trace.rows && p.trace.rows.length) {
          /* the values of the tracked variables at the end of each pass, from the run */
          var tTxt = p.trace.text || [];
          var tb = h('table', { class: 'cw-qg-trace', dir: p.trace.heads ? 'rtl' : 'ltr' });
          tb.appendChild(h('tr', {}, h('th', {}, ''), p.trace.vars.map(function (vn, c) {
            return h('th', {}, p.trace.heads ? p.trace.heads[c] : h('code', {}, vn));
          })));
          p.trace.rows.forEach(function (row, r) {
            tb.appendChild(h('tr', {}, h('td', { class: 'cw-qg-pass' }, String(r + 1)),
                             row.map(function (val, c) {
                               return tTxt.indexOf(c) >= 0 ? h('td', { class: 'cw-qg-steptext' }, rich(val))
                                                           : h('td', {}, h('code', { dir: 'ltr' }, val));
                             })));
          });
          ans.appendChild(h('div', { class: 'cw-qg-tracebox' },
            h('div', { class: 'cw-qg-tracetitle' },
              p.trace.heads ? 'הטבלה המלאה' : (p.trace.title ? p.trace.title + ': ' : '') + 'הערכים בסוף כל סיבוב'),
            tb));
        }
        var toggle = h('button', { type: 'button', class: 'cw-qg-link cw-qg-solution', 'aria-expanded': 'false',
          onclick: function () { openAns(ans.hidden); } }, '');
        function openAns(open) {
          ans.hidden = !open;
          toggle.textContent = open ? 'הסתרת הפתרון וההסבר ▴' : 'הפתרון וההסבר ▾';
          toggle.setAttribute('aria-expanded', String(open));
        }
        var row = h('div', { class: 'cw-qg-solrow', hidden: true }, toggle);
        main.appendChild(row);
        main.appendChild(ans);

        return {
          el: el,
          grade: function () {
            var k = grade();
            row.hidden = false;
            openAns(k !== 'right');
            var code = { right: 'r', wrong: 'w', empty: 'e', compare: 'c' }[k] || 'e';
            return { r: cellsRight && k !== 'empty' ? cellsRight : code, o: marked(), a: typed() };
          }
        };
      }

      function buildAfter(el, v) {
        var ul = h('ul', {});
        v.sources.forEach(function (sr) {
          var href = /^https?:/.test(sr.url) ? sr.url : SITE_ROOT + sr.url;
          ul.appendChild(h('li', {}, h('a', { href: href, target: '_blank', rel: 'noopener' }, sr.label)));
        });
        el.appendChild(h('div', { class: 'cw-qg-sources' },
          h('div', { class: 'cw-qg-subtitle' }, 'לחזרה על החומר'), ul));
        el.appendChild(h('div', { class: 'cw-qg-nextrow' },
          button('שאלה חדשה', function () {
            next();
            root.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, { dir: 'rtl', class: 'cw-btn cw-btn-main' })));
      }

      function reportBox(v) {
        var rep = bank.report;
        var wrap = h('div', { class: 'cw-qg-report', dir: 'rtl' });
        if (!rep || !rep.action) { return wrap; }
        var REASONS = [['wrong-answer', 'התשובה שגויה'], ['unclear', 'הניסוח לא ברור'],
                       ['not-taught', 'חומר שלא נלמד בקורס'], ['display', 'תקלה בתצוגה'],
                       ['other', 'אחר']];
        var form = h('div', { class: 'cw-qg-form', hidden: true });
        var name = 'cw-qg-r-' + v.id;
        REASONS.forEach(function (r, k) {
          form.appendChild(h('label', { class: 'cw-qg-reason' },
            h('input', { type: 'radio', name: name, value: r[0], checked: k === 0 }), ' ', r[1]));
        });
        var note = h('textarea', { class: 'cw-qg-text', rows: '3', maxlength: '1000',
                                   placeholder: 'פירוט (רשות)', dir: 'auto' });
        form.appendChild(note);
        var msg = h('div', { class: 'cw-qg-msg', 'aria-live': 'polite' });
        var send = button('שליחה', function () {
          var picked = form.querySelector('input[name="' + name + '"]:checked');
          var data = new URLSearchParams();
          data.append(rep.question, v.id);
          data.append(rep.variant, bankVersion());   /* the id names the rest, privately */
          data.append(rep.reason, picked ? picked.value : 'other');
          data.append(rep.text, note.value.slice(0, 1000));
          send.disabled = true;
          fetch(rep.action, { method: 'POST', mode: 'no-cors', body: data }).then(function () {
            clear(form);
            form.appendChild(h('div', { class: 'cw-qg-msg' }, 'הדיווח נשלח. תודה.'));
          }).catch(function () {
            send.disabled = false;
            msg.textContent = 'השליחה נכשלה. נסו שוב מאוחר יותר.';
          });
        }, { dir: 'rtl', class: 'cw-btn cw-btn-main' });
        form.appendChild(h('div', { class: 'cw-qg-row' }, send,
          button('ביטול', function () { form.hidden = true; }, { dir: 'rtl' })));
        form.appendChild(msg);
        var open = h('button', { type: 'button', class: 'cw-qg-link',
                                 onclick: function () { form.hidden = !form.hidden; } },
                     'דיווח על תקלה בשאלה');
        wrap.appendChild(open);
        wrap.appendChild(form);
        return wrap;
      }

      function fromHash() {
        var m = /^#(q-[a-z]+-[0-9a-f]{8})$/.exec(global.location.hash || '');
        return m ? m[1] : null;
      }
      /* a pasted link to a question opens it, also when this page is already open */
      global.addEventListener('hashchange', function () {
        var id = fromHash();
        if (id) { next(id); }
      });
      next(fromHash());
    }
  });


  /* 12.2 -- a scan of chi2: the loop that keeps the best candidate so far.
     data.candidates (labels), data.chi2 (one value per candidate), and
     data.steps[i]: lines, done (how many chi2 values are known), cur (the
     candidate of this round, -1 after the loop), best, replaced, formula. */
  var SCAN = { W: 320, H: 132, L: 34, R: 8, T: 12, B: 26 };
  register('scan', function (root, d) {
    var parts = null;
    var n = d.candidates.length;
    var top = Math.max.apply(null, d.chi2);
    function build(stage) {
      var grid = h('div', { class: 'cw-grid cw-loop-grid' });
      grid.style.gridTemplateColumns = 'auto repeat(' + n + ', auto)';
      grid.appendChild(h('span', { class: 'cw-row-label' }, 'a1_try'));
      var heads = d.candidates.map(function (c) {
        var el = h('span', { class: 'cw-head-cell' }, c);
        grid.appendChild(el);
        return el;
      });
      grid.appendChild(h('span', { class: 'cw-row-label' }, 'c'));
      var cs = d.candidates.map(function () {
        var c = cell('');
        grid.appendChild(c);
        return c;
      });
      var svg = s('svg', { viewBox: '0 0 ' + SCAN.W + ' ' + SCAN.H, class: 'cw-svg cw-scan-svg',
                           role: 'img', 'aria-label': 'chi2 of each candidate' });
      var facts = h('div', { class: 'cw-facts cw-mono' });
      var formula = h('pre', { class: 'cw-formula', dir: 'ltr', 'aria-live': 'polite' });
      stage.appendChild(h('div', { class: 'cw-scroll' }, grid));
      stage.appendChild(svg);
      stage.appendChild(facts);
      stage.appendChild(formula);
      return { heads: heads, cs: cs, svg: svg, facts: facts, formula: formula };
    }
    function bars(st) {
      var svg = parts.svg;
      clear(svg);
      var x0 = SCAN.L;
      var y0 = SCAN.H - SCAN.B;
      var bw = (SCAN.W - SCAN.L - SCAN.R) / n;
      var Y = function (v) { return y0 - v / top * (y0 - SCAN.T); };
      svg.appendChild(s('line', { x1: x0, y1: y0, x2: SCAN.W - SCAN.R, y2: y0, class: 'cw-axisline' }));
      svg.appendChild(s('line', { x1: x0, y1: y0, x2: x0, y2: SCAN.T, class: 'cw-axisline' }));
      svg.appendChild(s('text', { x: x0 - 6, y: SCAN.T + 9, 'text-anchor': 'end',
                                  class: 'cw-t-muted cw-t-small' }, 'chi2'));
      d.candidates.forEach(function (c, k) {
        var cx = x0 + bw * (k + 0.5);
        svg.appendChild(s('text', { x: cx, y: y0 + 16, 'text-anchor': 'middle',
                                    class: 'cw-t-muted cw-t-small' }, c));
        if (k >= st.done) { return; }
        var v = d.chi2[k];
        var cls = 'cw-scan-bar' + (k === st.best ? ' cw-scan-best' : '') +
                  (k === st.cur ? ' cw-scan-cur' : '');
        svg.appendChild(s('rect', { x: cx - bw * 0.3, y: Y(v), width: bw * 0.6,
                                    height: Math.max(1, y0 - Y(v)), rx: 3, class: cls }));
        svg.appendChild(s('text', { x: cx, y: Y(v) - 4, 'text-anchor': 'middle',
                                    class: (k === st.best ? 'cw-t-res' : 'cw-t-obj') + ' cw-t-small' },
                          String(v)));
      });
    }
    stepper(root, d, function (stage, st) {
      if (!parts) { parts = build(stage); }
      parts.cs.forEach(function (c, k) {
        var known = k < st.done;
        c.textContent = known ? String(d.chi2[k]) : '';
        c.classList.toggle('cw-res', known && k === st.best);
        c.classList.toggle('cw-pick', k === st.cur);
      });
      parts.heads.forEach(function (hc, k) { hc.classList.toggle('cw-sel-text', k === st.cur); });
      bars(st);
      clear(parts.facts);
      parts.facts.appendChild(h('span', {}, 'best_a1 = ', h('b', {}, d.candidates[st.best])));
      parts.facts.appendChild(h('span', {}, 'best_chi2 = ', h('b', {}, String(d.chi2[st.best]))));
      clear(parts.formula);
      append(parts.formula, (st.formula || []).join('\n') || ' ');
    });
  });

  /* 12.3 -- a model with too many parameters: the curve of each model
     (data.models[k].curve over data.tt), the measurements in the fit and the
     ones left out (data.test), and chi2 on each group. */
  var POLY = { W: 440, H: 230, L: 44, R: 12, T: 12, B: 38, yMin: -0.1, yMax: 1.2 };
  register('polyfit', function (root, d) {
    var body = frame(root, d);
    var cur = 0;
    var X = function (t) {
      return POLY.L + t / d.tMax * (POLY.W - POLY.L - POLY.R);
    };
    var Y = function (v) {
      return POLY.H - POLY.B - (v - POLY.yMin) / (POLY.yMax - POLY.yMin) * (POLY.H - POLY.T - POLY.B);
    };
    var group = toggleGroup(d.models.map(function (m, k) {
      return { label: String(m.k), value: k };
    }), d.pickLabel, function (k) { cur = k; draw(); });
    body.appendChild(h('div', { class: 'cw-row', dir: 'rtl' },
      h('span', { class: 'cw-muted' }, d.pickLabel), group));
    var svg = s('svg', { viewBox: '0 0 ' + POLY.W + ' ' + POLY.H, class: 'cw-svg cw-poly-svg',
                         role: 'img', 'aria-label': d.yLabel + ' / ' + d.xLabel });
    body.appendChild(svg);
    var grid = h('div', { class: 'cw-grid cw-loop-grid' });
    grid.style.gridTemplateColumns = 'auto repeat(' + d.models.length + ', auto)';
    grid.appendChild(h('span', { class: 'cw-row-label' }, d.headLabel));
    var heads = d.models.map(function (m) {
      var el = h('span', { class: 'cw-head-cell' }, String(m.k));
      grid.appendChild(el);
      return el;
    });
    var rowsOut = [['chi2_fit', d.fitLabel], ['chi2_test', d.testLabel]].map(function (r) {
      grid.appendChild(h('span', { class: 'cw-row-label' }, r[1]));
      return d.models.map(function (m) {
        var c = cell(String(m[r[0]]));
        grid.appendChild(c);
        return c;
      });
    });
    body.appendChild(h('div', { class: 'cw-scroll' }, grid));
    var note = h('div', { class: 'cw-caption', dir: 'rtl', 'aria-live': 'polite' });
    body.appendChild(note);

    function axes() {
      var x0 = POLY.L;
      var y0 = POLY.H - POLY.B;
      svg.appendChild(s('line', { x1: x0, y1: y0, x2: POLY.W - POLY.R, y2: y0, class: 'cw-axisline' }));
      svg.appendChild(s('line', { x1: x0, y1: y0, x2: x0, y2: POLY.T, class: 'cw-axisline' }));
      d.yTicks.forEach(function (v) {
        svg.appendChild(s('line', { x1: x0 - 4, y1: Y(v), x2: x0, y2: Y(v), class: 'cw-tick' }));
        svg.appendChild(s('text', { x: x0 - 7, y: Y(v) + 4, 'text-anchor': 'end',
                                    class: 'cw-t-muted cw-t-small' }, String(v)));
      });
      d.xTicks.forEach(function (v) {
        svg.appendChild(s('line', { x1: X(v), y1: y0, x2: X(v), y2: y0 + 4, class: 'cw-tick' }));
        svg.appendChild(s('text', { x: X(v), y: y0 + 16, 'text-anchor': 'middle',
                                    class: 'cw-t-muted cw-t-small' }, String(v)));
      });
      svg.appendChild(s('text', { x: (POLY.L + POLY.W - POLY.R) / 2, y: POLY.H - 6, 'text-anchor': 'middle',
                                  class: 'cw-t-muted' }, d.xLabel));
      svg.appendChild(s('text', { x: 12, y: (POLY.T + y0) / 2, 'text-anchor': 'middle',
                                  transform: 'rotate(-90 12 ' + (POLY.T + y0) / 2 + ')',
                                  class: 'cw-t-muted' }, d.yLabel));
      var lx = POLY.L + 14;
      svg.appendChild(s('circle', { cx: lx, cy: POLY.T + 8, r: 4, class: 'cw-poly-fit' }));
      svg.appendChild(s('text', { x: lx + 9, y: POLY.T + 12, class: 'cw-t-obj cw-t-small' }, d.fitLegend));
      svg.appendChild(s('circle', { cx: lx, cy: POLY.T + 24, r: 4, class: 'cw-poly-test' }));
      svg.appendChild(s('text', { x: lx + 9, y: POLY.T + 28, class: 'cw-t-obj cw-t-small' }, d.testLegend));
    }
    function draw() {
      clear(svg);
      group.pick(cur);
      var defs = s('defs', {});
      var clip = s('clipPath', { id: d.clipId || 'cw-poly-clip' });
      clip.appendChild(s('rect', { x: POLY.L, y: POLY.T, width: POLY.W - POLY.L - POLY.R,
                                   height: POLY.H - POLY.T - POLY.B }));
      defs.appendChild(clip);
      svg.appendChild(defs);
      axes();
      var m = d.models[cur];
      var pts = d.tt.map(function (t, j) { return X(t) + ',' + Y(m.curve[j]); }).join(' ');
      svg.appendChild(s('polyline', { points: pts, class: 'cw-poly-curve',
                                      'clip-path': 'url(#' + (d.clipId || 'cw-poly-clip') + ')' }));
      d.t.forEach(function (t, j) {
        svg.appendChild(s('circle', { cx: X(t), cy: Y(d.v[j]), r: 4.5,
                                      class: d.test[j] ? 'cw-poly-test' : 'cw-poly-fit' }));
      });
      heads.forEach(function (hc, k) { hc.classList.toggle('cw-sel-text', k === cur); });
      rowsOut.forEach(function (row, r) {
        row.forEach(function (c, k) {
          c.classList.toggle('cw-pick', k === cur);
          c.classList.toggle('cw-res', k === cur && r === 0);
          c.classList.toggle('cw-bad-cell', k === cur && r === 1 && m.chi2_test > d.badAbove);
        });
      });
      clear(note);
      append(note, rich(m.note || ''));
    }
    draw();
  });

  /* ------------------------------------------------------------------ */
  /* Weeks 12-13 (Dec 2026): plots of fits, and git histories            */
  /* ------------------------------------------------------------------ */
  var plotCount = 0;

  /* Axes of a plot. P: W, H, L, R, T, B (sizes), xMin, xMax, yMin, yMax,
     xTicks, yTicks, xLabel, yLabel. Returns the scales X, Y and a clip-path
     reference for curves that may leave the plot area. */
  function plotAxes(svg, P) {
    var X = function (u) { return P.L + (u - P.xMin) / (P.xMax - P.xMin) * (P.W - P.L - P.R); };
    var Y = function (u) { return P.H - P.B - (u - P.yMin) / (P.yMax - P.yMin) * (P.H - P.T - P.B); };
    var x0 = P.L;
    var y0 = P.H - P.B;
    var id = 'cw-plot-clip-' + (++plotCount);
    var defs = s('defs', {});
    var clip = s('clipPath', { id: id });
    clip.appendChild(s('rect', { x: P.L, y: P.T, width: P.W - P.L - P.R, height: P.H - P.T - P.B }));
    defs.appendChild(clip);
    svg.appendChild(defs);
    svg.appendChild(s('line', { x1: x0, y1: y0, x2: P.W - P.R, y2: y0, class: 'cw-axisline' }));
    svg.appendChild(s('line', { x1: x0, y1: y0, x2: x0, y2: P.T, class: 'cw-axisline' }));
    (P.yTicks || []).forEach(function (v) {
      svg.appendChild(s('line', { x1: x0 - 4, y1: Y(v), x2: x0, y2: Y(v), class: 'cw-tick' }));
      svg.appendChild(s('text', { x: x0 - 7, y: Y(v) + 4, 'text-anchor': 'end',
                                  class: 'cw-t-muted cw-t-small' }, String(v)));
    });
    (P.xTicks || []).forEach(function (v) {
      svg.appendChild(s('line', { x1: X(v), y1: y0, x2: X(v), y2: y0 + 4, class: 'cw-tick' }));
      svg.appendChild(s('text', { x: X(v), y: y0 + 16, 'text-anchor': 'middle',
                                  class: 'cw-t-muted cw-t-small' }, String(v)));
    });
    if (P.xLabel) {
      svg.appendChild(s('text', { x: (P.L + P.W - P.R) / 2, y: P.H - 3, 'text-anchor': 'middle',
                                  class: 'cw-t-muted cw-t-small' }, P.xLabel));
    }
    if (P.yLabel) {
      var my = (P.T + y0) / 2;
      svg.appendChild(s('text', { x: 10, y: my, 'text-anchor': 'middle',
                                  transform: 'rotate(-90 10 ' + my + ')',
                                  class: 'cw-t-muted cw-t-small' }, P.yLabel));
    }
    return { X: X, Y: Y, clip: 'url(#' + id + ')' };
  }

  function plotSvg(P, label) {
    return s('svg', { viewBox: '0 0 ' + P.W + ' ' + P.H, class: 'cw-svg cw-plot-svg',
                      role: 'img', 'aria-label': label || '' });
  }

  /* Legend lines at the top left (or top right) of a plot.
     items: [{kind: 'dot' | 'line', cls, text}] */
  function plotLegend(svg, P, items, right) {
    items.forEach(function (it, k) {
      var x = right ? P.W - P.R - (right === true ? 150 : right) : P.L + 14;
      var y = P.T + 9 + 15 * k;
      if (it.kind === 'line') {
        svg.appendChild(s('line', { x1: x - 7, y1: y, x2: x + 7, y2: y, class: it.cls }));
      } else {
        svg.appendChild(s('circle', { cx: x, cy: y, r: 4, class: it.cls }));
      }
      svg.appendChild(s('text', { x: x + 13, y: y + 4, class: 'cw-t-obj cw-t-small' }, it.text));
    });
  }

  /* A row: a Hebrew label and a group of toggle buttons. */
  function pickRow(body, label, items, onpick) {
    var group = toggleGroup(items, label, onpick);
    body.appendChild(h('div', { class: 'cw-row', dir: 'rtl' },
                       h('span', { class: 'cw-muted' }, label), group));
    return group;
  }

  /* A small table: a header row (cols) and rows [label, values]. */
  function valueGrid(parent, headLabel, cols, rows) {
    var grid = h('div', { class: 'cw-grid cw-loop-grid' });
    grid.style.gridTemplateColumns = 'auto repeat(' + cols.length + ', auto)';
    grid.appendChild(h('span', { class: 'cw-row-label' }, headLabel));
    var heads = cols.map(function (c) {
      var el = h('span', { class: 'cw-head-cell' }, String(c));
      grid.appendChild(el);
      return el;
    });
    var cells = rows.map(function (r) {
      grid.appendChild(h('span', { class: 'cw-row-label' }, r[0]));
      return r[1].map(function (v) {
        var c = cell(String(v));
        grid.appendChild(c);
        return c;
      });
    });
    parent.appendChild(h('div', { class: 'cw-scroll' }, grid));
    return { heads: heads, cells: cells };
  }

  function factsLine(el, facts) {       // facts: [[name, value, extra]]
    clear(el);
    (facts || []).forEach(function (f) {
      el.appendChild(h('span', {}, f[0] + ' = ', h('b', {}, f[1]), f[2] ? ' ' + f[2] : ''));
    });
  }

  function noteBox(body) {
    var note = h('div', { class: 'cw-caption', dir: 'rtl', 'aria-live': 'polite' });
    body.appendChild(note);
    return note;
  }

  function setNote(note, text) {
    clear(note);
    append(note, rich(text || ''));
  }

  /* 12.1 -- least squares: lines through the point of means; each residual
     is drawn with a square whose side is the residual, and the table gives
     the sum of the squares for every slope. */
  register('lsq', function (root, d) {
    var body = frame(root, d);
    var cur = d.start || 0;
    var P = { W: 440, H: 250, L: 38, R: 14, T: 12, B: 34, xMin: -0.4, xMax: 2.8,
              yMin: 0, yMax: 8.5, xTicks: [0, 1, 2], yTicks: [0, 2, 4, 6, 8],
              xLabel: 'x', yLabel: 'y' };
    var group = pickRow(body, d.pickLabel, d.lines.map(function (ln, k) {
      return { label: ln.label, value: k };
    }), function (k) { cur = k; draw(); });
    var svg = plotSvg(P, d.alt);
    body.appendChild(svg);
    var facts = h('div', { class: 'cw-facts cw-mono' });
    body.appendChild(facts);
    var tab = valueGrid(body, 'a1', d.lines.map(function (ln) { return ln.label; }),
                        [[d.sumLabel, d.lines.map(function (ln) { return ln.sumText; })]]);
    var note = noteBox(body);
    function draw() {
      clear(svg);
      group.pick(cur);
      var A = plotAxes(svg, P);
      var ln = d.lines[cur];
      var f = function (x) { return ln.a0 + ln.a1 * x; };
      d.x.forEach(function (x, j) {                 // the squares, under the line
        var y1 = A.Y(d.y[j]);
        var y2 = A.Y(f(x));
        var side = Math.abs(y1 - y2);
        if (side < 0.5) { return; }
        svg.appendChild(s('rect', { x: A.X(x), y: Math.min(y1, y2), width: side, height: side,
                                    class: 'cw-lsq-sq' }));
        svg.appendChild(s('line', { x1: A.X(x), y1: y1, x2: A.X(x), y2: y2, class: 'cw-lsq-res' }));
      });
      svg.appendChild(s('line', { x1: A.X(P.xMin), y1: A.Y(f(P.xMin)), x2: A.X(P.xMax),
                                  y2: A.Y(f(P.xMax)), 'clip-path': A.clip,
                                  class: 'cw-lsq-line' + (cur === d.best ? ' cw-lsq-best' : '') }));
      var mx = A.X(d.mean[0]);
      var my = A.Y(d.mean[1]);
      svg.appendChild(s('path', { d: 'M' + (mx - 6) + ' ' + my + 'L' + mx + ' ' + (my - 6) + 'L' +
                                     (mx + 6) + ' ' + my + 'L' + mx + ' ' + (my + 6) + 'Z',
                                  class: 'cw-lsq-mean' }));
      svg.appendChild(s('text', { x: mx - 10, y: my - 8, 'text-anchor': 'end',
                                  class: 'cw-t-muted cw-t-small' }, d.meanLabel));
      d.x.forEach(function (x, j) {
        svg.appendChild(s('circle', { cx: A.X(x), cy: A.Y(d.y[j]), r: 4.5, class: 'cw-poly-fit' }));
      });
      factsLine(facts, ln.facts);
      tab.heads.forEach(function (hc, k) { hc.classList.toggle('cw-sel-text', k === cur); });
      tab.cells[0].forEach(function (c, k) {
        c.classList.toggle('cw-pick', k === cur);
        c.classList.toggle('cw-res', k === d.best);
      });
      setNote(note, ln.note);
    }
    draw();
  });

  /* 12.1 -- one measurement of the cart moves: the chord from the first to
     the last measurement (the mean of np.diff) and the fitted line. */
  register('chord', function (root, d) {
    var body = frame(root, d);
    var cur = 0;
    var P = { W: 440, H: 250, L: 40, R: 14, T: 12, B: 34, xMin: -0.05, xMax: 2.1,
              yMin: -0.05, yMax: 1.95, xTicks: [0, 0.5, 1, 1.5, 2], yTicks: [0, 0.5, 1, 1.5],
              xLabel: d.xLabel, yLabel: d.yLabel };
    var group = pickRow(body, d.pickLabel, d.opts.map(function (o, k) {
      return { label: o.label, value: k, code: !!o.labelCode };
    }), function (k) { cur = k; draw(); });
    var svg = plotSvg(P, d.alt);
    body.appendChild(svg);
    var facts = h('div', { class: 'cw-facts cw-mono' });
    body.appendChild(facts);
    var note = noteBox(body);
    function draw() {
      clear(svg);
      group.pick(cur);
      var A = plotAxes(svg, P);
      var o = d.opts[cur];
      var n = d.t.length;
      var v = d.v.map(function (u, j) { return j === o.idx ? u + d.dv : u; });
      var t1 = d.t[n - 1];
      svg.appendChild(s('line', { x1: A.X(d.t[0]), y1: A.Y(o.b0 + o.fit * d.t[0]), x2: A.X(t1),
                                  y2: A.Y(o.b0 + o.fit * t1), class: 'cw-chord-fit' }));
      svg.appendChild(s('line', { x1: A.X(d.t[0]), y1: A.Y(v[0]), x2: A.X(t1), y2: A.Y(v[n - 1]),
                                  class: 'cw-chord-chord' }));
      d.t.forEach(function (t, j) {
        if (j === o.idx) {
          svg.appendChild(s('circle', { cx: A.X(t), cy: A.Y(d.v[j]), r: 4, class: 'cw-chord-old' }));
          svg.appendChild(s('circle', { cx: A.X(t), cy: A.Y(v[j]), r: 5, class: 'cw-chord-moved' }));
        } else {
          svg.appendChild(s('circle', { cx: A.X(t), cy: A.Y(v[j]), r: 3.4, class: 'cw-poly-fit' }));
        }
      });
      plotLegend(svg, P, [{ kind: 'line', cls: 'cw-chord-chord', text: d.chordLegend },
                          { kind: 'line', cls: 'cw-chord-fit', text: d.fitLegend }]);
      factsLine(facts, o.facts);
      setNote(note, o.note);
    }
    draw();
  });

  /* 12.2 -- the same residuals with four measurement errors: the error bars,
     each term of chi2, and the reduced chi2. */
  register('errsize', function (root, d) {
    var body = frame(root, d);
    var cur = d.start || 0;
    var P = { W: 440, H: 250, L: 38, R: 14, T: 12, B: 34, xMin: -0.4, xMax: 2.4,
              yMin: -0.5, yMax: 9.5, xTicks: [0, 1, 2], yTicks: [0, 2, 4, 6, 8],
              xLabel: 'x', yLabel: 'y' };
    var group = pickRow(body, d.pickLabel, d.errs.map(function (e, k) {
      return { label: e.label, value: k };
    }), function (k) { cur = k; draw(); });
    var svg = plotSvg(P, d.alt);
    body.appendChild(svg);
    var holder = h('div', {});
    body.appendChild(holder);
    var facts = h('div', { class: 'cw-facts cw-mono' });
    body.appendChild(facts);
    var note = noteBox(body);
    function draw() {
      clear(svg);
      group.pick(cur);
      var A = plotAxes(svg, P);
      var e = d.errs[cur];
      svg.appendChild(s('line', { x1: A.X(P.xMin), y1: A.Y(d.a0 + d.a1 * P.xMin), x2: A.X(P.xMax),
                                  y2: A.Y(d.a0 + d.a1 * P.xMax), class: 'cw-lsq-line cw-lsq-best',
                                  'clip-path': A.clip }));
      d.x.forEach(function (x, j) {
        var cx = A.X(x);
        var lo = A.Y(d.y[j] - e.dy);
        var hi = A.Y(d.y[j] + e.dy);
        svg.appendChild(s('line', { x1: cx, y1: lo, x2: cx, y2: hi, class: 'cw-err-bar' }));
        svg.appendChild(s('line', { x1: cx - 5, y1: lo, x2: cx + 5, y2: lo, class: 'cw-err-bar' }));
        svg.appendChild(s('line', { x1: cx - 5, y1: hi, x2: cx + 5, y2: hi, class: 'cw-err-bar' }));
        svg.appendChild(s('circle', { cx: cx, cy: A.Y(d.y[j]), r: 4.5, class: 'cw-poly-fit' }));
      });
      clear(holder);
      var tab = valueGrid(holder, '', d.cols, [[d.ratioLabel, e.ratio], [d.termLabel, e.terms]]);
      tab.cells[1].forEach(function (c) { c.classList.add('cw-pick'); });
      factsLine(facts, e.facts);
      setNote(note, e.note);
    }
    draw();
  });

  /* 12.3 -- the fit window: the straight line and the exponential model,
     fitted to the first minutes only, against all the measurements. */
  register('window', function (root, d) {
    var body = frame(root, d);
    var cur = d.start || 0;
    var P = { W: 440, H: 260, L: 40, R: 14, T: 12, B: 34, xMin: -1, xMax: 31,
              yMin: -40, yMax: 66, xTicks: [0, 10, 20, 30], yTicks: [-40, -20, 0, 20, 40, 60],
              xLabel: d.xLabel, yLabel: d.yLabel };
    var group = pickRow(body, d.pickLabel, d.wins.map(function (w, k) {
      return { label: String(w.cut), value: k };
    }), function (k) { cur = k; draw(); });
    var svg = plotSvg(P, d.alt);
    body.appendChild(svg);
    var tab = valueGrid(body, d.headLabel, d.wins.map(function (w) { return w.cut; }),
                        [[d.lineLabel, d.wins.map(function (w) { return w.line30; })],
                         [d.expoLabel, d.wins.map(function (w) { return w.expo30; })]]);
    var note = noteBox(body);
    function poly(A, ys, cls) {
      var pts = d.tt.map(function (t, j) { return A.X(t) + ',' + A.Y(ys[j]); }).join(' ');
      svg.appendChild(s('polyline', { points: pts, class: cls, 'clip-path': A.clip }));
    }
    function draw() {
      clear(svg);
      group.pick(cur);
      var A = plotAxes(svg, P);
      var w = d.wins[cur];
      svg.appendChild(s('rect', { x: A.X(P.xMin), y: P.T, width: A.X(w.cut + 1) - A.X(P.xMin),
                                  height: P.H - P.T - P.B, class: 'cw-win-shade' }));
      svg.appendChild(s('line', { x1: A.X(P.xMin), y1: A.Y(20), x2: A.X(P.xMax), y2: A.Y(20),
                                  class: 'cw-win-room' }));
      poly(A, w.line, 'cw-win-line');
      poly(A, w.expo, 'cw-poly-curve');
      d.minutes.forEach(function (m, j) {
        svg.appendChild(s('circle', { cx: A.X(m), cy: A.Y(d.T[j]), r: 4,
                                      class: m <= w.cut ? 'cw-poly-fit' : 'cw-poly-test' }));
      });
      plotLegend(svg, P, [{ kind: 'line', cls: 'cw-win-line', text: d.lineLegend },
                          { kind: 'line', cls: 'cw-poly-curve', text: d.expoLegend },
                          { kind: 'dot', cls: 'cw-poly-fit', text: d.fitLegend },
                          { kind: 'dot', cls: 'cw-poly-test', text: d.testLegend }], 150);
      tab.heads.forEach(function (hc, k) { hc.classList.toggle('cw-sel-text', k === cur); });
      tab.cells.forEach(function (row, r) {
        row.forEach(function (c, k) {
          c.classList.toggle('cw-pick', k === cur);
          c.classList.toggle('cw-bad-cell', k === cur && r === 0);
          c.classList.toggle('cw-res', k === cur && r === 1);
        });
      });
      setNote(note, w.note);
    }
    draw();
  });

  /* A box of items (files or commits) under a title. */
  function zoneBox(title, sub) {
    var items = h('div', { class: 'cw-zone-items' });
    var box = h('div', { class: 'cw-zone' },
                h('div', { class: 'cw-zone-title' },
                  title ? h('code', { class: 'cw-zone-name', dir: 'ltr' }, title) : null,
                  sub ? h('span', { class: 'cw-zone-sub', dir: 'rtl' }, sub) : null),
                items);
    return { box: box, items: items };
  }

  function zoneItems(z, list, emptyText) {
    clear(z.items);
    if (list === null) {
      z.items.appendChild(h('span', { class: 'cw-zone-empty', dir: 'rtl' }, emptyText[1]));
      return;
    }
    if (!list.length) {
      z.items.appendChild(h('span', { class: 'cw-zone-empty', dir: 'rtl' }, emptyText[0]));
      return;
    }
    list.forEach(function (it) {
      z.items.appendChild(h('span', { class: 'cw-zone-item' + (it.hot ? ' cw-zone-hot' : '') },
                            h('code', { dir: 'ltr' }, it.text),
                            it.badge ? h('span', { class: 'cw-zone-badge', dir: 'rtl' }, it.badge) : null));
    });
  }

  /* 13.1 -- the three zones (folder, staging area, repository) after each
     command, with the output of git status --short in the listing. */
  register('gitzones', function (root, d) {
    var zones = null;
    stepper(root, d, function (stage, st) {
      if (!zones) {
        var row = h('div', { class: 'cw-zones' });
        zones = d.zones.map(function (z, k) {
          var zb = zoneBox(null, z);
          if (k > 0) {
            row.appendChild(h('div', { class: 'cw-zone-arrow', dir: 'ltr' }, d.arrows[k - 1] + ' \u2192'));
          }
          row.appendChild(zb.box);
          return zb;
        });
        stage.appendChild(row);
      }
      [st.work, st.stage, st.repo].forEach(function (list, k) {
        zoneItems(zones[k], list, [d.emptyLabels[k], '']);
      });
    });
  });

  /* 13.2 -- the versions of cart.py: the file in a chosen commit, the lines
     that the commit added (+) and removed (-), and what the script prints. */
  register('gitversions', function (root, d) {
    var body = frame(root, d);
    var cur = d.start || 0;
    var group = pickRow(body, d.pickLabel, d.versions.map(function (v, k) {
      return { label: v.hash, value: k, code: true };
    }), function (k) { cur = k; draw(); });
    var note = noteBox(body);
    var msg = h('div', { class: 'cw-file-name cw-mono' });
    var pre = h('pre', { class: 'cw-file-text', dir: 'ltr' });
    var outName = h('div', { class: 'cw-file-name cw-mono' }, d.runLabel);
    var out = h('pre', { class: 'cw-file-text', dir: 'ltr' });
    body.appendChild(h('div', {}, msg, pre));
    body.appendChild(h('div', {}, outName, out));
    function draw() {
      group.pick(cur);
      var v = d.versions[cur];
      clear(msg);
      append(msg, v.hash + ' ' + v.msg);
      clear(pre);
      v.lines.forEach(function (ln) {
        var cls = ln[0] === '+' ? ' cw-diff-add' : (ln[0] === '-' ? ' cw-diff-del' : '');
        pre.appendChild(h('span', { class: 'cw-line' + cls }, (cur > 0 ? ln[0] + ' ' : '') + ln[1]));
      });
      clear(out);
      v.out.forEach(function (line, k) {
        out.appendChild(h('span', { class: 'cw-line' + (v.bad && k === 0 ? ' cw-bad-text' : '') }, line));
      });
      setNote(note, v.note);
    }
    draw();
  });

  /* 13.3 -- three copies of the history: the first computer, the remote
     repository and the partner's computer, after each command. */
  register('gitremotes', function (root, d) {
    var boxes = null;
    stepper(root, d, function (stage, st) {
      if (!boxes) {
        var row = h('div', { class: 'cw-zones' });
        boxes = d.repos.map(function (r) {
          var zb = zoneBox(r.name, r.role);
          row.appendChild(zb.box);
          return zb;
        });
        stage.appendChild(row);
      }
      st.repos.forEach(function (list, k) {
        boxes[k].box.classList.toggle('cw-zone-active', d.repos[k].name === st.where);
        zoneItems(boxes[k], list === null ? null : list.map(function (c) {
          return { text: c[0] + ' ' + c[1], hot: c[2] };
        }), [d.emptyLabel, d.missingLabel]);
      });
    });
  });

  global.CFSWidgets = { register: register, mount: mount, mountAll: mountAll,
                        api: api, core: core };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountAll);
  } else {
    mountAll();
  }
})(typeof window !== 'undefined' ? window : this);
