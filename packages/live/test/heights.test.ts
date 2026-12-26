import type { Mesh } from '@alpaca/formats';
import { describe, expect, it } from 'vitest';
import {
  adaptive,
  heightAt,
  type Limits,
  layersOf,
  type Slopes,
  shared,
  slopesOf,
} from '../src/heights.ts';
import { A1, box, UNMOVED } from './helpers.ts';

const LIMITS: Limits = { first: 0.2, even: 0.2, least: 0.08, most: 0.28 };
const slopes = (mesh: Mesh): Slopes => slopesOf([{ mesh, matrix: UNMOVED }]);

/** Upright walls up to 10 mm and a flat roof with four slopes above them, up to 14 mm. */
function house(): Mesh {
  const { positions, indices } = box(20, 20, 10);
  return {
    positions: Float32Array.from([...positions, 0, 0, 14]),
    // Without the lid, which comes third and fourth.
    indices: Uint32Array.from([
      ...indices.slice(0, 6),
      ...indices.slice(12),
      ...[4, 5, 8, 5, 7, 8, 7, 6, 8, 6, 4, 8],
    ]),
  };
}

const steps = (ends: number[]) => ends.map((z, i) => z - (ends[i - 1] ?? 0));
const layers = (pace: number) => layersOf(14, A1, adaptive([slopes(house())], 14, LIMITS, pace));

describe('layers that follow the shape', () => {
  it('are thick along upright walls and thin where a surface slopes', () => {
    const ends = layers(0.5);
    const heights = steps(ends);
    const within = (from: number, to: number) =>
      heights.filter((_, i) => ends[i] > from && ends[i] < to);
    for (const h of within(1, 9)) expect(h).toBeCloseTo(0.28);
    for (const h of within(10.5, 13.5)) expect(h).toBeLessThan(0.19);
  });

  it('change little from one to the next and end at the top', () => {
    for (const pace of [0, 0.3, 0.5, 0.8, 1]) {
      const profile = adaptive([slopes(house())], 14, LIMITS, pace);
      const heights = profile.filter((_, i) => i % 2);
      // What remains for the last one may be less.
      for (let i = 1; i < heights.length - 1; i++)
        expect(Math.abs(heights[i] - heights[i - 1])).toBeLessThan(0.0401);
      const ends = layersOf(14, A1, profile);
      for (const h of steps(ends)) {
        expect(h).toBeGreaterThan(0.079);
        expect(h).toBeLessThan(0.281);
      }
      expect(Math.abs(ends[ends.length - 1] - 14)).toBeLessThan(0.141);
    }
  });

  it('are finer or faster as one likes', () => {
    const counts = [0, 0.25, 0.5, 0.75, 1].map((pace) => layers(pace).length);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(counts[0]).toBeGreaterThan(counts[4] * 1.2);
  });

  it('begin like any other on a raft', () => {
    const profile = adaptive([slopes(house())], 14, { ...LIMITS, raft: true }, 0.5);
    expect(profile.slice(0, 2)).toEqual([0, 0.2]);
    expect(profile[2]).toBeCloseTo(0.2);
    expect(profile[3]).toBeCloseTo(0.24);
  });
});

describe('objects with the same layers', () => {
  const low = box(10, 10, 5.3);
  const profile = adaptive([slopes(house()), slopes(low)], 14, LIMITS, 0.5);
  const [tall, short] = shared(profile, [14, 5.3]);

  it('have the same profile as far as the lower one goes', () => {
    expect(short).toEqual(tall.slice(0, short.length));
    expect(short[short.length - 2]).toBe(5.3);
    expect(tall[tall.length - 2]).toBe(14);
  });

  it('end every layer at the same height', () => {
    const [a, b] = [layersOf(14, A1, tall), layersOf(5.3, A1, short)];
    expect(b.length).toBeGreaterThan(18);
    expect(a.slice(0, b.length - 1)).toEqual(b.slice(0, -1));
  });

  it('print the same as before the marks were put in', () => {
    const before = layersOf(14, A1, profile);
    layersOf(14, A1, tall).forEach((z, i) => {
      expect(z).toBeCloseTo(before[i], 6);
    });
  });
});

describe('a profile', () => {
  it('changes evenly between its points, and stays as it is at the end', () => {
    const profile = [0, 0.2, 1, 0.2, 2, 0.1];
    expect(heightAt(profile, 0.5)).toBeCloseTo(0.2);
    expect(heightAt(profile, 1.5)).toBeCloseTo(0.15);
    expect(heightAt(profile, 5)).toBeCloseTo(0.1);
  });
});
