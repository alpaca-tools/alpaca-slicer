/** The alpaca with its glasses and its blanket. It looks along +x. */

import { T } from './mat.ts';
import {
  abs,
  atan2,
  ball,
  box,
  chance,
  clamp,
  common,
  cos,
  egg,
  floor,
  hypot,
  join,
  max,
  min,
  mix,
  near,
  PI,
  rect,
  rod,
  sin,
  slab,
  smooth,
  turnY,
  turnZ,
  unit,
  type V,
  without,
} from './shapes.ts';
import { fleeceOn } from './wool.ts';

/** How far it lies ahead of the middle and to the side, so that the printer has room beside it. */
const SIDE = 7,
  AHEAD = 3;
/** Where the head turns on the neck, how far it is turned and tilted, and how much larger than drawn it is. */
const HEAD: V = [24, 0, 103],
  LOOK = (-14 * PI) / 180,
  NOD = (-5 * PI) / 180,
  BIG = 1.2;

/** The blanket: middle, half its width, half its length over the back, the axis and the radius it is laid around, its thickness. */
const CLOTH = { x: -30, wide: 19, long: 46, axis: 26, round: 38, thick: 3.3 };

/** The body without wool; p[1] is mirrored. */
function trunk(p: V): number {
  return join(
    9,
    egg(p, [-28, 0, 23], [43, 33, 41]),
    egg(p, [0, 0, 26], [25, 27, 40]),
    egg(p, [-44, 21, 20], [25, 15.5, 25]),
    // Between the arms it reaches the ground.
    rod(p, [10, 0, 6], [27, 0, 4], 12, 9),
  );
}
const NECK: Array<[V, number]> = [
  [[2, 0, 46], 22],
  [[13, 0, 65], 17.8],
  [[20, 0, 83], 15.8],
  [[23, 0, 98], 16],
];
function neck(p: V): number {
  let d = 99;
  for (let i = 0; i + 1 < NECK.length; i++)
    d = join(6, d, rod(p, NECK[i][0], NECK[i + 1][0], NECK[i][1], NECK[i + 1][1]));
  return d;
}
const tail = (p: V) =>
  join(5, rod(p, [-60, 0, 45], [-70, 0, 29], 6.6, 9), rod(p, [-70, 0, 29], [-73, 0, 6], 9, 5));
/** Upper arms, that lie forward and end in a cuff above the foot. */
const sleeve = (p: V) =>
  join(
    4,
    rod(p, [6, 15, 18], [30, 14.5, 12], 14, 11),
    rod(p, [30, 14.5, 12], [41, 14.5, 10], 11, 9.4),
  );
const knee = (p: V) => egg(p, [-24, 32, 11], [15, 9, 13]);

/** Everything with wool on it, and the way out of it. */
const fur = (p: V) => join(1.2, join(7, trunk(p), neck(p), sleeve(p), knee(p)), tail(p));

/** Large curls on the rump, smaller ones on the sleeves, strands that hang from the neck, the shoulders and the tail. */
const isTail = (p: V) => p[0] < -60 && tail([p[0], abs(p[1]), p[2]]) < 1.5;
const isSleeve = (p: V) => p[0] > 12 && p[2] < 27 && sleeve([p[0], abs(p[1]), p[2]]) < 1.5;
const lockSize = (p: V) => {
  const m: V = [p[0], abs(p[1]), p[2]],
    low = smooth(30, 10, p[2]),
    high = smooth(50, 80, p[2]),
    front = smooth(CLOTH.x - 8, CLOTH.x + 8, p[0]);
  const onTail = p[0] < -50 ? smooth(4, 0.5, tail(m)) * smooth(-56, -62, p[0]) : 0;
  const onSleeve = p[0] > 8 && p[2] < 34 ? smooth(4, 0.5, sleeve(m)) * smooth(10, 18, p[0]) : 0;
  return mix(mix(mix(14.5 - 3.5 * low, 14.5 - 3 * high, front), 10, onTail), 11.5, onSleeve);
};
const COAT = fleeceOn(
  (p) => fur([p[0], abs(p[1]), p[2]]),
  lockSize,
  (p) => isTail(p) || (p[0] > CLOTH.x && !isSleeve(p)),
  [-90, -50, 0],
  [60, 50, 110],
  90000,
  7,
);

function wool(p: V, at: V): number {
  const d = fur(p);
  if (abs(d) > 8) return d;
  // Flatter where the body leans out, so that it prints without supports.
  const down = (d - fur([p[0], p[1], p[2] + 0.3])) / 0.3,
    high =
      0.25 *
      lockSize(p) *
      (1 - 0.5 * smooth(0.25, 0.8, down)) *
      (1 - 0.7 * smooth(35, 42, p[0]) * smooth(30, 20, p[2]));
  return d + 1 - high * COAT.at(at);
}

// ---- the blanket on its back ----

/** A picture of stitches, soft at the edges: 1 on a stitch, 0 beside. u to the right, v down, in stitches. */
function stitches(rows: readonly string[], u: number, v: number): number {
  const at = (i: number, j: number) => (rows[j]?.[i] === '#' ? 1 : 0);
  const i = floor(u - 0.5),
    j = floor(v - 0.5);
  const a = smooth(0.2, 0.8, u - 0.5 - i),
    b = smooth(0.2, 0.8, v - 0.5 - j);
  return mix(mix(at(i, j), at(i + 1, j), a), mix(at(i, j + 1), at(i + 1, j + 1), a), b);
}
const LLAMA = [
  '.#.#.......',
  '.###.......',
  '####.......',
  '.###.....#.',
  '..##....##.',
  '..#######..',
  '..#######..',
  '..#######..',
  '..#.#.#.#..',
  '..#.#.#.#..',
];
const CROSS = [
  '....###....',
  '....###....',
  '..#######..',
  '..##...##..',
  '###.....###',
  '###..#..###',
  '###.....###',
  '..##...##..',
  '..#######..',
  '....###....',
  '....###....',
];
const saw = (v: number) => abs(v - floor(v) - 0.5) * 2;
/** 1 on a line, `half` to either side of 0, and 0 beside it. */
const ridge = (v: number, half: number) => smooth(0.45, -0.45, abs(v) - half);

function tassel(p: V, top: V): number {
  const t = top[2] - p[2],
    x = p[0] - top[0],
    y = p[1] - top[1],
    a = hypot(x, y),
    length = 13,
    r = 3.2;
  const skirt = max(
    a - mix(r * 0.55, r, smooth(0, length * 0.7, t)) + 0.35 * (0.5 + 0.5 * cos(atan2(y, x) * 9)),
    -t,
    (t - length + a * 0.8) * 0.78,
  );
  return min(join(0.6, hypot(a, t) - r * 0.75, skirt), hypot(max(a - r * 0.5, 0), t - 2.2) - 0.9);
}
/** Where the corners of the blanket lie on the wool. */
const CORNERS: V[] = [-1, 1].map((end): V => {
  const x = CLOTH.x + end * (CLOTH.wide - 1.5),
    a = (CLOTH.long + 1) / CLOTH.round;
  let r = 30;
  const at = (): V => [x, sin(a) * r, CLOTH.axis + cos(a) * r];
  for (let i = 0; i < 40; i++) r += (CLOTH.thick - fur(at())) * 0.8;
  return at();
});

/** p[1] is mirrored, `left` says on which side it is. */
function blanket(p: V, left: boolean): number {
  const { x, wide, long, axis, round, thick } = CLOTH;
  const u = p[0] - x;
  if (abs(u) > wide + 8 || p[2] < 14) return max(abs(u) - wide - 3, 16 - p[2]);
  const d = fur(p);
  if (d > 9) return d - 5;
  const s = atan2(p[1], p[2] - axis) * round;
  const wave = 0.7 * sin(u * 0.45 + 1) * smooth(20, long, s),
    a = abs(u),
    edge = a - wide,
    px = 1.7;
  // The pattern: a hem, zigzags along both sides, an alpaca on each flank and a stepped cross on the back.
  let h = 0.85 * max(smooth(wide - 2.6, wide - 1.8, a), smooth(long - 2.6, long - 1.8, s));
  if (h === 0 && d < 7) {
    h = max(
      0.8 * ridge((a - 14 - (saw(s / 6.6) - 0.5) * 3.2) * 0.72, 0.6),
      0.75 * ridge(a - 10.7, 0.55),
    );
    if (a < 10)
      h = max(
        h,
        0.85 * stitches(CROSS, u / px + 5.5, s / px + 5.5),
        0.85 * stitches(LLAMA, (left ? -u : u) / px + 5.5, (s - 15.6) / px),
        0.75 * ridge(s - 12.6, 0.55),
        0.75 * ridge(s - 35.4, 0.55),
        0.8 * ridge((s - 39.6 - (saw(u / 6.7) - 0.5) * 3.4) * 0.7, 0.6),
      );
  }
  const cloth = common(0.8, common(0.8, max(d - thick - wave - h, -d - 2), edge), s - long);
  // The fringe below: strands, each ending where it likes.
  const f = (u + wide) / 2.7,
    i = floor(f),
    t = abs(f - i - 0.5) * 2,
    end = long + 7 + 1.6 * chance(i, left ? 1 : 2, 3);
  const strand = max(
    d - thick - wave + 0.2 + t * t + max(0, s - end + 2.6) * 1.1,
    -d - 2,
    edge + 0.5,
    s - end,
    long - 1 - s,
  );
  return min(
    cloth,
    strand,
    ...CORNERS.map((c) => near(p, [c[0], c[1], c[2] - 6], 10, () => tassel(p, c))),
  );
}

/** A foot that points along x from the origin: two toes with a nail each. */
function foot(p: V): number {
  const y = abs(p[1]),
    q: V = [p[0], y, p[2]];
  const toe = join(
    2.5,
    egg(q, [8, 3.9, 3.6], [10, 4.4, 6.4]),
    egg(q, [13, 4.1, 2.6], [6.8, 3.9, 5.4]),
  );
  const all = join(4, toe, rod(p, [-8, 0, 5], [5, 0, 5], 7.6, 6.8));
  // The split between the toes, and a line that sets off the nail.
  const split = rod(q, [8.5, 0, 9.6], [22, 0, 3], 0.9, 1.3);
  const groove = max(
    abs(p[0] - 14.4 + (p[2] - 3) * 0.5 - abs(y - 4.1) * 0.35) * 0.85 - 0.5,
    -all - 0.8,
  );
  return without(0.8, without(0.4, all, groove), split);
}

// ---- the alpaca: its head, seen from where it turns on the neck, at 1/BIG of its size; p[1] is mirrored ----

/** One lens: the middle and half the size of the rim, how thick it is, and how far it is turned out. */
const LENS: V = [22.6, 11, 5.4],
  RIM_Y = 9.9,
  RIM_Z = 8.3,
  RIM = 2.75,
  DEEP = 1.75,
  WRAP = (9 * PI) / 180;

function face(p: V): number {
  const skull = join(
    5,
    egg(p, [3, 0, 2], [17, 15, 15.5]),
    // The snout: a wedge that ends in a blunt, soft nose.
    rod(p, [8, 0, -1.5], [25, 0, -3.4], 11, 7.9),
    egg(p, [27.4, 0, -4], [8.8, 9, 8]),
    rod(p, [14, 0, 5], [27, 0, 0.9], 6, 5),
    // Temples for the arms of the glasses.
    egg(p, [7, 11.5, 4], [12.5, 7.4, 10]),
  );
  // Cheeks that run into the jaw, with a cheekbone that carries the glasses, and a brow behind their upper bar.
  const cheeks = join(
    7,
    egg(p, [9, 10, -6.6], [11, 7.6, 9]),
    rod(p, [2, 0, -17], [25.5, 0, -6], 12.5, 7),
  );
  const bone = rod(p, [18.7, 5, -5.8], [16.8, 15.4, -5.8], 4.4, 4.1);
  const lip = egg(p, [27, 0, -10.2], [7.6, 6.6, 3.6]);
  const brow = min(
    rod(p, [19.8, 5, 11.1], [17.1, 16.8, 10.7], 2.8),
    rod(p, [19.8, 0, 11.6], [19.8, 5, 11.1], 2.8),
  );
  return join(2.5, join(5.5, skull, cheeks, bone), lip, brow);
}

function glasses(p: V): number {
  const q = turnZ(p, -WRAP, [LENS[0], 1.5, 0]);
  const y = q[1] - LENS[1],
    z = q[2] - LENS[2],
    x = q[0] - LENS[0];
  const out = rect(y, z - 0.5, RIM_Y, RIM_Z + 0.5, 3.4);
  // The upper bar of the frame is the heaviest, and its underside rises to the front, so that nothing hangs.
  const hole = max(
    rect(y, z - 0.7, RIM_Y - RIM, RIM_Z - RIM + 0.7, 2.4),
    (z - (RIM_Z - RIM - 1.3) - (x + DEEP) * 0.77) * 0.79,
  );
  const rim = max(
    common(0.9, slab(out + 0.6, x, -DEEP + 0.6, DEEP - 0.6) - 0.6, -hole),
    0.72 * (x + 0.4 - (z + RIM_Z)),
  );
  const bridge = rod(p, [LENS[0] - 0.4, -2, LENS[2] + 3.8], [LENS[0] - 0.4, 2, LENS[2] + 3.8], 1.8);
  // The arm lies on the temple and goes behind the ear. Two rivets hold its hinge.
  // Behind the rim the hinge rises, for the same reason.
  const hinge = max(
    box(q, [LENS[0] - 1.6, LENS[1] + RIM_Y - 0.9, LENS[2] + 3.8], [2.8, 1.5, 2.1], 0.6),
    0.72 * (-DEEP - x - (z - 1.4)),
  );
  const rivets = hypot(hypot(y - RIM_Y + 2, abs(z - 3.8) - 1.4), x - DEEP) - 0.75;
  const side = 19.3 - (20 - p[0]) * 0.11 - 0.03 * max(-2 - p[0], 0) ** 2;
  // Its underside slants down to the head, so that it stands on the wool.
  const arm = max(
    box([p[0], p[1] - side, p[2]], [4.5, 0, LENS[2] + 3.8], [16.5, 1.3, 1.9], 0.6),
    0.72 * (p[1] - side - 0.4 - (p[2] - LENS[2] - 2.1)),
  );
  const wedge = max(
    p[1] - side - 0.7,
    side - 5 - p[1],
    p[0] - 12,
    -11.5 - p[0],
    p[2] - LENS[2] - 3.8,
    0.72 * (p[1] - side - 0.4 - (p[2] - LENS[2] - 2.1)),
  );
  return min(rim, bridge, hinge, rivets, arm, wedge);
}

/** An ear: like a banana, bent in and forward at the tip, hollow in front. */
const EAR = { root: 7, widest: 19, tip: 38 };
function ear(p: V): number {
  return near(
    p,
    [-4, 14, 23],
    21,
    () => {
      const { root, widest, tip } = EAR,
        t = clamp((p[2] - root) / (tip - root)),
        up = max(p[2] - widest, 0);
      const cy = 10.6 + 8 * sin(t * 1.9) - 2.6 * t ** 3,
        cx = -4.4 - 2 * t + 4.2 * t * t;
      const wide = mix(4.6, 6.6, sin((clamp((p[2] - root) / (widest - root)) * PI) / 2)),
        deep = mix(3.8, 2.6, t);
      const q: V = [p[0] - cx, p[1] - cy, up];
      // Hollow in front, running out towards the tip and the root.
      const from = deep + 0.4 + 1.5 * smooth(0.7, 0.98, t) + 1.4 * smooth(0.3, 0.08, t);
      const hole = max(
        egg(q, [from, 0, 0], [deep + 0.5, wide - 1.5, tip - widest - 2.7]) * 0.85,
        9 - p[2],
      );
      return without(0.7, egg(q, [0, 0, 0], [deep, wide, tip - widest]) * 0.88, hole);
    },
    4,
  );
}

const hood = (p: V) =>
  join(
    5,
    egg(p, [-3.5, 0, 1], [14.5, 15.8, 18]),
    egg(p, [-0.5, 11.8, -8.5], [10.5, 7.4, 12]),
    rod(p, [-3, 0, -22], [15, 0, -12.5], 13.6, 9.3),
  );
/** The cap of wool between the ears, down to the arms of the glasses, with a tuft that falls over the forehead and rests on the frame. */
const tuft = (p: V) =>
  join(
    5,
    egg(p, [2.5, 0, 19.5], [14.5, 14, 12.5]),
    egg(p, [12, 0, 18.4], [8.6, 11.6, 7.6]),
    egg(p, [0, 0, 9.5], [14.6, 16.6, 10]),
    rod(p, [17, 4, 13.4], [13.2, 15.8, 12], 3.3, 3),
  );

const mane = (p: V) => join(3, hood(p), tuft(p));
const CURLS = fleeceOn(
  (p) => mane([p[0], abs(p[1]), p[2]]),
  (p) => 9.6 - 1.2 * smooth(6, 16, p[0]),
  (p) => p[2] < 7 || (p[2] < 16 && p[0] > 5 && abs(p[1]) > 9.5),
  [-30, -30, -45],
  [36, 30, 40],
  60000,
  3,
);

const EYE: V = [14.9, 10.4, 4.6],
  BALL = 6.7,
  GAZE = unit([1, 0.06, 0.02]);
/** Along the way that the eye looks: the middle of the pupil on the ball. */
const PUPIL: V = [EYE[0] + GAZE[0] * BALL, EYE[1] + GAZE[1] * BALL, EYE[2] + GAZE[2] * BALL];

function eyes(p: V, left: boolean): number {
  const eyeball = ball(p, EYE, BALL);
  if (eyeball > 4) return eyeball;
  // A wide iris, hollowed out, and a glint at its upper edge, on the same side in both eyes.
  const bowl = ball(
    p,
    [PUPIL[0] + GAZE[0] * 1.2, PUPIL[1] + GAZE[1] * 1.2, PUPIL[2] + GAZE[2] * 1.2],
    4.3,
  );
  const gy = PUPIL[1] + (left ? 1.8 : -1.8),
    gz = PUPIL[2] + 2.2;
  const glint = rod(p, [PUPIL[0] - 2.8, gy, gz - 1.1], [PUPIL[0] - 1.35, gy, gz], 1.3, 1.6);
  const eye = min(without(0.9, eyeball, bowl), glint);
  // Heavy upper lids, soft lower ones.
  const lid = common(
    0.6,
    ball(p, EYE, BALL + 1.1),
    0.92 * (EYE[2] + 5.2 - p[2]) + 0.3 * (p[0] - EYE[0] - 5) - 0.12 * (p[1] - EYE[1]),
  );
  const under = common(0.6, ball(p, EYE, BALL + 0.8), p[2] - EYE[2] + 4.9);
  return join(0.9, eye, lid, under);
}

function head(p: V, real: V): number {
  let front = face(p);
  if (abs(front) < 8) {
    const socket = egg(p, [20.5, 11, 5], [5.4, 7.4, 6.6]);
    // Above the eye the brow comes forward step by step, up to the bar of the glasses, so that nothing hangs.
    front = join(
      2,
      without(1.5, front, socket),
      rod(p, [16.6, 5, 9.4], [13.8, 16.6, 8.8], 2.5),
      rod(p, [18.6, 4, 11], [15.4, 17.6, 10.6], 2.6),
    );
    // Nostrils, the split of the upper lip, and a smile that climbs around the snout: cut to an even depth.
    const nostril = rod(p, [36.6, 1.9, -1], [33, 5.2, 1.9], 0.9, 1.8);
    const smile = -8.6 + 0.05 * (36 - p[0]) ** 2,
      deep = -front - 1.3;
    const mouth = max(abs(p[2] - smile) * 0.8 - 0.85, deep, 25.6 - p[0]);
    const corner = ball(p, [25.8, 9.6, smile], 1.3);
    front +=
      1.3 *
      (1 - smooth(0.2, 1.7, p[1])) *
      smooth(-0.8, -3.4, p[2]) *
      smooth(smile - 0.5, smile + 0.5, p[2]) *
      smooth(28, 32, p[0]);
    front = without(1.6, front, min(nostril, mouth, corner));
  }
  let hair = mane(p);
  if (abs(hair) < 7) {
    const down = (hair - mane([p[0], p[1], p[2] + 0.3])) / 0.3;
    hair += 0.8 - 2.5 * (1 - 0.65 * smooth(0.25, 0.8, down)) * CURLS.at(real);
  }
  return min(join(1.2, front, hair, ear(p), eyes(p, real[1] > 0)), glasses(p));
}

export function alpaca(real: V): number {
  const at: V = [real[0] - AHEAD, real[1] - SIDE, real[2]];
  const p: V = [at[0], abs(at[1]), at[2]];
  const body = near(p, [-10, 0, 40], 90, () => {
    const feet = min(
      foot([p[0] - 41, p[1] - 14.5, p[2] - T]),
      foot(turnZ([p[0] + 14, p[1] - 33.5, p[2] - T], -0.12)),
    );
    return min(join(1.6, wool(p, at), feet), blanket(p, at[1] > 0));
  });
  const top = near(at, [36, 4, 112], 58, () => {
    const h = turnY(
      turnZ([(at[0] - HEAD[0]) / BIG, at[1] / BIG, (at[2] - HEAD[2]) / BIG], -LOOK),
      NOD,
    );
    return head([h[0], abs(h[1]), h[2]], h) * BIG;
  });
  return join(3, body, top);
}
