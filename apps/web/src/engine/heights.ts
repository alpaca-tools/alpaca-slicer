/** How high the layers of an object are where they are not all the same: by its shape, or as its file says. */
import { determinant, volumeOf } from '@alpaca/formats';
import {
  adaptive,
  heightAt,
  type Limits,
  layersOf,
  type Slopes,
  shared,
  slopesOf,
} from '@alpaca/live';
import { inTurn } from '../project/events.ts';
import { getMesh, itemBox, partOnPlate } from '../project/meshes.ts';
import type { Item } from '../project/types.ts';
import { bool, list, num } from '../settings/values.ts';
import type { Config } from './types.ts';

/** Keeps the results that were asked for last. */
function remembered<T>(limit: number) {
  const known = new Map<string, T>();
  return (key: string, make: () => T): T => {
    const found = known.get(key) ?? make();
    known.delete(key);
    known.set(key, found);
    if (known.size > limit) known.delete(known.keys().next().value!);
    return found;
  };
}

/** What the printer can do, and what an object with these settings gets without a profile. */
export function limitsFor(config: Config): Limits {
  const even = num(config.layer_height) || 0.2;
  const nozzle = Math.min(...list(config.nozzle_diameter).map(Number).filter(Boolean), 1);
  const least = Math.max(0.01, ...list(config.min_layer_height).map((v) => Number(v) || 0.07));
  const most = Math.min(
    ...list(config.max_layer_height).map((v) => Number(v) || 0.75 * nozzle),
    nozzle,
  );
  const raft = num(config.raft_layers) > 0;
  return {
    first: raft ? even : num(config.initial_layer_print_height) || even,
    even,
    least: Math.min(least, even),
    most: Math.max(least, even, most),
    raft,
  };
}
const limitsOf = (item: Item, config: Config) => limitsFor({ ...config, ...item.settings });

interface Shape {
  key: string;
  slopes: Slopes;
  /** Its mean cross-section in mm². */
  area: number;
}

const shapes = remembered<Shape>(12);
/** What the shape of an object allows, wherever it stands on the bed. */
function shapeFor(item: Item): Shape {
  const bodies = item.parts
    .filter((p) => p.type === 'part')
    .map((p) => ({ mesh: p.mesh, matrix: partOnPlate(item, p) }));
  const key = bodies
    .map(
      ({ mesh, matrix }) =>
        `${mesh}:${matrix.map((v, i) => (i < 12 || i > 13 ? v.toFixed(6) : ''))}`,
    )
    .join();
  return shapes(key, () => {
    const meshes = bodies.map((b) => ({ ...b, mesh: getMesh(b.mesh) }));
    const volume = meshes.reduce((v, b) => v + volumeOf(b.mesh) * determinant(b.matrix), 0);
    return { key, slopes: slopesOf(meshes), area: volume / itemBox(item).max[2] };
  });
}

const choices = remembered<number[][]>(40);
const profiles = remembered<number[][]>(60);
/** Layers that suit all of these objects at once. */
function followed(items: Item[], limits: Limits, pace: number): number[][] {
  const tops = items.map((i) => itemBox(i).max[2]);
  const bodies = new Map(items.map(shapeFor).map((s) => [s.key, s.slopes]));
  const key = JSON.stringify([[...bodies.keys()], tops, limits, pace]);
  return profiles(key, () =>
    shared(adaptive([...bodies.values()], Math.max(...tops), limits, pace), tops),
  );
}

/**
 * A profile from a file, made ready for the engine. That drops one without a word unless it starts with the
 * first layer and ends at the top of the object, as it does no more once the object was turned or scaled.
 */
function brought(item: Item, config: Config): number[] | undefined {
  const profile = item.layerHeights;
  if (!profile || profile.length < 4 || profile.length % 2) return;
  if (Math.abs(profile[profile.length - 2] - itemBox(item).max[2]) > 1e-3) return;
  const { first, raft } = limitsOf(item, config);
  if (profile[1] === first) return profile;
  const next = profile.findIndex((z, i) => i % 2 === 0 && z > first);
  if (next < 0) return;
  const start = raft ? [0, first] : [0, first, first, first];
  return [...start, first, heightAt(profile, first), ...profile.slice(next)];
}

/**
 * Roughly how many seconds the layers of objects that are printed together take. A layer takes about as
 * long whether it is thin or thick, but no less than it needs to cool down. This only has to tell which of
 * two ways to divide the same objects is the faster one.
 */
function secondsFor(items: Item[], config: Config, heights: number[][]): number {
  const cooling = bool(config.slow_down_for_layer_cooling) ? num(config.slow_down_layer_time) : 0;
  const layers = new Map<number, number>();
  items.forEach((item, i) => {
    const seconds = 2 + shapeFor(item).area / 280;
    for (const z of layersOf(itemBox(item).max[2], { ...config, ...item.settings }, heights[i])) {
      const at = Math.round(z * 1000);
      layers.set(at, (layers.get(at) ?? 0) + seconds);
    }
  });
  let sum = 0;
  for (const seconds of layers.values()) sum += 1.5 + Math.max(cooling, seconds);
  return sum;
}

/**
 * The profile of each object, as [z, height, …] from the plate to its top; none where all layers are the
 * same. With a `pace` they follow the shape: 0 is the finest, 1 the fastest. Every object can have layers of
 * its own, or all have the same: that is what a prime tower needs, and what is faster when they are small,
 * as nothing has to wait then until a layer with a single object is cool.
 */
export function profilesOf(
  items: Item[],
  config: Config,
  pace?: number,
  tower?: boolean,
): Array<number[] | undefined> {
  if (pace === undefined) return items.map((i) => brought(i, config));
  const found = new Map<Item, number[]>();
  // Who gives an object a layer height of its own wants just that.
  const free = items.filter((i) => !i.settings.layer_height);
  for (const raft of [false, true]) {
    const group = free.filter((i) => !!limitsOf(i, config).raft === raft);
    if (!group.length) continue;
    const limits = limitsOf(group[0], config);
    const own = () => group.map((i) => followed([i], limits, pace)[0]);
    const same = () => followed(group, limits, pace);
    const shapes = group.map((i) => shapeFor(i).key);
    const faster = () => {
      const [a, b] = [own(), same()];
      return secondsFor(group, config, b) < secondsFor(group, config, a) ? b : a;
    };
    const choose = () =>
      new Set(shapes).size === 1 || inTurn(config) ? own() : tower ? same() : faster();
    const cooling = [config.slow_down_for_layer_cooling, config.slow_down_layer_time];
    const key = JSON.stringify([shapes, limits, pace, !!tower, inTurn(config), cooling]);
    choices(key, choose).forEach((heights, i) => {
      found.set(group[i], heights);
    });
  }
  return items.map((i) => found.get(i));
}
