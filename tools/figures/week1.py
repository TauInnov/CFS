"""Week 1 figures: the type a calculation gives, indices and slices of a
string. Every value comes from the code of the page. The helpers at the
top are shared with week2.py and week3.py."""
from matplotlib.font_manager import FontProperties
from matplotlib.textpath import text_to_path

from cfsfig import (AX0, AX0_FILL, AX1, AX1_FILL, BAD, CELL, FADED, GREY,
                    GREY_FILL, MONO, MUTED, RES, RES_FILL, SANS, SEL,
                    SEL_FILL, TEXT, arrow, cells, chip, new_fig, pill, rbox,
                    save, text)


def fig_for(xlim, ylim, width=None):
    """new_fig with the height that keeps one data unit square.

    The default width keeps the scale of the week 4-6 figures."""
    width = width or min(6.4, 0.47 * (xlim[1] - xlim[0]))
    height = width * (ylim[1] - ylim[0]) / (xlim[1] - xlim[0])
    return new_fig(width, height, xlim, ylim)


def pt_to_data(ax, pt):
    """A length in points, in data units (x direction)."""
    ax.apply_aspect()
    px = ax.transData.transform((1, 0))[0] - ax.transData.transform((0, 0))[0]
    return pt / 72 * ax.figure.dpi / px


def char_w(ax, fs):
    """The advance of one monospace character at size fs, in data units
    (JetBrains Mono advances 0.6 em)."""
    return pt_to_data(ax, 0.6 * fs)


def code(ax, x, y, parts, fs=10.5):
    """One line of code from (text, colour) parts, left-aligned at x.
    Returns the (x0, x1) span of every part."""
    cw = char_w(ax, fs)
    spans = []
    for s, col in parts:
        ax.text(x, y, s, fontsize=fs, family=MONO, color=col or TEXT,
                ha='left', va='center', zorder=5)
        spans.append((x, x + len(s) * cw))
        x += len(s) * cw
    return spans


def line(ax, x, y, parts, fs=10, ha='left'):
    """One line of mixed text: parts are (text, colour, mono) pieces."""
    widths = []
    for s, col, mono in parts:
        prop = FontProperties(family=MONO if mono else SANS, size=fs)
        adv = text_to_path.get_text_width_height_descent(s, prop, False)[0]
        widths.append(pt_to_data(ax, adv))
    x0 = {'left': x, 'center': x - sum(widths) / 2,
          'right': x - sum(widths)}[ha]
    for (s, col, mono), wd in zip(parts, widths):
        ax.text(x0, y, s, fontsize=fs, color=col or TEXT, ha='left',
                va='center', family=MONO if mono else SANS, zorder=5)
        x0 += wd


def under(ax, x0, x1, y, color, label=None, fs=9):
    """A thin bracket under a span of code, with a label below it."""
    ax.plot([x0, x0, x1, x1], [y + 0.08, y, y, y + 0.08], color=color,
            lw=1.3, zorder=4, solid_capstyle='round')
    if label:
        text(ax, (x0 + x1) / 2, y - 0.27, label, color, fs=fs)


def name_box(ax, x, y, name, w, h=0.6, color=None, fill=None):
    """A variable name: a rounded box centred at height y, left edge x.
    Returns the middle of its right edge (where its arrow starts)."""
    rbox(ax, x, y - h / 2, w, h, fill or AX0_FILL, r=0.12)
    text(ax, x + w / 2, y, name, color or AX0, mono=True, fs=10.5)
    return (x + w, y)


def char_strip(ax, x0, top, chars, fills, colors, w=0.9, h=0.62, fs=11):
    """One cell per character (drawn empty, then the text in its colour)."""
    cells(ax, x0, top, [[''] * len(chars)], fills=[fills], w=w, h=h)
    for j, (c, col) in enumerate(zip(chars, colors)):
        text(ax, x0 + j * w + w / 2, top - h / 2, c, col, fs=fs, mono=True)


# ---------------------------------------------------------------- 1.6
def fig_1_1_result_types():
    """Which type a calculation gives: / is always a float."""
    exprs = ['3 * 4', '1 + 2.5', '10 / 2', '10 / 4', '10 // 4', '10 % 4',
             '2 ** 3']
    rows = [(e, eval(e)) for e in exprs]           # the page's own examples
    assert [type(v).__name__ for _, v in rows] == [
        'int', 'float', 'float', 'float', 'int', 'int', 'int']
    fig, ax = fig_for((-0.3, 11.4), (-6.05, 0.75))
    text(ax, 0, 0.4, 'expression', MUTED, fs=9.5, ha='left')
    text(ax, 3.6, 0.4, 'value', MUTED, fs=9.5, ha='left')
    text(ax, 5.6, 0.4, 'type', MUTED, fs=9.5, ha='left')
    for k, (e, v) in enumerate(rows):
        y = -0.35 - 0.72 * k
        is_float = isinstance(v, float)
        slash = e == '10 / 2'
        if slash:
            rbox(ax, -0.2, y - 0.33, 11.4, 0.66, GREY_FILL, r=0.12, z=1)
        code(ax, 0, y, [(e, TEXT)], fs=10.5)
        code(ax, 3.6, y, [(repr(v), AX1 if is_float else AX0)], fs=10.5)
        pill(ax, 5.6, y, type(v).__name__, AX1 if is_float else AX0,
             AX1_FILL if is_float else AX0_FILL, fs=9, mono=True, ha='left')
        if slash:
            line(ax, 7.0, y, [('/', AX1, True),
                              (' gives a float even here', AX1, False)],
                 fs=9.5)
    line(ax, 0, -5.55, [('int', AX0, True), (' and ', MUTED, False),
                        ('int', AX0, True), (' give an ', MUTED, False),
                        ('int', AX0, True), (', except with ', MUTED, False),
                        ('/', AX1, True), ('; a ', MUTED, False),
                        ('float', AX1, True),
                        (' anywhere gives a ', MUTED, False),
                        ('float', AX1, True)], fs=9.5)
    return save(fig, 'w1_1_1_result_types')


# ---------------------------------------------------------------- 1.8
def fig_1_3_index_ruler():
    """'Hello': an index above every character and one from the end below."""
    a = 'Hello'
    n = len(a)
    assert a[4] == a[-1] == 'o' and a[0] == 'H'
    w, h = 0.95, 0.7
    x0 = 2.6
    fig, ax = fig_for((-0.3, 11.6), (-3.15, 1.2))
    chip(ax, -0.2, 0.85, "a = 'Hello'", fs=10.5)
    top = -0.15
    text(ax, x0 - 0.25, top + 0.32, 'index', AX1, fs=9.5, ha='right')
    text(ax, x0 - 0.25, top - h - 0.32, 'from the end', MUTED, fs=9.5,
         ha='right')
    fills = [CELL] * n
    edges = [SEL if j == n - 1 else None for j in range(n)]
    cells(ax, x0, top, [list(a)], fills=[fills], edges=[edges], w=w, h=h,
          fs=12)
    for j in range(n):
        xc = x0 + j * w + w / 2
        text(ax, xc, top + 0.32, str(j), AX1, fs=10.5, mono=True)
        text(ax, xc, top - h - 0.32, str(j - n), MUTED, fs=10.5, mono=True)
    # one past the end: there is no a[5]
    xs = x0 + n * w
    rbox(ax, xs + 0.035, top - h + 0.035, w - 0.07, h - 0.07, 'none',
         ec=BAD, lw=1.3, r=0.1, ls='--')
    text(ax, xs + w / 2, top + 0.32, str(n), BAD, fs=10.5, mono=True)
    line(ax, xs + w + 0.25, top - h / 2,
         [('a[5]', BAD, True), (': IndexError', BAD, False)], fs=9.5)
    line(ax, x0, -2.0, [('a[4]', SEL, True), (' and ', SEL, False),
                        ('a[-1]', SEL, True),
                        (" are the same 'o'; the last index is ", SEL, False),
                        ('len(a) - 1', SEL, True)], fs=9.5)
    line(ax, x0, -2.6, [('a[0]', MUTED, True),
                        (" is 'H': indices start at 0", MUTED, False)],
         fs=9.5)
    return save(fig, 'w1_1_3_index_ruler')


def fig_1_3_slices():
    """a[1:3] and a[0:5:2]: start included, stop not included."""
    a = 'Hello'
    n = len(a)
    assert a[1:3] == 'el' and a[0:5:2] == 'Hlo'
    w, h = 0.95, 0.62
    x0 = 0.0
    fig, ax = fig_for((-0.3, 10.2), (-5.85, 0.9))

    def strip(top, label, start, stop, step):
        picked = list(range(*slice(start, stop, step).indices(n)))
        value = a[start:stop:step]
        pill(ax, x0 + 0.05, top + (0.85 if step > 1 else 0.45), label, SEL,
             SEL_FILL, mono=True, ha='left', fs=10)
        fills = [SEL_FILL if j in picked else GREY_FILL for j in range(n)]
        colors = [TEXT if j in picked else FADED for j in range(n)]
        char_strip(ax, x0, top - 0.1, list(a), fills, colors, w=w, h=h)
        for j in range(n + (1 if stop == n else 0)):
            text(ax, x0 + j * w + w / 2, top - 0.1 - h - 0.22, str(j),
                 AX1 if j in (start, stop) else MUTED, fs=9, mono=True)
        # stop: outlined in red, not taken
        rbox(ax, x0 + stop * w + 0.035, top - 0.1 - h + 0.035, w - 0.07,
             h - 0.07, 'none', ec=BAD, lw=1.6, r=0.1)
        text(ax, x0 + stop * w + w / 2, top - 0.1 - h - 0.55, 'stop', BAD,
             fs=9)
        text(ax, x0 + start * w + w / 2, top - 0.1 - h - 0.55, 'start', SEL,
             fs=9)
        if step > 1:
            for p, q in zip(picked[:-1], picked[1:]):
                arrow(ax, (x0 + p * w + w / 2 + 0.05, top - 0.05),
                      (x0 + q * w + w / 2 - 0.05, top - 0.05), SEL, lw=1.2,
                      rad=-0.45, ms=9)
        xr = x0 + (n + 1) * w + 1.0
        arrow(ax, (xr - 0.9, top - 0.1 - h / 2), (xr - 0.08, top - 0.1 - h / 2),
              RES, lw=1.4)
        cells(ax, xr, top - 0.1, [[repr(value)]], fills=[[RES_FILL]],
              w=0.3 * len(repr(value)) + 0.7, h=h, fs=11)

    strip(-0.25, 'a[1:3]', 1, 3, 1)
    strip(-3.35, 'a[0:5:2]', 0, 5, 2)
    line(ax, 0, -5.55, [('a[start:stop:step]', GREY, True),
                        (': start included, stop not included', GREY,
                         False)], fs=9.5)
    return save(fig, 'w1_1_3_slices')


def fig_1_3_ascii():
    """The printable ASCII characters, 32 to 126: the code above each one."""
    codes = list(range(32, 127))
    assert chr(48) == '0' and chr(65) == 'A' and chr(97) == 'a'
    assert ord('*') < ord('+') and ord('[') > ord('H')   # the page's examples
    per, w, h = 16, 0.72, 0.86
    rows = [codes[k:k + per] for k in range(0, len(codes), per)]
    fig, ax = fig_for((-1.1, per * w + 0.2), (-len(rows) * h - 1.0, 0.5))

    def fill(c):
        if 48 <= c <= 57:
            return AX1_FILL
        if 65 <= c <= 90:
            return AX0_FILL
        if 97 <= c <= 122:
            return SEL_FILL
        return CELL

    for r, row in enumerate(rows):
        top = -r * h
        for j, c in enumerate(row):
            x = j * w
            rbox(ax, x + 0.03, top - h + 0.03, w - 0.06, h - 0.06, fill(c),
                 r=0.08)
            text(ax, x + w / 2, top - 0.22, str(c), MUTED, fs=7, mono=True)
            ch = '\u2423' if c == 32 else chr(c)
            text(ax, x + w / 2, top - 0.58, ch, TEXT, fs=10.5, mono=True)
        text(ax, -0.2, top - h / 2, str(row[0]), MUTED, fs=8, ha='right',
             mono=True)
    yb = -len(rows) * h - 0.45
    line(ax, 0, yb, [("'0'-'9': 48-57", AX1, True), ('    ', MUTED, False),
                     ("'A'-'Z': 65-90", AX0, True), ('    ', MUTED, False),
                     ("'a'-'z': 97-122", SEL, True), ('    ', MUTED, False),
                     ('\u2423 is the space, 32', MUTED, False)], fs=8.5)
    return save(fig, 'w1_1_3_ascii')


FIGURES = [fig_1_1_result_types, fig_1_3_index_ruler, fig_1_3_slices,
           fig_1_3_ascii]
