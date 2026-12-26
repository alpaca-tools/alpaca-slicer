/** Where the layers of objects end, from the plate up. */
import { layersOf } from '@alpaca/live';
import { itemBox } from '../project/meshes.ts';
import { app } from '../project/store.ts';
import type { Item, Project } from '../project/types.ts';
import type { Catalog } from '../settings/catalog.ts';
import { configOf } from '../settings/edit.ts';
import { heightsOn, printed } from './job.ts';
import type { Schema } from './types.ts';

export function endsOf(item: Item, project: Project, schema: Schema, catalog: Catalog): number[] {
  const config = { ...configOf(schema, catalog, project), ...item.settings };
  const heights = heightsOn(project, item.plate, schema, catalog).get(item.id);
  return layersOf(itemBox(item).max[2], config, heights);
}

/** The heights at which any object of a plate ends a layer. */
export function endsOn(
  project: Project,
  plate: string,
  schema: Schema,
  catalog: Catalog,
): number[] {
  const all = printed(project, plate).flatMap((i) => endsOf(i, project, schema, catalog));
  return [...new Set(all)].sort((a, b) => a - b);
}

export interface Range {
  layers: number;
  least: number;
  most: number;
}

/** How high the layers of an object are, the first one aside; null when all are the same. */
export function rangeOf(
  item: Item,
  project: Project,
  schema: Schema,
  catalog: Catalog,
): Range | null {
  if (!heightsOn(project, item.plate, schema, catalog).has(item.id)) return null;
  const ends = endsOf(item, project, schema, catalog);
  if (ends.length < 2) return null;
  let [least, most] = [Infinity, 0];
  for (let i = 1; i < ends.length; i++) {
    least = Math.min(least, ends[i] - ends[i - 1]);
    most = Math.max(most, ends[i] - ends[i - 1]);
  }
  return { layers: ends.length, least, most };
}

export interface Band {
  low: number;
  high: number;
  /** The height of its thinnest layer. */
  layer: number;
}

/** The whole layers that lie nearest to a stretch of height; at least one. */
export function wholeLayers(item: Item, from: number, to: number): Band {
  const { project, schema, catalog } = app();
  const ends = schema && catalog ? endsOf(item, project, schema, catalog) : [];
  const top = itemBox(item).max[2];
  if (!ends.length) return { low: 0, high: top, layer: 0.2 };
  // What is left above the last layer belongs to it.
  const borders = [0, ...ends.slice(0, -1), Math.max(top, ends[ends.length - 1])];
  const near = (z: number) => {
    const above = borders.findIndex((b) => b >= z);
    if (above < 1) return above ? borders.length - 1 : 0;
    return z - borders[above - 1] < borders[above] - z ? above - 1 : above;
  };
  const first = Math.min(near(from), ends.length - 1);
  const last = Math.max(first + 1, near(to));
  let layer = Infinity;
  for (let i = first; i < last; i++) layer = Math.min(layer, borders[i + 1] - borders[i]);
  return { low: borders[first], high: borders[last], layer };
}
