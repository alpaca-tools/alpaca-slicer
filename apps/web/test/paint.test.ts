import { IDENTITY, type Mat4, type Mesh, readShade, writeShade } from '@alpaca/formats';
import { describe, expect, it } from 'vitest';
import {
  Canvas,
  measure,
  nearest,
  paintAround,
  paintFacets,
  repaint,
  stateAt,
  surfaceAround,
  whole,
} from '../src/paint/brush.ts';
import { BARE, type Coat, coatOf, codesOf, shapesOf, statesOf } from '../src/paint/coat.ts';
import { layersOf } from '../src/paint/layers.ts';
import { along, ball, between, both, box, disc, type Region } from '../src/paint/regions.ts';
import { besidesOf, firstHit } from '../src/paint/surface.ts';

/** Twelve triangles; 0 and 1 are the bottom, 2 and 3 the top. */
const block = (w: number, d: number, h: number): Mesh => ({
  positions: new Float32Array([0, h].flatMap((z) => [0, 0, z, w, 0, z, w, d, z, 0, d, z])),
  indices: new Uint32Array(
    [
      [0, 2, 1, 0, 3, 2],
      [4, 5, 6, 4, 6, 7],
      [0, 1, 5, 0, 5, 4],
      [1, 2, 6, 1, 6, 5],
      [2, 3, 7, 2, 7, 6],
      [3, 0, 4, 3, 4, 7],
    ].flat(),
  ),
});

function areas(mesh: Mesh, coat: Coat): Record<number, number> {
  const out: Record<number, number> = {};
  for (const b of coat)
    for (const [state, p] of b ? shapesOf(mesh, b) : [])
      for (let i = 0; i < p.length; i += 9) {
        const [u, v] = [3, 6].map((j) => [0, 1, 2].map((k) => p[i + j + k] - p[i + k]));
        const n = [0, 1, 2].map((k) => {
          const [a, c] = [(k + 1) % 3, (k + 2) % 3];
          return u[a] * v[c] - u[c] * v[a];
        });
        out[state] = (out[state] ?? 0) + Math.hypot(...n) / 2;
      }
  return out;
}

const all = (canvas: Canvas) => Array.from({ length: canvas.facets }, (_, i) => i);
const fine = 0.1;

describe('codes', () => {
  it('are read and written as Orca stores them', () => {
    expect(readShade('4')).toBe(1);
    expect(readShade('8C')).toBe(11);
    expect(readShade('1FC')).toBe(19);
    // One side split: read from the end, the last piece comes first.
    expect(readShade('845')).toEqual({ side: 1, parts: [2, 1] });
    for (const code of ['4', '8', '0C', '8C', '1FC', '845', '0480C3', '44085A'])
      expect(writeShade(readShade(code)!)).toBe(code);
    expect(readShade('5')).toBeNull();
    expect(readShade('')).toBeNull();
    expect(writeShade(0)).toBe('');
  });
});

describe('surface', () => {
  it('knows the triangle behind each side', () => {
    const beside = besidesOf(block(10, 10, 10));
    expect(beside).toHaveLength(36);
    beside.forEach((other, i) => {
      expect(other).toBeGreaterThanOrEqual(0);
      const back = [0, 1, 2].map((k) => beside[other * 3 + k]);
      expect(back).toContain(Math.floor(i / 3));
    });
  });

  it('also joins triangles that list their corners twice', () => {
    const { positions, indices } = block(10, 10, 10);
    const loose: Mesh = {
      positions: Float32Array.from(
        [...indices].flatMap((v) => [0, 1, 2].map((k) => positions[v * 3 + k])),
      ),
      indices: indices.map((_, i) => i),
    };
    expect([...besidesOf(loose)]).toEqual([...besidesOf(block(10, 10, 10))]);
  });

  it('finds what a ray meets first', () => {
    const mesh = block(10, 10, 4);
    expect(firstHit(mesh, [3, 2, 50], [0, 0, -1])).toEqual({ facet: 2, far: 46 });
    expect(firstHit(mesh, [3, 2, 2], [0, 0, -1])?.far).toBe(2);
    expect(firstHit(mesh, [30, 2, 50], [0, 0, -1])).toBeNull();
    expect(
      firstHit({ positions: new Float32Array(), indices: new Uint32Array() }, [0, 0, 0], [0, 0, 1]),
    ).toBeNull();
  });
});

describe('brush', () => {
  const mesh = block(40, 40, 10);
  const canvas = new Canvas(mesh, IDENTITY);
  const dot = (region: Region, state = 1, coat = BARE, from = [2]) =>
    paintAround(canvas, coat, from, { region, state, fine });

  it('leaves a round dot, across the triangles of a face', () => {
    const at = [20, 20, 10];
    const coat = dot(disc(at, at, 5, [0, 0, -1]));
    expect(areas(mesh, coat)[1]).toBeCloseTo(Math.PI * 25, 0);
    expect(statesOf(coat)).toEqual([1]);
    expect(codesOf(coat).map(([facet]) => facet)).toEqual([2, 3]);
    expect(stateAt(canvas, coat, 2, [22, 20, 10])).toBe(1);
    expect(stateAt(canvas, coat, 2, [27, 20, 10])).toBe(0);
  });

  it('draws a line between two points', () => {
    const coat = dot(ball([10, 20, 10], [30, 20, 10], 3));
    expect(areas(mesh, coat)[1]).toBeCloseTo(Math.PI * 9 + 20 * 6, -1);
  });

  it('goes around an edge with the ball, and with the disc only as far as the eye sees', () => {
    const edge = [20, 0, 10];
    expect(areas(mesh, dot(ball(edge, edge, 4)))[1]).toBeCloseTo(Math.PI * 16, 0);
    const above = paintAround(
      canvas,
      BARE,
      [2],
      { region: disc(edge, edge, 4, [0, 0, -1]), state: 1, fine },
      [0, 0, -1],
    );
    expect(areas(mesh, above)[1]).toBeCloseTo(Math.PI * 8, 0);
  });

  it('paints over and takes off again, and then nothing is left', () => {
    const at = [20, 20, 10];
    const one = dot(disc(at, at, 6, [0, 0, -1]));
    const two = dot(disc(at, at, 3, [0, 0, -1]), 2, one);
    const a = areas(mesh, two);
    expect(a[2]).toBeCloseTo(Math.PI * 9, 0);
    expect(a[1]).toBeCloseTo(Math.PI * 27, 0);
    const off = dot(disc(at, at, 8, [0, 0, -1]), 0, two);
    expect(codesOf(off)).toEqual([]);
    expect(dot(disc(at, at, 8, [0, 0, -1]), 0, BARE)).toBe(BARE);
  });

  it('measures on the plate, also for a part that is scaled and mirrored', () => {
    const matrix: Mat4 = [-3, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 0, 0, 1];
    const wide = new Canvas(mesh, matrix);
    expect(wide.normal(2)[2]).toBe(1);
    const at = [50, 20, 10];
    const region = disc(at, at, 5, [0, 0, -1]);
    const coat = paintAround(wide, BARE, [2], { region, state: 1, fine }, [0, 0, -1]);
    // In the mesh the dot is three times narrower.
    expect(areas(mesh, coat)[1]).toBeCloseTo((Math.PI * 25) / 3, 0);
  });

  it('keeps the blocks that a stroke doesn’t touch', () => {
    const many: Mesh = {
      positions: mesh.positions,
      indices: Uint32Array.from({ length: 36 * 200 }, (_, i) => mesh.indices[i % 36]),
    };
    const far = new Canvas(many, IDENTITY);
    const one = paintFacets(far, BARE, [5, 2100], whole(1));
    const two = paintFacets(far, one, [7], whole(2));
    expect(two[2]).toBe(one[2]);
    expect(two[0]).not.toBe(one[0]);
    expect(codesOf(one)).toEqual([
      [5, '4'],
      [2100, '4'],
    ]);
    expect(coatOf(codesOf(two))).toBe(two);
  });
});

describe('regions', () => {
  const mesh = block(40, 40, 10);
  const canvas = new Canvas(mesh, IDENTITY);
  const paint = (region: Region) =>
    areas(mesh, paintFacets(canvas, BARE, all(canvas), { region, state: 3, fine }))[3] ?? 0;

  it('can be a band between two heights', () => {
    expect(paint(between(2, 5))).toBeCloseTo(4 * 40 * 3, -1);
    // A flat face belongs to the layers on its solid side: the top at 10 to those below, not above.
    expect(paint(between(8, 10))).toBeCloseTo(4 * 40 * 2 + 1600, -1);
    expect(paint(between(10, 12))).toBe(0);
    expect(paint(between(0, 2))).toBeCloseTo(4 * 40 * 2 + 1600, -1);
    expect(paint(between(20, 30))).toBe(0);
  });

  it('can be a box, and what two regions share', () => {
    const corner = box([0, 0, 8], [10, 10, 20]);
    expect(paint(corner)).toBeCloseTo(100 + 2 * 20, 0);
    expect(paint(both(corner, between(9, 11)))).toBeCloseTo(100 + 2 * 10, 0);
  });
});

describe('fills', () => {
  const mesh = block(40, 40, 10);
  const canvas = new Canvas(mesh, IDENTITY);

  it('take a surface up to its edges', () => {
    expect(surfaceAround(canvas, 3, 30).sort()).toEqual([2, 3]);
    expect(surfaceAround(canvas, 3, 95)).toHaveLength(12);
  });

  it('take what is connected in one colour, across facets that are split differently', () => {
    const at = [20, 20, 10];
    const way = [0, 0, -1];
    const ring = paintAround(canvas, BARE, [2], { region: disc(at, at, 8, way), state: 1, fine });
    const dots = [14, 26].reduce(
      (coat, x) =>
        paintAround(canvas, coat, [2, 3], {
          region: disc([x, 20, 10], [x, 20, 10], 1.5, way),
          state: 2,
          fine,
        }),
      ring,
    );
    const before = areas(mesh, dots);
    const disk = repaint(canvas, dots, 2, at, 4);
    expect(areas(mesh, disk)[4]).toBeCloseTo(before[1], 6);
    expect(areas(mesh, disk)[1]).toBeUndefined();
    const one = repaint(canvas, dots, 2, [26, 20, 10], 4);
    const after = areas(mesh, one);
    expect(after[4]).toBeCloseTo(before[2] / 2, 0);
    expect(after[2]).toBeCloseTo(before[2] / 2, 0);
    // The bare surface is one piece all around the block.
    const bare = areas(mesh, repaint(canvas, dots, 0, [5, 5, 0], 4));
    expect(bare[4]).toBeCloseTo(2 * 1600 + 4 * 400 - before[1] - before[2], 3);
    expect(repaint(canvas, dots, 2, at, 1)).toBe(dots);
  });
});

describe('for agents', () => {
  const mesh = block(20, 20, 10);
  const canvas = new Canvas(mesh, IDENTITY);

  it('measures how much is painted', () => {
    expect([...measure(canvas, BARE)]).toEqual([[0, expect.closeTo(1600, 3)]]);
    const region = both(disc([10, 10, 10], [10, 10, 10], 4, [0, 0, -1]), between(9, Infinity));
    const coat = paintFacets(canvas, BARE, all(canvas), { region, state: 2, fine });
    const areas = measure(canvas, coat);
    expect(areas.get(2)! + areas.get(0)!).toBeCloseTo(1600, 2);
    expect(areas.get(2)! / (Math.PI * 16)).toBeCloseTo(1, 1);
  });

  it('draws along a line with corners', () => {
    const line = along(
      [
        [5, 5, 10],
        [15, 5, 10],
        [15, 15, 10],
      ],
      1,
    );
    const coat = paintFacets(canvas, BARE, all(canvas), { region: line, state: 3, fine });
    // Two strips that share a corner, with round ends.
    const area = 39 + 1.25 * Math.PI;
    expect(measure(canvas, coat).get(3)! / area).toBeCloseTo(1, 1);
    expect(stateAt(canvas, coat, 2, [10, 5.5, 10])).toBe(3);
    expect(stateAt(canvas, coat, 2, [10, 8, 10])).toBe(0);
  });

  it('finds the facet next to a point', () => {
    const above = nearest(canvas, [12, 3, 14]);
    expect([2, 3]).toContain(above.facet);
    expect(above.far).toBeCloseTo(4, 6);
    const beside = nearest(canvas, [25, 10, 5]);
    expect([6, 7]).toContain(beside.facet);
    expect(beside.far).toBeCloseTo(5, 6);
  });
});

describe('the layers of a painted part', () => {
  const mesh = block(10, 10, 2);
  const canvas = new Canvas(mesh, IDENTITY);
  const z = Float64Array.from({ length: 10 }, (_, i) => (i + 1) * 0.2);
  const layers = { z, top: 3, bottom: 2, line: 0.42 };
  const shown = (coat: Coat) =>
    Object.fromEntries(
      [...layersOf(canvas, coat, layers)].map(([state, marks]) => [
        state,
        [...marks].flatMap((m, l) => (m ? [l + 1] : [])),
      ]),
    );
  const paint = (region: Region, facets: number[]) =>
    paintFacets(canvas, BARE, facets, { region, state: 2, fine: 0.05 });
  const everywhere = between(-Infinity, Infinity);

  it('are all of them in its own filament', () => {
    expect(shown(BARE)).toEqual({ 0: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
  });

  it('take the colour of a top a few layers down, and of an underside up', () => {
    expect(shown(paint(everywhere, [2, 3]))).toEqual({
      0: [1, 2, 3, 4, 5, 6, 7, 8, 9],
      2: [8, 9, 10],
    });
    expect(shown(paint(everywhere, [0, 1]))).toEqual({
      0: [2, 3, 4, 5, 6, 7, 8, 9, 10],
      2: [1, 2],
    });
  });

  it('take the colour of a wall where it is cut', () => {
    const ring = paint(between(0.4, 0.8), [4, 5, 6, 7, 8, 9, 10, 11]);
    expect(shown(ring)).toEqual({ 0: [1, 2, 5, 6, 7, 8, 9, 10], 2: [3, 4] });
  });
});
