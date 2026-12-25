"""Week 12 figures: fitting a model to measurements (the least-squares line
through the point of means, and the terms of chi-squared)."""
import matplotlib.pyplot as plt
import numpy as np

from cfsfig import (AX0, AX1, EDGE, MUTED, RES, SEL, SEL_FILL, TEXT, save,
                    text)

# the small example of 12.1 and 12.2: three points and their fitted line
X = np.array([0.0, 1.0, 2.0])
Y = np.array([2.0, 3.0, 7.0])
A0, A1 = 1.5, 2.5                      # linear_fit(X, Y)
DY = 0.5                               # the measurement error in 12.2


def _axes(width, height):
    fig, ax = plt.subplots(figsize=(width, height))
    ax.set_xlim(-0.45, 2.6)
    ax.set_ylim(0, 8.4)
    ax.set_xticks([0, 1, 2])
    ax.set_yticks([0, 2, 4, 6, 8])
    ax.tick_params(length=3)
    ax.set_xlabel('x')
    ax.set_ylabel('y', rotation=0, labelpad=10)
    for side in ('left', 'bottom'):
        ax.spines[side].set_color(EDGE)
    return fig, ax


def line_through_means():
    """12.1: the fitted line passes through (x_bar, y_bar); a0 is its value
    at x = 0 and a1 its slope."""
    fig, ax = _axes(5.4, 3.5)
    xs = np.linspace(-0.3, 2.45, 2)
    ax.plot(xs, A0 + A1 * xs, color=RES, lw=2.2, zorder=2)
    x_bar, y_bar = X.mean(), Y.mean()
    ax.plot([x_bar, x_bar], [0, y_bar], ls='--', lw=1.1, color=MUTED, zorder=1)
    ax.plot([-0.45, x_bar], [y_bar, y_bar], ls='--', lw=1.1, color=MUTED,
            zorder=1)
    ax.plot(X, Y, 'o', ms=8, color=AX0, zorder=4)
    ax.plot([x_bar], [y_bar], 'D', ms=9, mfc=SEL_FILL, mec=SEL, mew=2,
            zorder=5)
    ax.plot([0], [A0], 'o', ms=7, mfc='none', mec=AX1, mew=2, zorder=5)
    text(ax, x_bar + 0.1, y_bar - 0.15, 'point of means (1, 4)', SEL, fs=10,
         ha='left', va='top')
    text(ax, 0.1, A0 - 0.2, 'a0 = 1.5: the line at x = 0', AX1, fs=10,
         ha='left', va='top')
    # the slope: one step in x, 2.5 up
    ax.plot([1.6, 2.1, 2.1], [A0 + A1 * 1.6] * 2 + [A0 + A1 * 2.1],
            color=TEXT, lw=1.0, zorder=3)
    text(ax, 1.85, A0 + A1 * 1.6 - 0.3, '0.5', TEXT, fs=9, va='top')
    text(ax, 2.16, A0 + A1 * 1.85, '1.25', TEXT, fs=9, ha='left')
    text(ax, 1.55, 7.9, 'a1 = 1.25 / 0.5 = 2.5', RES, fs=10, ha='right')
    for xi, yi in zip(X, Y):
        text(ax, xi - 0.08, yi + 0.25, f'({xi:g}, {yi:g})', AX0, fs=9,
             ha='right', mono=True)
    return save(fig, '12_1_line_through_means')


def chi2_terms():
    """12.2: each residual divided by its error, squared, summed: 1 + 4 + 1."""
    fig, ax = _axes(5.6, 3.6)
    xs = np.linspace(-0.3, 2.45, 2)
    ax.plot(xs, A0 + A1 * xs, color=RES, lw=2.2, zorder=2)
    fit = A0 + A1 * X
    labels = []
    for xi, yi, fi in zip(X, Y, fit):
        r = (yi - fi) / DY
        ax.plot([xi + 0.07, xi + 0.07], [fi, yi], color=SEL, lw=2.4,
                zorder=3, solid_capstyle='butt')
        labels.append(f'{r:+g}')
    ax.errorbar(X, Y, yerr=DY, fmt='o', ms=7, color=AX0, ecolor=AX0,
                elinewidth=1.6, capsize=4, zorder=4)
    notes = [(0.1, 0.95, 'left'), (1.14, 2.95, 'left'), (1.86, 7.45, 'right')]
    for (xt, yt, ha), lab in zip(notes, labels):
        r = float(lab)
        text(ax, xt, yt, f'(y - fit) / dy = {lab}\nsquared: {r * r:g}', SEL,
             fs=9, ha=ha, mono=True)
    text(ax, 2.55, 1.35, 'chi2 = 1 + 4 + 1 = 6', TEXT, fs=10.5, ha='right',
         mono=True, weight='bold')
    text(ax, 2.55, 0.7, 'dy = 0.5 for every point', MUTED, fs=9, ha='right')
    return save(fig, '12_2_chi2_terms')


FIGURES = [line_through_means, chi2_terms]
