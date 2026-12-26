import type { Mat4, Mesh, PartType, Toolpath } from '@alpaca/formats';
import { describe, expect, it } from 'vitest';
import { liveObject, onlyExact } from '../src/engine/live-job.ts';
import { estimate, learn, listed } from '../src/engine/result.ts';
import type { Config, SliceResult } from '../src/engine/types.ts';
import { addMesh } from '../src/project/meshes.ts';
import type { LiveNumbers, LiveResult } from '../src/project/store.ts';
import type { Item, Part, Project } from '../src/project/types.ts';

const PLA: Config = {
  filament_density: ['1.24', '1.24'],
  filament_diameter: ['1.75', '1.75'],
  filament_flow_ratio: ['1', '1'],
  filament_cost: ['20', '20'],
};

const live = (numbers: Partial<LiveNumbers>, missing: string[] = []): LiveResult => ({
  key: '',
  preview: { z: new Float64Array(), pieces: [] },
  numbers: {
    seconds: 2000,
    layers: 200,
    height: 40,
    volume: [10000],
    changes: 0,
    supports: false,
    ...numbers,
  },
  counted: '',
  missing,
});

const exact = (grams: number, model: string, seconds: number): SliceResult => ({
  gcode: new TextEncoder().encode(
    `; HEADER_BLOCK_START\n; model printing time: ${model}; total estimated time: 1h\n`,
  ),
  toolpath: { feature: new Uint8Array() } as Toolpath,
  report: {
    ok: true,
    error: null,
    warnings: [],
    stats: {
      printTimeSec: seconds,
      layers: 200,
      maxZ: 40,
      filamentG: [grams],
      filamentMm: [4000],
      filamentCost: [0.25],
    } as SliceResult['report']['stats'],
  },
});

describe('the estimate from the live layers', () => {
  it('turns volume into grams, metres and money', () => {
    const e = estimate(live({}), PLA, 'new printer', 'p1')!;
    expect(e.grams).toBeCloseTo(12.4, 6);
    expect(e.metres).toBeCloseTo(4.1575, 3);
    expect(e.cost).toBeCloseTo(0.248, 6);
    expect(e.perFilament).toHaveLength(1);
    expect(e.without).toEqual([]);
    // Heating and levelling count too.
    expect(e.seconds).toBeGreaterThan(2000 + e.prepareSeconds);
  });

  it('is nothing before all layers are there', () => {
    expect(estimate({ ...live({}), numbers: null }, PLA, 'x', 'p1')).toBeNull();
  });

  it('gets better once the exact result is known', () => {
    learn(live({}), exact(13, '40m 0s', 2700), PLA, 'A', 'p1');
    const again = estimate(live({}), PLA, 'A', 'p1')!;
    expect(again.grams).toBeCloseTo(13, 6);
    expect(again.seconds).toBeCloseTo(2700, 6);
    expect(again.prepareSeconds).toBe(300);
    // A change to the model keeps the correction, other printers have their own.
    const bigger = estimate(live({ volume: [20000] }), PLA, 'A', 'p2')!;
    expect(bigger.grams).toBeCloseTo(26, 6);
    expect(estimate(live({}), PLA, 'B', 'p1')!.grams).toBeCloseTo(12.4, 6);
  });

  it('says what it leaves out until it has seen how much that is on this plate', () => {
    const l = live({}, ['supports']);
    expect(estimate(l, PLA, 'C', 'p1')!.without).toEqual(['supports']);
    learn(l, exact(20, '1h 0m 0s', 3900), PLA, 'C', 'p1');
    const known = estimate(l, PLA, 'C', 'p1')!;
    expect(known.without).toEqual([]);
    expect(known.grams).toBeCloseTo(20, 6);
    // The supports of one plate say nothing about those of another, or about prints without any.
    expect(estimate(l, PLA, 'C', 'p2')!.without).toEqual(['supports']);
    expect(estimate(live({}), PLA, 'C', 'p1')!.grams).toBeCloseTo(12.4, 6);
  });

  it('counts each filament for itself', () => {
    const e = estimate(live({ volume: [1000, 0, 3000], changes: 4 }), PLA, 'D', 'p1')!;
    expect(e.perFilament.map((f) => f.slot)).toEqual([0, 2]);
    expect(e.changes).toBe(4);
    expect(e.without).toEqual(['filament changes']);
  });
});

it('lists names as people do', () => {
  expect(listed([])).toBe('');
  expect(listed(['supports'])).toBe('supports');
  expect(listed(['supports', 'the raft'])).toBe('supports and the raft');
  expect(listed(['a', 'b', 'c'])).toBe('a, b and c');
});

const ONE: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const corner: Mesh = {
  positions: Float32Array.of(0, 0, 0, 10, 0, 0, 0, 20, 0, 0, 0, 30),
  indices: Uint32Array.of(0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3),
};
const mesh = addMesh(corner);
const part = (type: PartType = 'part', more: Partial<Part> = {}): Part => ({
  id: type,
  name: type,
  type,
  mesh,
  matrix: ONE,
  settings: {},
  paint: {},
  ...more,
});
const item = (more: Partial<Item> = {}): Item => ({
  id: 'i',
  name: 'i',
  plate: 'p1',
  parts: [part()],
  position: [100, 50, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  settings: {},
  printable: true,
  ...more,
});

describe('objects for the live engine', () => {
  it('stand around the origin and know where they belong', () => {
    const o = liveObject(item());
    expect(o.at).toEqual([[105, 60]]);
    expect(o.min).toEqual([-5, -10, 0]);
    expect(o.max).toEqual([5, 10, 30]);
    expect([...o.parts[0].matrix].slice(12, 15)).toEqual([-5, -10, 0]);
  });

  it('are the same wherever they stand', () => {
    const { at: a, ...one } = liveObject(item());
    const { at: b, ...two } = liveObject(item({ position: [12.3, 45.6, 0] }));
    expect(two).toEqual(one);
    expect(a).not.toEqual(b);
  });

  it('begin with a solid part', () => {
    const o = liveObject(item({ parts: [part('modifier'), part()] }));
    expect(o.parts.map((p) => p.type)).toEqual(['part', 'modifier']);
  });
});

describe('what only the exact engine shows', () => {
  const missing = (config: Config, more: Partial<Item> = {}) =>
    onlyExact({ items: [item(more)] } as Project, 'p1', config);

  it('is nothing for a plain print', () => {
    expect(missing({ enable_support: '0', support_type: 'tree(auto)', raft_layers: '0' })).toEqual(
      [],
    );
  });

  it('names tree supports but not simple ones', () => {
    expect(missing({ enable_support: '1', support_type: 'tree(auto)' })).toEqual(['supports']);
    expect(missing({ enable_support: '1', support_type: 'normal(auto)' })).toEqual([]);
    const painted = [part('part', { paint: { support: [[0, '4']] } as Part['paint'] })];
    expect(
      missing({ enable_support: '1', support_type: 'normal(auto)' }, { parts: painted }),
    ).toEqual(['painted supports']);
  });

  it('looks at the settings of objects and parts too', () => {
    expect(missing({}, { settings: { raft_layers: '2' } })).toEqual(['the raft']);
    const parts = [part(), part('modifier', { settings: { sparse_infill_pattern: 'lightning' } })];
    expect(missing({}, { parts })).toEqual(['lightning infill']);
  });
});
