import { describe, expect, it } from 'vitest';
import { BODY_RADIUS, FILLET, TAB_SHOULDER, buildToastOutline } from './toastShape';

interface Segment {
  command: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
}

/** Walks the outline's M/H/V/A/Z commands into segments with absolute endpoints. */
function segmentsOf(path: string): Segment[] {
  const tokens = path.trim().split(/\s+/);
  const segments: Segment[] = [];
  let at = { x: 0, y: 0 };
  let index = 0;
  const next = (): number => Number(tokens[index++]);
  while (index < tokens.length) {
    const command = tokens[index++] as string;
    let to = at;
    if (command === 'M') to = { x: next(), y: next() };
    else if (command === 'H') to = { x: next(), y: at.y };
    else if (command === 'V') to = { x: at.x, y: next() };
    else if (command === 'A') {
      index += 5; // rx ry rotation large-arc sweep
      to = { x: next(), y: next() };
    }
    if (command !== 'M' && command !== 'Z') segments.push({ command, from: at, to });
    at = to;
  }
  return segments;
}

const PILL = { Wt: 180, Ht: 42 };
const W = 400;

describe('buildToastOutline', () => {
  // Every overhang from none (a message narrower than the title) to well past the full joint, and
  // every height from a sliver (the birth) to a settled multi-line body — both anchors.
  const overhangs = [0, 0.5, 3, 8, 15, BODY_RADIUS + FILLET - 1, BODY_RADIUS + FILLET, TAB_SHOULDER, 120];
  const heights = [1, 6, 20, 60, 140];

  for (const align of ['left', 'right'] as const) {
    for (const overhang of overhangs) {
      for (const bodyH of heights) {
        it(`${align}: never doubles back (overhang ${overhang}, body ${bodyH})`, () => {
          const bodyW = PILL.Wt + overhang;
          const box = align === 'right' ? W : bodyW;
          const totalH = PILL.Ht + bodyH;
          const segments = segmentsOf(buildToastOutline(box, PILL.Ht, PILL.Wt, bodyW, totalH, align));
          // The outline is drawn CLOCKWISE: an edge along the top half runs rightwards and one along
          // the bottom runs leftwards. The 2026-12-08 wedge was a top edge running LEFT — the body's
          // corner overshooting the pill's edge and the path coming back to it.
          for (const segment of segments.filter((s) => s.command === 'H')) {
            if (segment.from.y <= PILL.Ht) expect(segment.to.x).toBeGreaterThanOrEqual(segment.from.x);
            else expect(segment.to.x).toBeLessThanOrEqual(segment.from.x);
          }
          // And nothing leaves the surface box.
          const left = align === 'right' ? box - bodyW : 0;
          for (const { to } of segments) {
            expect(to.x).toBeGreaterThanOrEqual(left - 1e-9);
            expect(to.x).toBeLessThanOrEqual(box + 1e-9);
            expect(to.y).toBeGreaterThanOrEqual(0);
            expect(to.y).toBeLessThanOrEqual(totalH + 1e-9);
          }
        });
      }
    }
  }

  it('a body exactly as wide as the pill continues its edge STRAIGHT down — no joint at all', () => {
    // The image-13 case: a short message under a long title. The free side is one vertical edge.
    const path = buildToastOutline(PILL.Wt, PILL.Ht, PILL.Wt, PILL.Wt, PILL.Ht + 60, 'right');
    expect(path).toContain(`V ${PILL.Ht} A 0 0 0 0 1 0 ${PILL.Ht} H 0 A 0 0 0 0 0 0 ${PILL.Ht} V 12`);
  });

  it('a full shoulder draws the whole joint: a 16px corner and a 13px fillet', () => {
    const bodyW = PILL.Wt + TAB_SHOULDER;
    const path = buildToastOutline(bodyW, PILL.Ht, PILL.Wt, bodyW, PILL.Ht + 60, 'left');
    expect(path).toContain(`A ${FILLET} ${FILLET} 0 0 0 ${PILL.Wt + FILLET} ${PILL.Ht}`);
    expect(path).toContain(`A ${BODY_RADIUS} ${BODY_RADIUS} 0 0 1 ${bodyW} ${PILL.Ht + BODY_RADIUS}`);
  });

  it('draws only the pill while the body is barely there', () => {
    for (const align of ['left', 'right'] as const) {
      const path = buildToastOutline(W, PILL.Ht, PILL.Wt, PILL.Wt, PILL.Ht + 0.5, align);
      expect(segmentsOf(path).every(({ to }) => to.y <= PILL.Ht)).toBe(true);
    }
  });
});
