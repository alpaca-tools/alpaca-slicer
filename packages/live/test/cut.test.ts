import type { Mat4 } from '@alpaca/formats';
import { describe, expect, it } from 'vitest';
import { sizeOf } from '../src/area.ts';
import { Body, lighter, matesOf } from '../src/cut.ts';
import { layersOf } from '../src/heights.ts';
import { A1, box, cylinder, UNMOVED } from './helpers.ts';

const planes = Float64Array.from({ length: 50 }, (_, i) => 0.1 + i * 0.2);
const signed = (p: Float64Array) => {
  let sum = 0;
  for (let i = 0; i < p.length; i += 2) {
    const k = (i + 2) % p.length;
    sum += p[i] * p[k + 1] - p[k] * p[i + 1];
  }
  return sum / 2;
};
const layersIn = (b: Body) =>
  Array.from({ length: Math.ceil(planes.length / 8) }, (_, k) => b.block(k)).flat();

describe('cutting', () => {
  it('turns a box into one outline per layer, with the solid on its left', () => {
    const { positions, indices } = box(20, 10, 10);
    const layers = layersIn(new Body(positions, indices, UNMOVED, planes));
    expect(layers).toHaveLength(50);
    for (const loops of layers) {
      expect(loops).toHaveLength(1);
      expect(signed(loops[0])).toBeCloseTo(200, 6);
      expect(lighter(loops[0], 0.01)).toHaveLength(8);
    }
  });

  it('keeps the solid on the left in a mirror', () => {
    const { positions, indices } = box(20, 10, 10);
    const mirror: Mat4 = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    for (const [loop] of layersIn(new Body(positions, indices, mirror, planes)))
      expect(signed(loop)).toBeCloseTo(200, 6);
  });

  it('closes outlines where a triangle is missing', () => {
    const { positions, indices } = cylinder(10, 10);
    expect(matesOf(indices, positions.length / 3)).not.toBeNull();
    const torn = indices.slice(3);
    expect(matesOf(torn, positions.length / 3)).toBeNull();
    const whole = signed(layersIn(new Body(positions, indices, UNMOVED, planes))[0][0]);
    const layers = layersIn(new Body(positions, torn, UNMOVED, planes));
    expect(layers).toHaveLength(50);
    for (const loops of layers) {
      expect(loops).toHaveLength(1);
      expect(signed(loops[0])).toBeCloseTo(whole, 3);
    }
  });

  it('finds each side of a triangle on its neighbour', () => {
    const { indices } = box(1, 1, 1);
    const mates = matesOf(indices, 8)!;
    const ends = (h: number) => [indices[h], indices[h % 3 === 2 ? h - 2 : h + 1]];
    mates.forEach((m, h) => {
      expect(mates[m]).toBe(h);
      expect(ends(m)).toEqual(ends(h).reverse());
    });
  });

  it('never strays further than allowed when it leaves out points', () => {
    const wavy = Float64Array.from({ length: 1440 }, (_, i) => {
      const a = ((i >> 1) / 720) * 2 * Math.PI;
      const r = 20 + Math.sin(a * 9) + 0.004 * Math.sin(a * 211);
      return r * (i & 1 ? Math.sin(a) : Math.cos(a));
    });
    const light = lighter(wavy, 0.025);
    expect(light.length).toBeLessThan(wavy.length / 4);
    for (let i = 0; i < wavy.length; i += 2) {
      let least = Infinity;
      for (let k = 0; k < light.length; k += 2) {
        const n = (k + 2) % light.length;
        const dx = light[n] - light[k];
        const dy = light[n + 1] - light[k + 1];
        const px = wavy[i] - light[k];
        const py = wavy[i + 1] - light[k + 1];
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
        least = Math.min(least, Math.hypot(px - dx * t, py - dy * t));
      }
      expect(least).toBeLessThan(0.026);
    }
    expect(sizeOf({ id: 1, paths: [light] })).toBeCloseTo(signed(wavy), -1);
  });
});

describe('layers', () => {
  it('end at even steps above the first one', () => {
    const z = layersOf(10, { ...A1, initial_layer_print_height: '0.28' });
    expect(z[0]).toBeCloseTo(0.28);
    expect(z[1]).toBeCloseTo(0.48);
    expect(z[z.length - 1]).toBeGreaterThan(9.8);
    expect(z[z.length - 1]).toBeLessThan(10.2);
  });
});
