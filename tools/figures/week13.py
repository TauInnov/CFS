"""Week 13 figures: Git (zones, history, remotes, branches, a conflict).

A commit is a circle. The whole week follows one script, cart.py (the cart
on a slope of 10.1 and 12.1). The pages fix the names and dates of the
commits, so their hashes are the same in every build, and the figures show
the real hashes and English commit messages of 13.2.
Colours: main (and "your" commits) blue, the partner amber, the new
commit or the merge (the result) green, a bug or a conflict marker red.
A place (a zone, a computer, a file) is a rounded grey box without a
frame; a command is a code chip; a branch name is a capsule in its colour.
"""
from matplotlib.patches import Circle, Polygon

from cfsfig import (AX0, AX0_FILL, AX1, AX1_FILL, BAD, BAD_FILL, CELL, FADED,
                    GREY, GREY_FILL, MUTED, PAGE, RES, RES_FILL, TEXT, arrow,
                    chip, new_fig, pill, rbox, save, text)

MAIN, MAIN_FILL = AX0, AX0_FILL
PART, PART_FILL = AX1, AX1_FILL

# the code of the pages, as written there
# 13.1: cart.py is built in three commits
P13_1 = ['np.diff', 'linear_fit', 'g sin(alpha)']   # what each commit adds
# 13.2: the four commits of cart.py (hash, message, the line of the fit call)
CALL_GOOD = 'a0, a1 = linear_fit(t, v)'
CALL_BAD = 'a0, a1 = linear_fit(v_cart, t_cart)'
LOG = [('12815bf', 'Rename variables', CALL_BAD),
       ('2641629', 'Compare with g sin(alpha)', CALL_GOOD),
       ('5b17965', 'Acceleration from the slope of a linear fit', CALL_GOOD),
       ('9f7c54f', 'Acceleration from np.diff', 'a = np.diff(v) / np.diff(t)')]
DIFF_CMD = 'git diff 2641629 12815bf'
# 13.4: cart.py after the conflict (the output of cat)
K_MAIN = 'alpha_deg = 4.8                # protractor (deg)'
K_PART = 'alpha_deg = 5.2                # phone app (deg)'
CONFLICT = [
    'import numpy as np',
    '',
    '<<<<<<< HEAD',
    K_MAIN,
    '=======',
    K_PART,
    '>>>>>>> partner',
    'a_expected = 9.8 * np.sin(np.radians(alpha_deg))',
    'print(round(a_expected, 3))',
]


def fig_for(xlim, ylim, width=6.3):
    """new_fig whose axes fill the figure: one data unit is square."""
    height = width * (ylim[1] - ylim[0]) / (xlim[1] - xlim[0])
    fig, ax = new_fig(width, height, xlim, ylim)
    fig.subplots_adjust(left=0, right=1, bottom=0, top=1)
    return fig, ax


def commit(ax, x, y, color, fill, label='', r=0.3, fs=10):
    """A commit: a circle in its role colour, on its role fill."""
    ax.add_patch(Circle((x, y), r, fc=fill, ec=color, lw=2.2, zorder=4))
    if label:
        text(ax, x, y, label, color, fs=fs, weight='bold')


def link(ax, p, q, color=None, r=0.3):
    """A line between two commits, from edge to edge."""
    (x0, y0), (x1, y1) = p, q
    d = ((x1 - x0) ** 2 + (y1 - y0) ** 2) ** 0.5
    ux, uy = (x1 - x0) / d, (y1 - y0) / d
    ax.plot([x0 + r * ux, x1 - r * ux], [y0 + r * uy, y1 - r * uy],
            color=color or FADED, lw=2.2, zorder=3, solid_capstyle='round')


def box(ax, x0, y0, x1, y1, fc=None, r=0.25, z=1):
    """A rounded box without a frame, from the top-left (x0, y0) to the
    bottom-right (x1, y1)."""
    rbox(ax, x0, y1, x1 - x0, y0 - y1, fc or GREY_FILL, r=r, z=z)


def tag(ax, x, y, s, color, fill):
    """A branch name in a capsule of its colour, its left edge at x."""
    pill(ax, x + 0.1, y, s, color, fill, fs=10, mono=True, ha='left')


def file_icon(ax, x, y, name, w=0.5, h=0.65):
    """A page with a folded corner at (x, y), its name on the right."""
    c = 0.16
    pts = [(x - w / 2, y - h / 2), (x + w / 2, y - h / 2),
           (x + w / 2, y + h / 2 - c), (x + w / 2 - c, y + h / 2),
           (x - w / 2, y + h / 2)]
    ax.add_patch(Polygon(pts, closed=True, fc=PAGE, ec=MUTED, lw=1.3,
                         joinstyle='round', zorder=3))
    ax.plot([x + w / 2 - c, x + w / 2 - c, x + w / 2],
            [y + h / 2, y + h / 2 - c, y + h / 2 - c], color=MUTED, lw=1.0,
            solid_joinstyle='round', zorder=4)
    for k in range(3):
        yy = y + 0.12 - k * 0.14
        ax.plot([x - w / 2 + 0.1, x + w / 2 - 0.1], [yy, yy], color=FADED,
                lw=0.9, solid_capstyle='round', zorder=4)
    text(ax, x + w / 2 + 0.2, y, name, mono=True, ha='left', fs=10)


# ---------------------------------------------------------------- 13.1
def fig_13_1_three_zones():
    """Working directory, staging area, repository; git add, git commit."""
    fig, ax = fig_for((-0.2, 8.4), (-8.05, 0.2), width=4.0)
    x0, x1 = 0.0, 7.6
    xm = (x0 + x1) / 2
    # the three zones, top to bottom
    zones = [(0.0, -1.55, 'working directory'),
             (-2.65, -4.2, 'staging area'),
             (-5.3, -7.95, 'repository')]
    for top, bot, title in zones:
        box(ax, x0, top, x1, bot)
        text(ax, x0 + 0.3, top - 0.38, title, ha='left', fs=11,
             weight='bold')
    text(ax, x0 + 2.65, -5.3 - 0.38, '(made by git init)', GREY, ha='left',
         fs=10)
    file_icon(ax, xm - 1.2, -0.95, 'cart.py')
    file_icon(ax, xm - 1.2, -3.6, 'cart.py')
    # the two commands
    arrow(ax, (xm, -1.62), (xm, -2.58), TEXT, lw=2)
    chip(ax, xm + 0.4, -2.1, 'git add cart.py', fs=10)
    arrow(ax, (xm, -4.27), (xm, -5.23), RES, lw=2)
    chip(ax, xm + 0.4, -4.75, 'git commit -m "..."', fs=10)
    # the history: three commits, the newest in green
    y = -6.65
    xs = [1.4, 3.8, 6.2]
    for k, xk in enumerate(xs):
        new = k == len(xs) - 1
        commit(ax, xk, y, RES if new else MAIN, RES_FILL if new else MAIN_FILL,
               str(k + 1))
        text(ax, xk, y - 0.65, P13_1[k], GREY, mono=True, fs=10)
        if k:
            link(ax, (xs[k - 1], y), (xk, y))
    text(ax, xs[-1] + 0.45, y, 'new', RES, ha='left', fs=10)
    return save(fig, '13_1_three_zones')


# ---------------------------------------------------------------- 13.2
def fig_13_2_log_diff():
    """git log --oneline of cart.py, and git diff of the last two commits."""
    fig, ax = fig_for((-0.2, 12.6), (-6.9, 0.55), width=6.3)
    h = 1.0
    xh, xc, xm = 0.0, 1.85, 2.4
    text(ax, xh, 0.2, 'git log --oneline', GREY, mono=True, ha='left', fs=10)
    ys = []
    for row, (sha, msg, line) in enumerate(LOG):    # the newest on top
        y = -0.5 - row * h
        ys.append(y)
        bad = line == CALL_BAD
        text(ax, xh, y, sha, BAD if bad else TEXT, mono=True, ha='left', fs=10)
        commit(ax, xc, y, BAD if bad else MAIN, BAD_FILL if bad else MAIN_FILL, r=0.22)
        text(ax, xm, y, msg, BAD if bad else TEXT, mono=True, ha='left', fs=10)
        if row:
            link(ax, (xc, ys[row - 1]), (xc, y), r=0.22)
    text(ax, 12.5, ys[0], 'the bug enters here', BAD, ha='right', fs=10)
    # git diff between the last two commits: only the line of the call
    yd = ys[-1] - 1.25
    chip(ax, 0.05, yd, DIFF_CMD, fs=10)
    lines = [('-' + CALL_GOOD, GREY_FILL, TEXT),
             ('+' + CALL_BAD, BAD_FILL, BAD)]
    for m, (s_, fc, col) in enumerate(lines):
        yy = yd - 0.85 - m * 0.6
        box(ax, -0.1, yy + 0.26, 7.6, yy - 0.26, fc, r=0.1)
        text(ax, 0.05, yy, s_, col, mono=True, ha='left', fs=10)
    text(ax, 7.85, yd - 0.85, '2641629', GREY, mono=True, ha='left', fs=10)
    text(ax, 7.85, yd - 1.45, '12815bf: arguments swapped', BAD, mono=True,
         ha='left', fs=10)
    return save(fig, '13_2_log_diff')


# ---------------------------------------------------------------- 13.3
def fig_13_3_push_clone_pull():
    """my_laptop, GitHub and new_computer; push, clone, push, pull."""
    fig, ax = fig_for((-0.1, 14.1), (-6.6, 1.3), width=6.3)
    places = {
        'hub': (7.0, 0.0, 'GitHub', 'origin_on_github'),
        'mine': (2.35, -4.1, 'my laptop', 'my_laptop'),
        'new': (11.65, -4.1, 'a new computer', 'new_computer'),
    }
    bw, bh = 4.5, 2.1
    for cx, cy, title, folder in places.values():
        box(ax, cx - bw / 2, cy + bh / 2, cx + bw / 2, cy - bh / 2, r=0.3)
        text(ax, cx, cy + 0.62, title, fs=11, weight='bold')
        text(ax, cx, cy + 0.1, folder, GREY, mono=True, fs=10)
        # every repository ends with both commits: the history is copied
        commit(ax, cx - 0.55, cy - 0.55, MAIN, MAIN_FILL, r=0.24)
        commit(ax, cx + 0.55, cy - 0.55, PART, PART_FILL, r=0.24)
        link(ax, (cx - 0.55, cy - 0.55), (cx + 0.55, cy - 0.55), r=0.24)
    # laptop <-> GitHub: 1 push (up), 4 pull (down)
    arrow(ax, (3.2, -2.95), (5.3, -1.15), MAIN, lw=2)
    arrow(ax, (4.75, -1.15), (2.65, -2.95), PART, lw=2)
    text(ax, 3.55, -1.55, '1  git push', MAIN, mono=True, ha='right',
         fs=10)
    text(ax, 3.05, -2.15, '4  git pull', PART, mono=True, ha='right',
         fs=10)
    # GitHub <-> new computer: 2 clone (down), 3 push (up)
    arrow(ax, (8.7, -1.15), (10.8, -2.95), MAIN, lw=2)
    arrow(ax, (11.35, -2.95), (9.25, -1.15), PART, lw=2)
    text(ax, 10.45, -1.55, '2  git clone', MAIN, mono=True, ha='left',
         fs=10)
    text(ax, 10.95, -2.15, '3  git push', PART, mono=True, ha='left', fs=10)
    # the key
    commit(ax, 3.6, -6.05, MAIN, MAIN_FILL, r=0.2)
    text(ax, 3.95, -6.05, 'first commit', ha='left', fs=10)
    commit(ax, 8.0, -6.05, PART, PART_FILL, r=0.2)
    text(ax, 8.35, -6.05, "partner's commit", ha='left', fs=10)
    return save(fig, '13_3_push_clone_pull')


# ---------------------------------------------------------------- 13.4
def fig_13_4_branch_merge():
    """Four steps: branch, a commit on main, a commit on partner, the merge."""
    ph = 2.45                            # the height of one step
    fig, ax = fig_for((-0.1, 14.3), (-4 * ph - 0.1, 0.2), width=6.3)
    xa, xb, xm = 6.3, 8.8, 11.3          # base, the two new commits, merge
    steps = [
        (['git branch partner'], 'main'),
        (['git commit'], 'main'),
        (['git checkout -q partner', 'git commit'], 'partner'),
        (['git checkout -q main', 'git merge partner',
          'git commit -q --no-edit'], 'main'),
    ]
    for s, (cmds, head) in enumerate(steps):
        top = -s * ph
        if s:
            ax.plot([0, 14.2], [top, top], color=GREY_FILL, lw=1.2,
                    solid_capstyle='round')
        chip(ax, 0.2, top - 0.3, '\n'.join(cmds), fs=10, va='top')
        ym, yp = top - 0.85, top - 1.6       # the main and partner lines
        commit(ax, xa, ym, MAIN, MAIN_FILL)
        text(ax, xa, ym + 0.5, 'alpha = 5', GREY, mono=True, fs=10)
        main_tip, part_tip = (xa, ym), (xa, ym)
        if s >= 1:
            commit(ax, xb, ym, MAIN, MAIN_FILL)
            link(ax, (xa, ym), (xb, ym), MAIN)
            text(ax, xb, ym + 0.5, 'alpha = 4.8', MAIN, mono=True, fs=10)
            main_tip = (xb, ym)
        if s >= 2:
            commit(ax, xb, yp, PART, PART_FILL)
            link(ax, (xa, ym), (xb, yp), PART)
            text(ax, xb, yp - 0.52, 'alpha = 5.2', PART, mono=True, fs=10)
            part_tip = (xb, yp)
        if s >= 3:
            commit(ax, xm, ym, RES, RES_FILL)
            link(ax, (xb, ym), (xm, ym), MAIN)
            link(ax, (xb, yp), (xm, ym), PART)
            text(ax, xm, ym + 0.5, 'alpha = 5.0', RES, mono=True, fs=10)
            main_tip = (xm, ym)
        # the branch names; HEAD marks the branch you are on
        mlabel = 'HEAD -> main' if head == 'main' else 'main'
        plabel = 'HEAD -> partner' if head == 'partner' else 'partner'
        tag(ax, main_tip[0] + 0.5, ym, mlabel, MAIN, MAIN_FILL)
        tag(ax, part_tip[0] + 0.5, yp, plabel, PART, PART_FILL)
        if part_tip == (xa, ym):          # partner is still the first commit
            ax.plot([xa + 0.15, xa + 0.47], [ym - 0.28, yp + 0.05],
                    color=PART, lw=1.4, solid_capstyle='round')
    return save(fig, '13_4_branch_merge')


def fig_13_4_conflict():
    """The alpha_deg line on both branches, and the conflict markers in cart.py."""
    fig, ax = fig_for((-0.2, 15.4), (-7.0, 0.5), width=6.6)
    x0, x1 = 1.85, 12.0
    # the same line on the two branches
    for m, (name, line, col, fill) in enumerate(
            [('main', K_MAIN, MAIN, MAIN_FILL),
             ('partner', K_PART, PART, PART_FILL)]):
        y = -m * 0.65
        text(ax, x0 - 0.15, y, name, col, mono=True, ha='right', fs=10)
        box(ax, x0, y + 0.27, x1, y - 0.27, fill, r=0.1)
        text(ax, x0 + 0.15, y, line, mono=True, ha='left', fs=10)
    arrow(ax, (6.9, -0.95), (6.9, -1.8), TEXT, lw=2)
    chip(ax, 7.25, -1.38, 'git merge partner', fs=10)
    # cart.py with the markers
    lh = 0.52
    ytop = -2.0
    box(ax, x0, ytop, x1, ytop - len(CONFLICT) * lh - 0.1, CELL, r=0.2)
    text(ax, x0 - 0.15, ytop - 0.3, 'cart.py', mono=True, ha='right',
         fs=10)
    for i, line in enumerate(CONFLICT):
        y = ytop - 0.05 - i * lh - lh / 2
        if line == K_MAIN:
            col, fill = TEXT, MAIN_FILL
        elif line == K_PART:
            col, fill = TEXT, PART_FILL
        elif line[:7] in ('<<<<<<<', '=======', '>>>>>>>'):
            col, fill = BAD, None
        else:
            col, fill = GREY, None
        if fill:
            box(ax, x0 + 0.07, y + lh / 2 - 0.03, x1 - 0.07,
                y - lh / 2 + 0.03, fill, r=0.08, z=2)
        text(ax, x0 + 0.15, y, line, col, mono=True, ha='left', fs=10,
             weight='bold' if col == BAD else 'normal')

    def yline(i):
        return ytop - 0.05 - i * lh - lh / 2

    # brackets: HEAD .. ======= is main, ======= .. partner is partner
    xbk = x1 + 0.15
    for (ya, yb, col, label) in [
            (yline(2) + 0.12, yline(4) + 0.06, MAIN, 'main (HEAD)'),
            (yline(4) - 0.06, yline(6) - 0.12, PART, 'partner')]:
        ax.plot([xbk, xbk + 0.15, xbk + 0.15, xbk], [ya, ya, yb, yb],
                color=col, lw=1.6, zorder=4, solid_capstyle='round',
                solid_joinstyle='round')
        text(ax, xbk + 0.35, (ya + yb) / 2, label, col, ha='left', fs=10)
    text(ax, xbk + 0.35, yline(7) - 0.2, 'the same', GREY, ha='left', fs=10)
    text(ax, xbk + 0.35, yline(7) - 0.65, 'in both', GREY, ha='left', fs=10)
    return save(fig, '13_4_conflict')


FIGURES = [fig_13_1_three_zones, fig_13_2_log_diff, fig_13_3_push_clone_pull,
           fig_13_4_branch_merge, fig_13_4_conflict]
