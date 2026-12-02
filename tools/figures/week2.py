"""Week 2 figures: if and if-else, what print returns, a function's parts
and a call. Every value comes from the code of the page."""
import contextlib
import io

from matplotlib.patches import FancyBboxPatch
from matplotlib.transforms import Affine2D

from cfsfig import (AX0, AX0_FILL, AX1, AX1_FILL, BAD, BAD_FILL, CELL,
                    GREY, GREY_FILL, MUTED, RES, RES_FILL, SEL, SEL_FILL,
                    TEXT, arrow, cells, chip, pill, rbox, save, text)
from week1 import char_w, code, fig_for, line, name_box, under


def run(src):
    """The printed lines of a piece of the page's code."""
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        exec(src, {})
    return buf.getvalue().splitlines()


def diamond(ax, cx, cy, hw, hh, fc, r=0.18):
    """A diamond with rounded corners, centred at (cx, cy)."""
    p = FancyBboxPatch((-0.5, -0.5), 1.0, 1.0,
                       boxstyle=f'round,pad=0,rounding_size={r}', fc=fc,
                       ec='none', zorder=2)
    s = 2 ** 0.5
    p.set_transform(Affine2D().rotate_deg(45).scale(hw * s, hh * s)
                    .translate(cx, cy) + ax.transData)
    ax.add_patch(p)


def path_arrow(ax, pts, color, lw=1.6):
    """A polyline through pts with a filled head on the last segment."""
    xs, ys = zip(*pts[:-1])
    ax.plot(xs, ys, color=color, lw=lw, zorder=3, solid_capstyle='round',
            solid_joinstyle='round')
    arrow(ax, pts[-2], pts[-1], color, lw=lw)


def box(ax, cx, cy, w, h, fc, label, color):
    rbox(ax, cx - w / 2, cy - h / 2, w, h, fc, r=0.12)
    text(ax, cx, cy, label, color, fs=10)


def code_block(ax, x0, ys, lines, fs=10.5):
    for y, parts in zip(ys, lines):
        code(ax, x0, y, parts, fs=fs)


def shade(ax, x0, cw, col0, ncols, y_top, y_bot, fc):
    """A soft band behind code columns col0..col0+ncols, rows y_top..y_bot."""
    rbox(ax, x0 + col0 * cw - 0.1, y_bot - 0.3, ncols * cw + 0.2,
         y_top - y_bot + 0.6, fc, r=0.1, z=1)


# ---------------------------------------------------------------- 2.2
def fig_2_1_if_flow():
    """if: the indented block runs only when the condition is True."""
    src = ('num=53\n'
           'if num % 18 == 0:\n'
           '    print(num, "is divisible by 18")\n'
           'print("Goodbye")\n')
    out = run(src)
    assert out == ['Goodbye']           # 53 % 18 is 17: only the last line
    fig, ax = fig_for((-0.1, 15.6), (-4.4, 1.95), width=6.4)
    cx = 2.7
    text(ax, cx, 1.65, 'if condition:', TEXT, mono=True, fs=10.5)
    arrow(ax, (cx, 1.35), (cx, 0.8), TEXT)
    diamond(ax, cx, 0.1, 1.55, 0.68, AX1_FILL)
    text(ax, cx, 0.1, 'condition', AX1, weight='bold')
    arrow(ax, (cx, -0.6), (cx, -1.35), SEL)
    text(ax, cx + 0.15, -0.95, 'True', SEL, ha='left', fs=10)
    box(ax, cx, -1.825, 3.0, 0.85, SEL_FILL, 'the indented block', TEXT)
    arrow(ax, (cx, -2.25), (cx, -3.05), SEL)
    path_arrow(ax, [(cx - 1.58, 0.1), (cx - 2.3, 0.1), (cx - 2.3, -3.5),
                    (cx - 1.75, -3.5)], GREY)
    text(ax, cx - 1.95, 0.4, 'False', GREY, fs=10)
    box(ax, cx, -3.5, 3.4, 0.85, GREY_FILL, 'the next line', GREY)
    # the page's example, in the same colours
    x0, fs = 6.1, 10
    cw = char_w(ax, fs)
    text(ax, x0, 1.65, 'the example on this page', MUTED, ha='left', fs=9.5)
    ys = [0.85, 0.1, -0.65, -1.45]
    code_block(ax, x0, ys, [[('num=53', TEXT)],
                            [('if ', TEXT), ('num % 18 == 0', AX1), (':', TEXT)],
                            [('    print(num, "is divisible by 18")', TEXT)],
                            [('print("Goodbye")', GREY)]], fs=fs)
    shade(ax, x0, cw, 3, 13, ys[1], ys[1], AX1_FILL)
    shade(ax, x0, cw, 4, 32, ys[2], ys[2], SEL_FILL)
    shade(ax, x0, cw, 0, 16, ys[3], ys[3], GREY_FILL)
    line(ax, x0, -2.75, [('num % 18', MUTED, True), (' is ', MUTED, False),
                         (str(53 % 18), MUTED, True),
                         (', so the condition is False:', MUTED, False)],
         fs=9.5)
    line(ax, x0, -3.2, [('only ', MUTED, False), (out[0], MUTED, True),
                        (' is printed', MUTED, False)], fs=9.5)
    return save(fig, 'w2_2_1_if_flow')


def fig_2_1_if_else_flow():
    """if-else: exactly one of the two blocks runs, then the code goes on."""
    src = ('temp = 18\n'
           '\n'
           'if temp < 20:\n'
           '    print("Eat soup!")\n'
           '    print("Enjoy!")\n'
           'else:\n'
           '    print("Eat a salad!")\n'
           'print("Bon appetit!")\n')
    out = run(src)
    assert out == ['Eat soup!', 'Enjoy!', 'Bon appetit!']
    fig, ax = fig_for((-0.6, 13.9), (-5.1, 1.95), width=6.4)
    cx = 2.9
    text(ax, cx, 1.65, 'if temp < 20:', TEXT, mono=True, fs=10.5)
    arrow(ax, (cx, 1.35), (cx, 0.8), TEXT)
    diamond(ax, cx, 0.1, 1.55, 0.68, AX1_FILL)
    text(ax, cx, 0.1, 'temp < 20', AX1, weight='bold', mono=True, fs=10)
    xl, xr = cx - 2.0, cx + 2.0
    path_arrow(ax, [(cx - 1.58, 0.1), (xl, 0.1), (xl, -1.35)], SEL)
    text(ax, xl - 0.1, 0.4, 'True', SEL, fs=10, ha='right')
    path_arrow(ax, [(cx + 1.58, 0.1), (xr, 0.1), (xr, -1.35)], AX0)
    text(ax, xr + 0.1, 0.4, 'False', AX0, fs=10, ha='left')
    box(ax, xl, -1.825, 2.6, 0.85, SEL_FILL, 'the if block', TEXT)
    box(ax, xr, -1.825, 2.6, 0.85, AX0_FILL, 'the else block', TEXT)
    path_arrow(ax, [(xl, -2.25), (xl, -2.9), (cx - 0.35, -2.9),
                    (cx - 0.35, -3.35)], SEL)
    path_arrow(ax, [(xr, -2.25), (xr, -2.9), (cx + 0.35, -2.9),
                    (cx + 0.35, -3.35)], AX0)
    box(ax, cx, -3.8, 3.4, 0.85, GREY_FILL, 'the next line', GREY)
    # the code from the video, in the same colours
    x0, fs = 7.0, 10.5
    cw = char_w(ax, fs)
    text(ax, x0, 1.65, 'the code from the video', MUTED, ha='left', fs=9.5)
    ys = [0.95, 0.25, -0.35, -0.95, -1.6, -2.2, -2.9]
    code_block(ax, x0, ys, [[('temp = 18', TEXT)],
                            [('if ', TEXT), ('temp < 20', AX1), (':', TEXT)],
                            [('    print("Eat soup!")', TEXT)],
                            [('    print("Enjoy!")', TEXT)],
                            [('else:', TEXT)],
                            [('    print("Eat a salad!")', TEXT)],
                            [('print("Bon appetit!")', GREY)]], fs=fs)
    shade(ax, x0, cw, 3, 9, ys[1], ys[1], AX1_FILL)
    shade(ax, x0, cw, 4, 18, ys[2], ys[3], SEL_FILL)
    shade(ax, x0, cw, 4, 21, ys[5], ys[5], AX0_FILL)
    shade(ax, x0, cw, 0, 21, ys[6], ys[6], GREY_FILL)
    line(ax, x0, -3.75, [('temp = 18', MUTED, True),
                         (' prints:', MUTED, False)], fs=9.5)
    for k, s in enumerate(out):
        code(ax, x0 + 0.3, -4.2 - 0.42 * k, [(s, SEL if k < 2 else GREY)],
             fs=9.5)
    return save(fig, 'w2_2_1_if_else_flow')


# ---------------------------------------------------------------- 2.7
def fig_3_1_print_none():
    """print shows a value on the screen; the value it returns is None."""
    with contextlib.redirect_stdout(io.StringIO()):
        result = print(1 + 2)
    assert result is None
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            print(3) + print(4)
        raise AssertionError('expected a TypeError')
    except TypeError as e:
        err = str(e)
    fig, ax = fig_for((-0.3, 12.2), (-5.75, 1.05))
    # result = print(1+2)
    chip(ax, -0.2, 0.7, 'result = print(1+2)', fs=10.5)
    rbox(ax, 0, -1.55, 2.6, 1.3, CELL, r=0.15, z=1)
    text(ax, 0.2, -0.5, 'on the screen', MUTED, fs=9, ha='left')
    code(ax, 0.25, -1.05, [('3', TEXT)], fs=11)
    p = name_box(ax, 4.2, -0.95, 'result', 1.9)
    cells(ax, 7.6, -0.65, [['None']], fills=[[GREY_FILL]], w=1.6, h=0.6,
          fs=11)
    arrow(ax, (p[0] + 0.08, p[1]), (7.55, -0.95), AX0)
    text(ax, 7.6, -0.25 + 0.0, 'the value print returns', MUTED, fs=9,
         ha='left')
    line(ax, 0, -2.15, [('printing is what ', MUTED, False),
                        ('print', MUTED, True),
                        (' does; the value it returns is ', MUTED, False),
                        ('None', MUTED, True)], fs=9.5)
    # print(3)+print(4)
    top = -3.0
    chip(ax, -0.2, top, 'print(3)+print(4)', fs=10.5)
    rbox(ax, 0, top - 2.45, 2.6, 1.75, CELL, r=0.15, z=1)
    text(ax, 0.2, top - 0.95, 'on the screen', MUTED, fs=9, ha='left')
    code(ax, 0.25, top - 1.45, [('3', TEXT)], fs=11)
    code(ax, 0.25, top - 1.95, [('4', TEXT)], fs=11)
    sp = code(ax, 4.2, top - 1.45, [('None + None', TEXT)], fs=10.5)
    xe = sp[-1][1] + 0.25
    arrow(ax, (xe, top - 1.45), (xe + 0.8, top - 1.45), BAD, lw=1.4)
    pill(ax, xe + 0.9, top - 1.45, 'TypeError', BAD, BAD_FILL, fs=9.5,
         ha='left')
    line(ax, 4.2, top - 2.05, [('both prints run first, then ', MUTED, False),
                               ('+', MUTED, True),
                               (' fails', MUTED, False)], fs=9.5)
    assert 'NoneType' in err
    return save(fig, 'w2_3_1_print_none')


# ---------------------------------------------------------------- 2.8
def fig_3_2_def_call():
    """The parts of a function definition, and what a call does."""
    def circumference(x, y):
        return 2*x + 2*y
    a = circumference(4, 6)
    assert a == 20
    fig, ax = fig_for((-0.3, 12.0), (-6.2, 1.35))
    fs = 12
    cw = char_w(ax, fs)
    x0, y1, y2 = 0.3, 0.0, -0.8
    sp = code(ax, x0, y1, [('def', SEL), (' ', TEXT), ('circumference', AX0),
                           ('(', TEXT), ('x, y', AX1), (')', TEXT),
                           (':', BAD)], fs=fs)
    sp2 = code(ax, x0, y2, [('    ', TEXT), ('return', RES),
                            (' 2*x + 2*y', TEXT)], fs=fs)

    def over(x_0, x_1, color, label):
        yb = y1 + 0.38
        ax.plot([x_0, x_0, x_1, x_1], [yb - 0.08, yb, yb, yb - 0.08],
                color=color, lw=1.3, zorder=4, solid_capstyle='round')
        text(ax, (x_0 + x_1) / 2, yb + 0.3, label, color, fs=9)

    over(*sp[0], SEL, 'def')
    over(*sp[2], AX0, 'the name')
    over(*sp[4], AX1, 'parameters')
    text(ax, sp[6][1] + 0.3, y1, 'colon', BAD, fs=9, ha='left')
    under(ax, sp2[0][0], sp2[0][1], y2 - 0.4, MUTED, 'indented')
    text(ax, sp2[2][1] + 0.3, y2, 'the value the call gets back', RES,
         fs=9, ha='left')
    # the call
    top = -2.3
    text(ax, 0, top + 0.2, 'a call', MUTED, fs=9.5, ha='left')
    call = 'a = circumference(4, 6)'
    xc = 0.3
    chip(ax, xc, top - 0.45, call, fs=10.5)
    cwc = char_w(ax, 10.5)
    x4 = xc + (call.index('4') + 0.5) * cwc
    x6 = xc + (call.index('6') + 0.5) * cwc
    yp = top - 1.75
    pill(ax, x4 - 0.9, yp, 'x = 4', AX1, AX1_FILL, mono=True, fs=10)
    pill(ax, x6 + 0.9, yp, 'y = 6', AX1, AX1_FILL, mono=True, fs=10)
    arrow(ax, (x4, top - 0.8), (x4 - 0.75, yp + 0.3), AX1, lw=1.3)
    arrow(ax, (x6, top - 0.8), (x6 + 0.75, yp + 0.3), AX1, lw=1.3)
    yr = top - 2.75
    code(ax, xc, yr, [('return', RES), (' 2*4 + 2*6', TEXT)], fs=10.5)
    xv = xc + 17 * cwc + 0.5
    arrow(ax, (xv - 0.35, yr), (xv + 0.25, yr), RES, lw=1.4)
    cells(ax, xv + 0.3, yr + 0.3, [[str(a)]], fills=[[RES_FILL]], w=0.9,
          h=0.6, fs=11)
    p = name_box(ax, xv + 2.4, yr, 'a', 0.9)
    arrow(ax, (xv + 2.35, yr), (xv + 1.25, yr), AX0, lw=1.4)
    line(ax, 0, top - 3.65, [('the values in the call fill the parameters '
                              'in order; ', MUTED, False),
                             ('a', MUTED, True), (' gets ', MUTED, False),
                             (str(a), MUTED, True)], fs=9.5)
    assert p[0] > xv
    return save(fig, 'w2_3_2_def_call')


FIGURES = [fig_2_1_if_flow, fig_2_1_if_else_flow, fig_3_1_print_none,
           fig_3_2_def_call]
