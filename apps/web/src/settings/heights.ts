/** Where the layers of an object lie. */
import { app } from '../project/store.ts';
import type { Item } from '../project/types.ts';
import { configOf } from './edit.ts';
import { num } from './values.ts';

/** The height of the first layer of an object, and of the others. */
export function layersOf(item: Item): { first: number; step: number } {
  const { schema, catalog, project } = app();
  if (!schema || !catalog) return { first: 0.2, step: 0.2 };
  const config = configOf(schema, catalog, project);
  const step = num(item.settings.layer_height ?? config.layer_height) || 0.2;
  return { first: num(config.initial_layer_print_height) || step, step };
}

/** The whole layers that lie nearest to a stretch of height; at least one. */
export function wholeLayers(item: Item, from: number, to: number): [low: number, high: number] {
  const { first, step } = layersOf(item);
  const border = (z: number) => Math.max(0, Math.round((z - first) / step) + 1);
  const height = (n: number) => (n ? first + (n - 1) * step : 0);
  const low = border(from);
  return [height(low), height(Math.max(low + 1, border(to)))];
}
