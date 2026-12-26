import { FEATURES } from '@alpaca/formats';
import { describe, expect, it } from 'vitest';
import type { Values } from '../src/index.ts';
import { box, cylinder, linesOf, moved, trial, volumeOf } from './helpers.ts';

describe('a printed box', () => {
  const { objectOf, all, slicer } = trial();
  const cube = objectOf([{ mesh: box(20, 20, 10) }]);

  it('holds as much filament as its size when it is solid', () => {
    const pieces = all({ sparse_infill_density: '100%' }, cube);
    expect(slicer.stack.z).toHaveLength(50);
    expect(volumeOf(pieces) / 4000).toBeGreaterThan(0.96);
    expect(volumeOf(pieces) / 4000).toBeLessThan(1.02);
  });

  it('has walls everywhere, closed shells and sparse infill between them', () => {
    const lines = linesOf(all({}, cube));
    for (const [i, l] of lines.entries()) {
      expect(l['Outer wall']).toBeCloseTo(4 * (20 - (i ? 0.42 : 0.5)), 0);
      expect(!!l['Bottom surface']).toBe(i === 0);
      expect(!!l['Top surface']).toBe(i === 49);
      expect(!!l['Sparse infill']).toBe(i > 2 && i < 45);
      expect(!!l['Internal bridge']).toBe(i === 45);
      // The topmost layer has a single wall.
      expect(!!l['Inner wall']).toBe(i < 49);
    }
  });

  it('needs more filament with more infill, walls or shells', () => {
    const least = volumeOf(all({}, cube));
    const more: Values[] = [
      { sparse_infill_density: '30%' },
      { wall_loops: '4' },
      { top_shell_layers: '8' },
    ];
    for (const change of more) expect(volumeOf(all(change, cube))).toBeGreaterThan(least * 1.05);
  });

  it.each([
    'grid',
    'gyroid',
    'honeycomb',
    'cubic',
    'triangles',
    'line',
    'concentric',
    'crosshatch',
  ])('gets close to the density asked for with %s', (pattern) => {
    const [wide] = [objectOf([{ mesh: box(60, 60, 6) }])];
    const sparse = (density: string) =>
      linesOf(all({ sparse_infill_pattern: pattern, sparse_infill_density: density }, wide))
        .slice(5, 20)
        .reduce((sum, l) => sum + (l['Sparse infill'] ?? 0), 0);
    const full = (58.3 ** 2 / 0.4071) * 15;
    expect(sparse('20%') / full).toBeGreaterThan(0.16);
    expect(sparse('20%') / full).toBeLessThan(0.27);
  });

  it('prints copies at their places', () => {
    const one = volumeOf(all({}, cube));
    const two = all(
      {},
      {
        ...cube,
        at: [
          [50, 50],
          [100, 50],
        ],
      },
    );
    expect(volumeOf(two)).toBeCloseTo(2 * one, 3);
    let least = Infinity;
    let most = -Infinity;
    for (const { path } of two)
      for (let i = 1; i < path.count; i++) {
        if (!path.feature[i]) continue;
        least = Math.min(least, path.positions[i * 3]);
        most = Math.max(most, path.positions[i * 3]);
      }
    expect(least).toBeCloseTo(40.25, 1);
    expect(most).toBeCloseTo(109.75, 1);
  });
});

describe('round outlines', () => {
  const { objectOf, all } = trial();
  /** How far the outer wall of a cylinder is from a circle, at most. */
  const off = (radius: number) => {
    const [piece] = all({}, objectOf([{ mesh: cylinder(radius, 2, 720) }]));
    const { positions: p, feature, layerStart } = piece.path;
    let most = 0;
    for (let i = layerStart[4] + 1; i < layerStart[5]; i++) {
      if (FEATURES[feature[i]] !== 'Outer wall') continue;
      const [x, y] = [0, 1].map((k) => (p[i * 3 + k] + p[i * 3 - 3 + k]) / 2);
      most = Math.max(most, radius - 0.21 - Math.hypot(x, y));
    }
    return most;
  };

  it('are made of few lines, but of more in a small object', () => {
    expect(off(30)).toBeGreaterThan(0.015);
    expect(off(30)).toBeLessThan(0.026);
    expect(off(8)).toBeGreaterThan(0.005);
    expect(off(8)).toBeLessThan(0.0135);
  });
});

describe('objects one after the other', () => {
  const { objectOf, all } = trial();
  const cube = objectOf([{ mesh: box(20, 20, 10) }]);
  const two = {
    ...cube,
    at: [
      [50, 50],
      [150, 50],
    ] as Array<[number, number]>,
  };
  const cooling = { slow_down_for_layer_cooling: ['1'], slow_down_layer_time: ['10'] };
  const secondsOf = (config: Values, object: typeof cube) =>
    all({ ...cooling, ...config }, object).reduce(
      (sum, p) => sum + p.path.layerSeconds.reduce((a, b) => a + b, 0),
      0,
    );

  it('have to cool on their own', () => {
    const one = secondsOf({}, cube);
    expect(secondsOf({}, two) / one).toBeLessThan(1.2);
    const single = { print_sequence: 'by object' };
    expect(secondsOf(single, two) / one).toBeCloseTo(2, 1);
    expect(secondsOf(single, cube)).toBeCloseTo(one, 3);
  });

  it('need as much filament as together', () => {
    const together = volumeOf(all({}, two));
    expect(volumeOf(all({ print_sequence: 'by object' }, two))).toBeCloseTo(together, 6);
  });
});

describe('parts of an object', () => {
  const { objectOf, all } = trial();
  const body = box(20, 20, 10);

  it('leave a hole where one is taken away', () => {
    const whole = volumeOf(all({ sparse_infill_density: '100%' }, objectOf([{ mesh: body }])));
    const drill = { mesh: cylinder(4, 20), type: 'negative' as const, matrix: moved(0, 0, -5) };
    const pierced = objectOf([{ mesh: body }, drill]);
    const rest = volumeOf(all({ sparse_infill_density: '100%' }, pierced));
    expect((whole - rest) / (Math.PI * 16 * 10)).toBeGreaterThan(0.9);
    expect((whole - rest) / (Math.PI * 16 * 10)).toBeLessThan(1.1);
  });

  it('take the settings of a modifier only inside it', () => {
    const plain = linesOf(all({}, objectOf([{ mesh: body }])));
    const dense = {
      mesh: box(20, 20, 4),
      type: 'modifier' as const,
      matrix: moved(0, 0, 3),
      config: { sparse_infill_density: '60%' },
    };
    const mixed = linesOf(all({}, objectOf([{ mesh: body }, dense])));
    const sparse = (l: (typeof plain)[number]) => l['Sparse infill'] ?? 0;
    expect(sparse(mixed[10])).toBeCloseTo(sparse(plain[10]), 3);
    expect(sparse(mixed[25])).toBeGreaterThan(3 * sparse(plain[25]));
  });
});

describe('a change', () => {
  const { objectOf, all, slicer } = trial();
  const cube = objectOf([{ mesh: box(20, 20, 10) }]);
  const marks = (config: Values) => all(config, cube).map((p) => p.mark);
  const before = marks({});

  it('leaves pieces alone that it does not touch', () => {
    expect(marks({})).toEqual(before);
    expect(marks({ nozzle_temperature: ['230'] })).toEqual(before);
    all({}, cube);
    expect(slicer.slice(8, 16, { have: before[1] })).toBe('same');
    expect(slicer.slice(8, 16, { have: before[2] })).not.toBe('same');
  });

  it('reaches only the layers it concerns', () => {
    const after = marks({ top_shell_layers: '7' });
    expect(after.slice(0, 4)).toEqual(before.slice(0, 4));
    expect(after[5]).not.toBe(before[5]);
    const faster = marks({ outer_wall_speed: ['250'] });
    for (const [i, mark] of faster.entries()) expect(mark).not.toBe(before[i]);
  });

  it('can stop the work in the middle', () => {
    let layers = 0;
    all({}, cube);
    expect(slicer.slice(0, 8, { stop: () => ++layers > 3 })).toBeNull();
    expect(all({}, cube).map((p) => p.mark)).toEqual(before);
  });
});
