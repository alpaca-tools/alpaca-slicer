/**
 * A low poly alpaca with glasses, made of few flat faces: quick to show and to slice on any computer. It lies on
 * the plate and looks to the front, along -y. Everything is symmetric, so only the half with x > 0 is written down.
 */
import { cross, dot, fuse, middleOf, type Shell, sub, touches } from './fuse.ts';
import type { V } from './shapes.ts';
import type { Mesh } from './solid.ts';

const { cos, sin, PI } = Math;

/** The measures below make one that is 181 mm high. It becomes smaller by this. */
const SCALE = 0.8;

/** Turns all faces around when they look inwards, which makes the volume negative. */
function outwards({ points, faces }: Shell): Shell {
  const volume = faces.reduce(
    (sum, [a, b, c]) => sum + dot(points[a], cross(points[b], points[c])),
    0,
  );
  return { points, faces: volume < 0 ? faces.map(([a, b, c]): V => [a, c, b]) : faces };
}

/** Skin over rings of equally many points, closed by a point or a flat face at either end. */
function loft(rings: V[][], from?: V, to?: V): Shell {
  const n = rings[0].length;
  const points = rings.flat();
  let faces: V[] = [];
  for (let r = 0; r + 1 < rings.length; r++)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const [a, b, c, d] = [r * n + i, r * n + j, (r + 1) * n + j, (r + 1) * n + i];
      faces.push([a, b, c], [a, c, d]);
    }
  const last = (rings.length - 1) * n;
  for (const [start, tip] of [
    [0, from],
    [last, to],
  ] as const) {
    const at = (i: number) => start + (start ? i % n : (n - i) % n);
    if (tip) points.push(tip);
    for (let i = 0; i < n; i++)
      if (tip) faces.push([points.length - 1, at(i), at(i + 1)]);
      else if (i > 0 && i + 1 < n) faces.push([at(0), at(i), at(i + 1)]);
  }
  const shell = outwards({ points, faces });
  faces = shell.faces;
  // Of the two ways to fold a square, the one that bulges out.
  for (let f = 0; f < (rings.length - 1) * n * 2; f += 2) {
    const all = [...new Set([...faces[f], ...faces[f + 1]])];
    const [a, c] = faces[f].filter((v) => faces[f + 1].includes(v));
    const [b] = faces[f].filter((v) => v !== a && v !== c);
    const [d] = all.filter((v) => ![a, b, c].includes(v));
    const [p, q, s] = faces[f].map((v) => points[v]);
    if (dot(cross(sub(q, p), sub(s, p)), sub(points[d], p)) <= 1e-9) continue;
    const next = faces[f][(faces[f].indexOf(b) + 1) % 3];
    const before = next === a ? c : a;
    faces[f] = [before, b, d];
    faces[f + 1] = [b, next, d];
  }
  return shell;
}

/** A ring from its half with x >= 0, which starts and ends in the middle. */
const ring = (half: V[]): V[] => [
  ...half,
  ...half
    .slice(1, -1)
    .reverse()
    .map(([x, y, z]): V => [-x, y, z]),
];

const mirrored = ({ points, faces }: Shell): Shell => ({
  points: points.map(([x, y, z]): V => [-x, y, z]),
  faces: faces.map(([a, b, c]): V => [a, c, b]),
});

// ---- the shells ----

/** Pushes every other point of the wool out and the others in, so that it gets tufts. The plate stays flat. */
const woolly = (halves: V[][], by: number): V[][] =>
  halves.map((half, r) => {
    const middle = half.reduce<V>(
      (m, p) => [0, m[1] + p[1] / half.length, m[2] + p[2] / half.length],
      [0, 0, 0],
    );
    return half.map((p, i) => {
      if (p[2] === 0) return p;
      const out = sub(p, middle),
        far = Math.hypot(...out),
        k = 1 + ((r + i) % 2 ? -0.4 : 1) * (by / far);
      return [p[0] ? out[0] * k : 0, middle[1] + out[1] * k, Math.max(middle[2] + out[2] * k, 1)];
    });
  });

/** From the rump over the shoulders and up the thick neck to the cheeks. */
// biome-ignore format: a table of points
const wool = loft(
  woolly(
    [
      [[0, 58, 50], [14, 58, 45], [23, 60, 30], [23, 60, 13], [16, 57, 0], [0, 57, 0]],
      [[0, 42, 63], [19, 43, 57], [33, 45, 37], [34, 45, 16], [26, 45, 0], [0, 45, 0]],
      [[0, 24, 67], [21, 24, 61], [36, 25, 39], [37, 26, 16], [29, 26, 0], [0, 26, 0]],
      [[0, 7, 67], [22, 7, 61], [36, 7, 39], [36, 7, 16], [29, 7, 0], [0, 7, 0]],
      [[0, -5, 72], [21, -8, 65], [33, -11, 42], [32, -14, 17], [25, -19, 0], [0, -20, 0]],
      [[0, -7, 87], [18, -10, 83], [28, -20, 65], [26, -32, 44], [16, -41, 28], [0, -44, 22]],
      [[0, -9, 102], [17, -13, 100], [25, -26, 87], [24, -40, 72], [14, -50, 60], [0, -53, 55]],
      [[0, -9, 116], [17, -14, 115], [25, -29, 104], [25, -45, 92], [15, -58, 82], [0, -61, 78]],
      [[0, -14, 132], [18, -19, 130], [31, -34, 120], [29, -51, 107], [17, -64, 94], [0, -67, 90]],
      [[0, -32, 142], [17, -35, 139], [27, -47, 125], [25, -60, 112], [15, -68, 97], [0, -70, 93]],
    ] as V[][],
    1.8,
  ).map(ring),
  [0, 65, 28],
  [0, -58, 121],
);
/** The face, that looks out of the wool. It is flat, so that the glasses stand free in front of it. */
// biome-ignore format: a table of points
const face = loft(
  ([
    [[0, -40, 142], [13, -40, 140], [23, -44, 128], [23, -50, 111], [13, -56, 101], [0, -56, 97]],
    [[0, -61, 142], [13, -61, 140], [22, -63, 128], [22, -64, 111], [13, -66, 101], [0, -66, 97]],
  ] as V[][]).map(ring),
);
/** The glasses rest at this height on the snout and the cheeks. */
const REST = 114;
// biome-ignore format: a table of points
const snout = loft(
  ([
    [[0, -52, REST], [9, -52, REST], [13, -52, 111], [13, -54, 103], [8, -56, 96], [0, -56, 94]],
    [[0, -75, REST], [9, -75, REST], [13.5, -75, 110], [13, -75, 102.5], [8, -73.5, 97], [0, -73.5, 95.5]],
    [[0, -86, 112.5], [6.5, -86, 112.5], [10, -85.5, 109.5], [9.5, -83.5, 104.5], [5.5, -82, 102], [0, -82, 101.5]],
    [[0, -90, 110.5], [4.5, -90, 110.5], [7, -89.5, 108.5], [6.5, -87.5, 106], [4, -86, 104.7], [0, -86, 104.5]],
  ] as V[][]).map(ring),
);
// biome-ignore format: a table of points
const nose = loft([
  [[-5, -85, 113.5], [5, -85, 113.5], [2, -85, 106.5], [-2, -85, 106.5]],
  [[-4, -92, 111.5], [4, -92, 111.5], [1.2, -91, 107.5], [-1.2, -91, 107.5]],
]);
// biome-ignore format: a table of points
const cheek = loft(
  [
    [[9, -57, 106], [9, -70, 106], [15, -71, 106], [20, -68, 106], [22, -61, 106], [20, -56, 106]],
    [[8, -56, REST], [8, -73, REST], [16, -75, REST], [21.5, -73.5, REST], [25, -62, REST], [22, -56, REST]],
  ],
  [13, -60, 96],
);

/** A ball of few faces: rings of `n` points at some heights from -1 to 1, each turned against the one before. */
function ball(c: V, r: V, n: number, heights: number[], turn = 0): Shell {
  const rings = heights.map((h, k) =>
    Array.from({ length: n }, (_, i): V => {
      const a = ((i + (k % 2) / 2) / n) * 2 * PI + turn,
        w = Math.sqrt(1 - h * h);
      return [c[0] + r[0] * w * cos(a), c[1] + r[1] * w * sin(a), c[2] + r[2] * h];
    }),
  );
  return loft(rings, undefined, [c[0], c[1], c[2] + r[2]]);
}
/** The mop of hair on its head. */
const mop = ball([0, -37, 138], [27, 27, 24], 8, [-0.65, -0.25, 0.2, 0.6, 0.9]);

// biome-ignore format: a table of points
const ear = loft(
  [
    [[10, -24, 141], [18, -18, 141], [25, -23, 141], [18, -27, 141]],
    [[14, -24, 158], [23, -16, 159], [31, -24, 157], [23, -21, 158]],
    [[18, -27, 170], [25, -21, 171], [30, -27, 168], [24.5, -25, 169.5]],
  ],
  [14, -30, 129],
  [21, -32, 181],
);

// biome-ignore format: a table of points
const arm = loft([
  [[6, -8, 0], [6, -8, 22], [16, -8, 30], [28, -8, 22], [29, -8, 0]],
  [[7, -36, 0], [7, -36, 15], [16.5, -36, 21], [27, -36, 15], [28, -36, 0]],
  [[8, -54, 0], [8.5, -54, 13], [17, -54, 17.5], [26, -54, 13], [27, -54, 0]],
]);
// biome-ignore format: a table of points
const hoof = loft([
  [[8.5, -52, 0], [9.5, -52, 11], [17, -52, 15], [25, -52, 11], [26, -52, 0]],
  [[9, -64, 0], [10, -63, 9], [17, -62, 12.5], [24.5, -63, 9], [25.5, -64, 0]],
  [[11.5, -72, 0], [12.5, -71, 5], [17, -70, 7], [22, -71, 5], [23, -72, 0]],
]);
const thigh = ball([27, 34, 6], [19, 26, 35], 7, [-0.17, 0.3, 0.72], 0.2);
// biome-ignore format: a table of points
const foot = loft([
  [[26, 18, 0], [27, 18, 10], [35, 18, 14], [43, 18, 10], [44, 18, 0]],
  [[28, 0, 0], [29, 0, 8], [36, 0, 11], [43, 0, 8], [44, 0, 0]],
  [[31, -9, 0], [32, -8, 4], [36.5, -7, 6], [41, -8, 4], [42, -9, 0]],
]);
// biome-ignore format: a table of points
const tail = loft(
  [
    [[-9, 54, 48], [9, 54, 48], [12, 54, 24], [9, 54, 0], [-9, 54, 0], [-12, 54, 24]],
    [[-6, 68, 42], [6, 68, 42], [11, 73, 22], [7, 69, 0], [-7, 69, 0], [-11, 73, 22]],
  ],
  undefined,
  [0, 78, 17],
);
/** A blanket on its back, whose edges run out on the wool. */
const blanket = loft(
  [10, 25, 40].map((y, i): V[] => {
    const half: V[] = [
      [0, y, 71.5 - 2 * i],
      [22.5, y, 65.5 - 2 * i],
      [39.5, y, 42],
      [40.5, y, i === 1 ? 21 : 32],
      [30, y, i === 1 ? 10 : 21],
    ];
    return [...ring([...half, [0, y, 30]])];
  }),
);

// ---- the glasses ----

/** Its frame reaches 13.8 mm down from here, just into the snout. */
const LENS: V = [15.5, -69, REST + 13.5];
/** Eight corners, `r` from the middle of the lens to each side. */
const eight = (r: number, y: number): V[] =>
  Array.from({ length: 8 }, (_, i): V => {
    const a = ((i + 0.5) / 8) * 2 * PI,
      k = r / cos(PI / 8);
    return [LENS[0] + k * cos(a), y, LENS[2] + k * sin(a)];
  });
/** An eight-sided frame with an eight-sided hole, whose upper edge is short enough to print in mid-air. */
function frame(): Shell {
  const hole = (y: number) =>
    eight(10, y).map(([x, , z]): V => [z > LENS[2] + 9 ? LENS[0] + (x - LENS[0]) * 0.7 : x, y, z]);
  const rings = [hole(-66), eight(13.8, -66), eight(13.8, -73), hole(-73)];
  const faces: V[] = [];
  for (let r = 0; r < 4; r++)
    for (let i = 0; i < 8; i++) {
      const next = (r + 1) % 4;
      const [a, b] = [r * 8 + i, r * 8 + ((i + 1) % 8)];
      faces.push([a, b, next * 8 + ((i + 1) % 8)], [a, next * 8 + ((i + 1) % 8), next * 8 + i]);
    }
  return outwards({ points: rings.flat(), faces });
}
// biome-ignore format: a table of points
const bridge = loft([
  [[-4, -58, 135], [4, -58, 135], [4, -58, 113], [-4, -58, 113]],
  [[-4, -73, 135], [4, -73, 135], [4, -73, 126], [-4, -73, 126]],
]);
/** The arm lies on the head: below it runs back into it. */
// biome-ignore format: a table of points
const temple = loft([
  [[25, -72, 131.5], [30, -72, 131.5], [30, -72, 126], [25, -72, 121]],
  [[20, -62, 131.5], [30, -62, 131.5], [30, -62, 126], [20, -62, 116]],
  [[20, -32, 133], [31, -32, 133], [31, -32, 128], [20, -32, 117]],
]);
const six = (r: number, y: number, up = 0): V[] =>
  Array.from(
    { length: 6 },
    (_, i): V => [14.5 + r * cos((i * PI) / 3), y, 128.5 + up + r * 1.1 * sin((i * PI) / 3)],
  );
const eye = loft([six(7.8, -56), six(7.6, -66), six(4, -68.6, 0.8)]);

const both = (one: Shell) => [one, mirrored(one)];
const SHELLS = {
  wool: [wool, face, snout, mop, tail, ...[cheek, ear, arm, thigh, foot].flatMap(both)],
  glasses: [bridge, ...[frame(), temple].flatMap(both)],
  eyes: both(eye),
  nose: [nose],
  hooves: both(hoof),
  blanket: [blanket],
};

/** Small enough to print in an afternoon, and with its middle at 0, 0. */
const placed = ([x, y, z]: V): V => [x * SCALE, (y + 7) * SCALE, z * SCALE];

export function lowPoly(): Mesh {
  const all = Object.values(SHELLS).flat();
  return fuse(all.map(({ points, faces }) => ({ points: points.map(placed), faces })));
}

/** A point on every triangle of one part of it, for paint. */
export function pointsOn(part: keyof typeof SHELLS, { points, faces }: Mesh): V[] {
  const shells = SHELLS[part].map((s) => ({ ...s, points: s.points.map(placed) }));
  const corner = (v: number): V => [points[v * 3], points[v * 3 + 1], points[v * 3 + 2]];
  const middles = Array.from({ length: faces.length / 3 }, (_, f) =>
    middleOf([0, 1, 2].map((k) => corner(faces[f * 3 + k]))),
  );
  return middles.filter((p) => shells.some((s) => touches(s, p)));
}
