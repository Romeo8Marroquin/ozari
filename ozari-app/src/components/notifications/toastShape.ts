/**
 * The toast's OUTLINE — a title pill fused to a wider body (the "folder tab"), as one SVG path that
 * serves both the `clip-path` and the focus ring. Pure geometry, so every width the toast can take
 * is testable without a layout engine.
 */

export const TAB_RADIUS = 12;
export const BODY_RADIUS = 16;
export const FILLET = 13;

/**
 * How far the body must reach past the pill for the JOINT to show whole: the body's convex corner,
 * the concave fillet into the pill, and a short flat shelf between them so the two curves read as a
 * tab rather than an S-bend. The toast's minimum width is the pill plus this (capped by its host),
 * so a short message under a long title still gets the full tab shape (owner, 2026-12-08).
 */
export const TAB_SHOULDER = BODY_RADIUS + FILLET + 8;

/**
 * Builds the outline. It's parameterized by the current body width (`bodyW`) AND total height, both
 * anchored to the pill's corner, so the body literally unfolds out of the pill (width + height) and
 * folds back into it — that's what makes the enter/exit read as one integrated element.
 *
 * `W` is the surface box width (the final/full body width); the body is drawn against the anchored
 * edge (right edge `W` for right-align, left edge `0` for left-align).
 *
 * ⚠️ **The joint must fit in the overhang.** The body's top corner and the fillet are laid side by
 * side in the strip the body reaches past the pill (`bodyW − Wt`). The fillet used to shrink to fit
 * while the corner kept its full 16px, so a body barely wider than the pill (a short message under a
 * long title, and every frame of the birth) drew its corner PAST the pill's edge and the outline
 * doubled back into a sharp empty wedge (2026-12-08). Both now scale by the same factor, so the
 * joint morphs continuously from a straight edge (no overhang) to the full tab — and a clockwise
 * outline whose top edges always run rightwards cannot cross itself.
 */
export function buildToastOutline(
  W: number,
  Ht: number,
  Wt: number,
  bodyW: number,
  totalH: number,
  align: 'left' | 'right',
): string {
  const bodyH = Math.max(0, totalH - Ht);
  const rt = Math.min(TAB_RADIUS, Wt / 2, Ht / 2);

  // While the body is barely there, draw just the rounded pill.
  if (bodyH < 0.75) {
    const x0 = align === 'right' ? W - Wt : 0;
    const x1 = align === 'right' ? W : Wt;
    return (
      `M ${x0 + rt} 0 H ${x1 - rt} A ${rt} ${rt} 0 0 1 ${x1} ${rt} V ${Ht - rt} ` +
      `A ${rt} ${rt} 0 0 1 ${x1 - rt} ${Ht} H ${x0 + rt} A ${rt} ${rt} 0 0 1 ${x0} ${Ht - rt} ` +
      `V ${rt} A ${rt} ${rt} 0 0 1 ${x0 + rt} 0 Z`
    );
  }

  const w = Math.max(bodyW, Wt);
  // The two bottom corners.
  const rb = Math.min(BODY_RADIUS, w / 2, bodyH / 2);
  // The joint: corner `a` + fillet `f` scaled TOGETHER to fit the overhang (see the ⚠️ above), the
  // corner also within half the body's height, the fillet below the pill's own top corner.
  const scale = Math.min(1, (w - Wt) / (BODY_RADIUS + FILLET));
  const a = Math.min(BODY_RADIUS * scale, bodyH / 2);
  const f = Math.min(FILLET * scale, bodyH, Ht - rt);

  if (align === 'left') {
    // Pill spans [0, Wt]; body spans [0, w] (extends right of the pill).
    return (
      `M ${rt} 0 H ${Wt - rt} A ${rt} ${rt} 0 0 1 ${Wt} ${rt} V ${Ht - f} ` +
      `A ${f} ${f} 0 0 0 ${Wt + f} ${Ht} H ${w - a} A ${a} ${a} 0 0 1 ${w} ${Ht + a} ` +
      `V ${totalH - rb} A ${rb} ${rb} 0 0 1 ${w - rb} ${totalH} H ${rb} A ${rb} ${rb} 0 0 1 0 ${totalH - rb} ` +
      `V ${rt} A ${rt} ${rt} 0 0 1 ${rt} 0 Z`
    );
  }

  // Pill spans [W-Wt, W]; body spans [W-w, W] (extends left of the pill).
  const bx0 = W - w;
  return (
    `M ${W - Wt + rt} 0 H ${W - rt} A ${rt} ${rt} 0 0 1 ${W} ${rt} V ${totalH - rb} ` +
    `A ${rb} ${rb} 0 0 1 ${W - rb} ${totalH} H ${bx0 + rb} A ${rb} ${rb} 0 0 1 ${bx0} ${totalH - rb} ` +
    `V ${Ht + a} A ${a} ${a} 0 0 1 ${bx0 + a} ${Ht} H ${W - Wt - f} A ${f} ${f} 0 0 0 ${W - Wt} ${Ht - f} ` +
    `V ${rt} A ${rt} ${rt} 0 0 1 ${W - Wt + rt} 0 Z`
  );
}
