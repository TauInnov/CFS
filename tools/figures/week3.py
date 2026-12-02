"""Week 3 figures: list methods that change the list or return a new
value, and indices of a nested list. Every value comes from the code of
the page."""
from cfsfig import (AX0, AX0_FILL, AX1, CELL, GREY, GREY_FILL, MUTED, RES,
                    RES_FILL, SEL, SEL_FILL, TEXT, arrow, cells, chip, rbox,
                    save, text)
from week1 import char_w, fig_for, line, name_box


def value_cells(ax, x, y, values, fill, edge=None, w=0.75, h=0.6):
    """A list (or one value) as cells centred at height y; returns the
    middle of its left edge."""
    cells(ax, x, y + h / 2, [values], fills=[[fill] * len(values)],
          edges=[[edge] * len(values)] if edge else None, w=w, h=h, fs=10.5)
    return (x - 0.04, y)


# ---------------------------------------------------------------- 3.4
def fig_4_3_methods():
    """sort / append / remove change the list and return None; sorted makes
    a new list; pop changes the list and returns the item."""
    a = [3, 7, 1]
    b1 = a.sort()
    a1 = list(a)
    a = [3, 7, 1]
    b2 = sorted(a)
    a2 = list(a)
    a = [3, 7, 1]
    x3 = a.pop(0)
    a3 = list(a)
    assert b1 is None and a1 == [1, 3, 7]
    assert b2 == [1, 3, 7] and a2 == [3, 7, 1]
    assert x3 == 3 and a3 == [7, 1]
    fig, ax = fig_for((-0.3, 12.6), (-7.75, 1.05))
    chip(ax, -0.2, 0.7, 'a = [3, 7, 1]', fs=10)
    text(ax, 3.6, 0.7, 'before each of the three lines', MUTED, fs=9.5,
         ha='left')
    xn, xv = 4.6, 6.6
    rows = [
        ('b = a.sort()', 'b', [str(v) for v in a1], ['None'],
         [('sort', SEL, True), (', ', SEL, False), ('append', SEL, True),
          (', ', SEL, False), ('remove', SEL, True),
          (': change the list itself and return ', SEL, False),
          ('None', SEL, True)], SEL_FILL, GREY_FILL),
        ('b = sorted(a)', 'b', [str(v) for v in a2], [str(v) for v in b2],
         [('sorted', RES, True), (' and a slice: a new list; ', RES, False),
          ('a', RES, True), (' does not change', RES, False)],
         CELL, RES_FILL),
        ('x = a.pop(0)', 'x', [str(v) for v in a3], [str(x3)],
         [('pop', AX1, True),
          (': changes the list and returns the item it took out', AX1,
           False)], SEL_FILL, RES_FILL),
    ]
    for k, (src, other, av, bv, note, afill, bfill) in enumerate(rows):
        y = -0.75 - 2.4 * k
        chip(ax, -0.2, y - 0.4, src, fs=10.5)
        pa = name_box(ax, xn, y, 'a', 1.0)
        pb = name_box(ax, xn, y - 0.8, other, 1.0)
        la = value_cells(ax, xv, y, av, afill)
        lb = value_cells(ax, xv, y - 0.8, bv, bfill,
                         w=1.6 if bv == ['None'] else 0.75)
        arrow(ax, (pa[0] + 0.06, pa[1]), la, AX0, lw=1.4)
        arrow(ax, (pb[0] + 0.06, pb[1]), lb, AX0, lw=1.4)
        line(ax, 0, y - 1.5, note, fs=9.5)
    return save(fig, 'w3_4_3_methods')


# ---------------------------------------------------------------- 3.5
def fig_4_4_nested_index():
    """table[1] is a whole row; table[1][3] is one item of that row."""
    table = [
        [80, 272, 353, 659, 252, 89, 169, 664],         # food
        [335, 292, 0, 421, 52, 33, 232, 18],            # stay
        [605, 115, 1, 181, 226, 32, 18, 30],            # transport
        [180, 221, 0, 39, 20, 446, 131, 3],             # gifts
    ]
    names = ['food', 'stay', 'transport', 'gifts']
    i, j = 1, 3
    assert table[i][j] == 421
    w, h = 0.95, 0.6
    x0, top = 3.3, -0.15
    fig, ax = fig_for((-0.3, 11.5), (-5.75, 0.95))
    fills = [[AX0_FILL if r == i else CELL for _ in row]
             for r, row in enumerate(table)]
    fills[i][j] = SEL_FILL
    edges = [[None] * len(row) for row in table]
    edges[i][j] = SEL
    cells(ax, x0, top, [[str(v) for v in row] for row in table], fills=fills,
          edges=edges, w=w, h=h, fs=10)
    for c in range(len(table[0])):
        text(ax, x0 + c * w + w / 2, top + 0.28, str(c),
             SEL if c == j else MUTED, fs=9.5, mono=True)
    text(ax, x0 - 0.1, top + 0.28, 'item', MUTED, fs=9, ha='right')
    for r, nm in enumerate(names):
        y = top - r * h - h / 2
        col = AX0 if r == i else MUTED
        text(ax, x0 - 0.2, y, nm, col, fs=9.5, ha='right')
        text(ax, 0.0, y, str(r), col, fs=9.5, mono=True)
    text(ax, 0.0, top + 0.28, 'row', MUTED, fs=9, ha='center')
    ybot = top - len(table) * h
    text(ax, x0, ybot - 0.3, 'item j is week j + 1', MUTED, fs=9,
         ha='left')
    # the two steps
    cw = char_w(ax, 10.5)
    y1 = ybot - 1.05
    chip(ax, 0.0, y1, 'table[1]', fs=10.5)
    line(ax, len('table[1]') * cw + 0.55, y1,
         [('row 1 (stay): a whole list of ', AX0, False),
          (str(len(table[1])), AX0, True), (' items', AX0, False)], fs=9.5)
    y2 = y1 - 1.0
    chip(ax, 0.0, y2, 'table[1][3]', fs=10.5)
    line(ax, len('table[1][3]') * cw + 0.55, y2,
         [('item 3 of that row (week 4): ', SEL, False),
          (str(table[i][j]), SEL, True)], fs=9.5)
    return save(fig, 'w3_4_4_nested_index')


FIGURES = [fig_4_3_methods, fig_4_4_nested_index]
