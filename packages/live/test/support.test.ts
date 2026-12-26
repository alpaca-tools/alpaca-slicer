import { describe, expect, it } from 'vitest';
import { areaOf } from '../src/area.ts';
import type { Values } from '../src/index.ts';
import { cellsUnder, planSupport } from '../src/support.ts';
import { A1, box, linesOf, moved, trial } from './helpers.ts';

const { objectOf, all, slicer } = trial();
/** A plate of 40 × 40 mm on a post, 20 mm above the bed. The two overlap a little. */
const table = [{ mesh: box(10, 10, 21) }, { mesh: box(40, 40, 3), matrix: moved(0, 0, 20) }];
const on: Values = { enable_support: '1' };
const supports = (config: Values, ...objects: Parameters<typeof all>[1][]) =>
  all({ ...on, ...config }, ...objects).filter((p) => p.support);
const kinds = (config: Values, ...objects: Parameters<typeof all>[1][]) =>
  linesOf(supports(config, ...objects)).map((l) => ({
    base: l.Support ?? 0,
    dense: l['Support interface'] ?? 0,
  }));

describe('supports', () => {
  it('stand under what hangs out, with dense layers just below it', () => {
    const layers = kinds({}, objectOf(table));
    expect(layers).toHaveLength(115);
    // A gap of 0.2 mm stays between them and the plate, which begins at layer 100.
    expect(layers.map((l) => l.base + l.dense > 0)).toEqual(layers.map((_, i) => i < 99));
    expect(layers.findIndex((l) => l.dense > 0)).toBe(96);
    for (const l of layers.slice(1, 96)) expect(l.base).toBeCloseTo(layers[50].base, 3);
    expect(layers[98].dense).toBeGreaterThan(2 * layers[50].base);
  });

  it('keep away from the object', () => {
    for (const { path } of supports({}, objectOf(table)))
      for (let l = 0; l < path.layerZ.length; l++)
        for (let i = path.layerStart[l] + 1; i < path.layerStart[l + 1]; i++) {
          if (!path.feature[i]) continue;
          const [x, y] = path.positions.subarray(i * 3);
          // Half of the post, the gap and half a line.
          if (path.layerZ[l] > 0.3)
            expect(Math.max(Math.abs(x), Math.abs(y))).toBeGreaterThan(5.53);
        }
  });

  it('come only when they are wanted, and where they are allowed', () => {
    const thing = objectOf(table);
    expect(supports({ enable_support: '0' }, thing)).toEqual([]);
    expect(planSupport({ ...A1, ...on, support_type: 'tree(auto)' })).toBeNull();
    expect(kinds({ support_type: 'normal(manual)' }, thing).every((l) => !l.base)).toBe(true);
    const all = { mesh: box(50, 50, 30), matrix: moved(0, 0, 0) };
    const barred = objectOf([...table, { ...all, type: 'support_blocker' }]);
    expect(kinds({}, barred).every((l) => !l.base)).toBe(true);
    const asked = objectOf([...table, { ...all, type: 'support_enforcer' }]);
    expect(kinds({ support_type: 'normal(manual)' }, asked)[50].base).toBeCloseTo(
      kinds({}, thing)[50].base,
      -1,
    );
  });

  it('may be kept off the object', () => {
    // The foot is as wide as the plate, so supports could only stand on it.
    const foot = objectOf([...table, { mesh: box(50, 50, 2) }]);
    expect(kinds({}, foot)[50].base).toBeGreaterThan(100);
    // A dense layer lies on the foot too.
    expect(kinds({}, foot)[12].dense).toBeGreaterThan(100);
    expect(kinds({ support_on_build_plate_only: '1' }, foot).every((l) => !l.base)).toBe(true);
  });

  it('follow the angle that is still fine', () => {
    // Steps of 0.2 mm per layer make a slope of 45°.
    const stairs = Array.from({ length: 40 }, (_, i) => ({
      mesh: box(10 + 0.4 * i, 10, 0.2),
      matrix: moved(0, 0, 0.2 * i),
    }));
    expect(kinds({ support_threshold_angle: '40' }, objectOf(stairs))[2].base).toBe(0);
    expect(kinds({ support_threshold_angle: '50' }, objectOf(stairs))[2].base).toBeGreaterThan(20);
  });

  it('leave out ledges too slender to sag', () => {
    const ledge = objectOf([
      { mesh: box(20, 20, 10) },
      { mesh: box(21, 20, 1), matrix: moved(0, 0, 5) },
    ]);
    expect(kinds({}, ledge)[10].base).toBe(0);
    expect(kinds({ support_remove_small_overhang: '0' }, ledge)[10].base).toBeGreaterThan(20);
  });

  it('are worked out again only when something about them changes', () => {
    const thing = objectOf(table);
    const marks = (config: Values) => supports(config, thing).map((p) => p.mark);
    const before = marks({});
    expect(marks({ sparse_infill_density: '40%' })).toEqual(before);
    expect(marks({ support_base_pattern_spacing: '4' })).not.toEqual(before);
    slicer.setJob({ config: { ...A1, ...on }, objects: [thing] });
    expect(slicer.slice(0, 8, { support: true, have: before[0] })).toBe('same');
  });
});

describe('the grid of supports', () => {
  const sizeOf = (paths: Float64Array[]) => paths.reduce((sum, p) => sum + areaOf(p), 0);
  const rectangle = (x0: number, y0: number, x1: number, y1: number) =>
    Float64Array.of(x0, y0, x1, y0, x1, y1, x0, y1);

  it('takes every cell that an area reaches into', () => {
    const cells = cellsUnder([rectangle(0.5, 0.5, 5.5, 2.5)], 3);
    expect(cells).toHaveLength(1);
    expect(sizeOf(cells)).toBeCloseTo(6 * 3, 1);
  });

  it('leaves out what lies in a hole', () => {
    const hole = rectangle(3, 3, 6, 6).reverse();
    // Reversed pairs are yx, which is the same square run the other way round.
    const cells = cellsUnder([rectangle(0.1, 0.1, 8.9, 8.9), hole], 3);
    expect(sizeOf(cells)).toBeCloseTo(72, 0);
  });

  it('also works to the left of and below the middle', () => {
    expect(sizeOf(cellsUnder([rectangle(-4, -4, -3.2, -3.2)], 3))).toBeCloseTo(9, 1);
  });
});
