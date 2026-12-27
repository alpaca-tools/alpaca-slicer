/** What lies around on the mat: a spool, calipers, a screwdriver, a cube, nuts and a hexagon key. */

import { text } from './letters.ts';
import { T } from './mat.ts';
import {
  abs,
  atan2,
  box,
  cos,
  drum,
  egg,
  hypot,
  join,
  line,
  max,
  min,
  mix,
  PI,
  rect,
  sin,
  slab,
  smooth,
  type V,
  without,
} from './shapes.ts';

/** A spool that lies flat: r is how far from its middle. */
const PLA = text('PLA', 5.4);
const FLANGE = 21.5,
  CORE = 16.5,
  TALL = 17;
export function spool(p: V): number {
  const [x, y, z] = p,
    r = hypot(x, y),
    a = atan2(y, x);
  const low = drum(p, [0, 0, 0.8], FLANGE, 1.6, 0.5);
  // Wound filament: rings that wander up a little.
  const turn = z * 3.4 + a;
  const wound = max(
    (r - CORE - 0.55 * abs(sin(turn / 2))) * 0.85,
    abs(z - TALL / 2) - TALL / 2 + 1,
  );
  // The upper flange grows out at 45°.
  const cone = max(
    (r - CORE - (z - (TALL - 2.4 - (FLANGE - CORE)))) * 0.7,
    z - TALL + 1,
    r - FLANGE + 0.2,
  );
  let all = min(low, wound, cone, drum(p, [0, 0, TALL - 1.2], FLANGE, 1.2, 0.4));
  if (z > TALL - 4) {
    // Three windows, a hub, and letters between them.
    const sector = (2 * PI) / 3,
      w = a - PI - sector * Math.round((a - PI) / sector);
    const ay = r * sin(w);
    const window = max(abs(r - 13) - 4, abs(ay) - 5.5, TALL - 2 - z);
    all = without(0.4, all, window);
    all = min(
      all,
      slab(abs(r - 7) - 0.6, z, TALL - 1, TALL + 0.7),
      slab(abs(r - 20.2) - 0.55, z, TALL - 1, TALL + 0.7),
    );
    // The letters stand on the side opposite to a window, where they are read from the front.
    all = min(all, max(PLA.at(y, 13.6 - x) - 0.55, z - TALL - 0.7, TALL - 1 - z));
  }
  return max(all, -max(r - 5, 3 - z));
}

/** Calipers that lie flat, 100 long, open by a little. */
const DIGITS = text('0 20', 3.6);
export function calipers(p: V): number {
  const [x, y, z] = p;
  // The beam with its scale.
  let beam = slab(rect(x, y, 47, 4.2, 1), z, -1, 2.6);
  if (abs(z - 2.6) < 2 && abs(y) < 6) {
    const n = Math.round(x / 2),
      long = n % 5 === 0 ? 3.4 : 2;
    beam = max(
      beam,
      -max(abs(x - n * 2) - 0.42, y + 4.2 - long - 0.6, -3.6 - y, 2 - z, abs(x) - 45),
    );
  }
  // The fixed jaw at the front end, with its tips.
  // u: away from the edge where the jaws meet, v: towards the tip.
  const jaw = (u: number, v: number) =>
    max(-u, u - 7.5 + max(v - 8, 0) * 0.36, v - 18.5, -v - 2) * 0.9;
  const small = (u: number, v: number) => max(-u, u - 4.4 + max(v - 5, 0) * 0.42, v - 12, -v) * 0.9;
  const fixed = min(jaw(x - 37, -y), small(x - 37, y));
  const slide = min(jaw(31 - x, -y), small(31 - x, y));
  const fix = slab(fixed + 0.3, z, -1, 3.2) - 0.3;
  const moving = slab(slide + 0.3, z, -1, 3.2) - 0.3;
  // The slider with a display, two buttons and a wheel for the thumb.
  let block = slab(rect(x - 14, y, 17.5, 6.6, 1.6) + 0.4, z, -1, 4.8) - 0.4;
  if (z > 2) {
    block = max(block, -max(rect(x - 11, y + 0.6, 9, 3.6, 0.6), 4.4 - z));
    block = min(block, slab(DIGITS.at(11 - x, y + 0.6) - 0.45, z, 3, 5.2));
    block = min(
      block,
      slab(hypot(x - 24, y - 2.6) - 1.5, z, 3, 5.9),
      slab(hypot(x - 24, y + 2.6) - 1.5, z, 3, 5.9),
    );
  }
  const wheel = slab(
    hypot(x + 0.6, y + 8) - 3.4 + 0.25 * sin(atan2(y + 8, x + 0.6) * 14),
    z,
    -1,
    3.8,
  );
  return min(beam, fix, moving, block, wheel);
}

/** A screwdriver that lies along x: flutes in the handle, a round shaft and a flat blade. */
export function screwdriver(p: V): number {
  const [x, y, z] = p,
    up = 5;
  const a = atan2(z - up, y),
    r = hypot(y, z - up);
  // The handle swells twice; six flutes run along it.
  const wide =
    6.4 +
    0.8 * cos((x + 22) * 0.27) -
    1.6 * smooth(-15, -11, x) +
    1.2 * smooth(-11, -8.5, x) * (1 - smooth(-8, -6, x));
  const flute = 0.8 * smooth(-34, -30, x) * (1 - smooth(-17, -14, x)) * max(0, cos(a * 6));
  const handle = max((r - wide + flute) * 0.9, abs(x + 22) - 16);
  const cap = egg(p, [-36, 0, up], [4.5, 5.6, 5.6]);
  // Below its middle the shaft goes straight down to the mat.
  const shaft = max(hypot(y, max(z - up, 0)) - 2, abs(x - 5.5) - 14.5);
  const flat = smooth(20, 28, x);
  const blade = max(abs(y) - mix(2, 3.1, flat), z - up - mix(2, -3.2, flat), abs(x - 26) - 6) * 0.9;
  return min(join(1.4, handle, cap), shaft, blade);
}

/** The cube every maker knows, with a letter on each side. */
const [LX, LY, LZ] = ['X', 'Y', 'Z'].map((c) => text(c, 8));
const HALF = 7.5;
export function cube(p: V): number {
  const body = box(p, [0, 0, HALF - 0.5], [HALF, HALF, HALF + 0.5], 0.7);
  if (body > 2) return body;
  const [x, y, z] = p,
    m = HALF - 0.2;
  const cut = min(
    max(LX.at(x > 0 ? y : -y, z - m) - 0.95, HALF - 1 - abs(x)),
    max(LY.at(y > 0 ? -x : x, z - m) - 0.95, HALF - 1 - abs(y)),
    max(LZ.at(y, -x) - 0.95, 2 * HALF - 1 - z),
  );
  return without(0.4, body, cut);
}
export const nut = (p: V, r: number, h: number) => {
  const x = abs(p[0]),
    y = abs(p[1]);
  const six = max(x * 0.866 + y * 0.5, y) - r;
  return max(
    slab(six, p[2], -1, h),
    (hypot(p[0], p[1]) - r * 1.12 + (p[2] - h) * 1.2) * 0.64,
    -max(hypot(p[0], p[1]) - r * 0.52, 0.4 - p[2]),
  );
};

/** The loose end of the filament, on its way over the mat. */
const STRAND = Array.from({ length: 15 }, (_, i) => {
  const t = i / 14;
  return [34 - 40 * t + 3 * sin(t * 7), -47 + 5.5 * sin(t * 6.3 + 0.4) * (1 - 0.3 * t)];
});
export const strand = (p: V) => {
  let d = 99;
  for (let i = 0; i < 14; i++)
    d = min(d, line(p[0], p[1], STRAND[i][0], STRAND[i][1], STRAND[i + 1][0], STRAND[i + 1][1]));
  return hypot(d, max(p[2] - T - 0.3, 0)) - 1.05;
};
/** A hexagon key, bent at a right angle. */
export const key = (p: V) => {
  const bar = (u: number, v: number) => max(abs(u) * 0.866 + abs(v) * 0.5, abs(v)) - 1.25;
  const z = p[2] - 1;
  return min(max(bar(z, p[1]), abs(p[0]) - 12), max(bar(z, p[0] + 11.4), abs(p[1] - 4) - 5.2));
};
