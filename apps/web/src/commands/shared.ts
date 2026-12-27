import { z } from 'zod';
import { rangeOf } from '../engine/layers.ts';
import type { Schema } from '../engine/types.ts';
import { filamentsIn } from '../project/filaments.ts';
import { frameOf } from '../project/frame.ts';
import { areaOnBed, getMesh, itemBox, sizeOf } from '../project/meshes.ts';
import { shapeOf } from '../project/shapes.ts';
import { app, itemsOn, type State } from '../project/store.ts';
import type { Item, Part } from '../project/types.ts';
import type { Catalog } from '../settings/catalog.ts';

export const objectsInput = z
  .array(z.string())
  .optional()
  .describe(
    'Ids or names of objects. Leave out for the selected ones, or the only one on the plate.',
  );

export interface Loaded extends State {
  schema: Schema;
  catalog: Catalog;
}

export function loaded(): Loaded {
  const s = app();
  if (s.failure) throw new Error(s.failure);
  if (!s.schema || !s.catalog) throw new Error('The app is still loading. Try again in a moment.');
  return s as Loaded;
}

export function findItem(ref: string): Item {
  const { items } = app().project;
  const plain = ref.trim().toLowerCase();
  const found =
    items.find((i) => i.id === ref) ??
    items.find((i) => i.name.toLowerCase() === plain) ??
    items.find((i) => i.name.toLowerCase().startsWith(plain));
  if (found) return found;
  const names = items.map((i) => `“${i.name}” (${i.id})`).join(', ');
  throw new Error(
    `There is no object “${ref}”. ${names ? `Objects: ${names}.` : 'The project is empty.'}`,
  );
}

/** A part of an object, by its id or name, if there is one. */
export function partCalled(item: Item, ref: string): Part | undefined {
  const plain = ref.trim().toLowerCase();
  return (
    item.parts.find((p) => p.id === ref) ?? item.parts.find((p) => p.name.toLowerCase() === plain)
  );
}

export function findPart(item: Item, ref: string): Part {
  const found = partCalled(item, ref);
  if (found) return found;
  const parts = item.parts.map((p) => `“${p.name}” (${p.id})`).join(', ');
  throw new Error(`“${item.name}” has no part “${ref}”. Its parts: ${parts}.`);
}

/** The objects a command is about. */
export function targets(refs: string[] | undefined): Item[] {
  const s = app();
  if (refs?.length) return refs.map(findItem);
  const selected = s.project.items.filter((i) => s.selection.includes(i.id));
  if (selected.length) return selected;
  const here = itemsOn(s.project, s.plate);
  if (here.length === 1) return here;
  if (!here.length) throw new Error('There is no object on this plate yet.');
  throw new Error(
    `Say which object: ${here.map((i) => `“${i.name}” (${i.id})`).join(', ')}, or select one.`,
  );
}

export const round = (v: number, digits = 2) => Number(v.toFixed(digits));

export function describePart(item: Item, part: Part) {
  const { center, size } = frameOf(item, part);
  const shape = part.type === 'part' ? null : shapeOf(getMesh(part.mesh));
  const { extruder, ...settings } = part.settings;
  return {
    id: part.id,
    name: part.name,
    type: part.type,
    ...(shape ? { shape } : {}),
    size_mm: size.map((v) => round(v)),
    center_mm: center.map((v) => round(v)),
    ...(Number(extruder) ? { filament: Number(extruder) } : {}),
    ...(Object.keys(settings).length ? { settings } : {}),
  };
}

/** The layers of an object, when they are not all as high as the setting says. */
export function describeLayers(item: Item) {
  const { project, schema, catalog } = app();
  const range = schema && catalog && rangeOf(item, project, schema, catalog);
  if (!range) return null;
  const { layers, least, most } = range;
  return { count: layers, thinnest_mm: round(least), thickest_mm: round(most) };
}

export function describeItem(item: Item) {
  const box = itemBox(item);
  const layers = describeLayers(item);
  const { extruder: _, ...settings } = item.settings;
  return {
    id: item.id,
    name: item.name,
    plate: app().project.plates.findIndex((p) => p.id === item.plate) + 1,
    size_mm: sizeOf(box).map((v) => round(v)),
    center_mm: [0, 1].map((i) => round((box.min[i] + box.max[i]) / 2)),
    bottom_mm: round(box.min[2]),
    flat_on_bed_mm2: Math.round(areaOnBed(item)),
    ...(item.printable ? {} : { printable: false }),
    ...(app().project.filaments.length > 1 ? { filaments: filamentsIn([item]) } : {}),
    ...(item.parts.length > 1 || item.parts[0].type !== 'part'
      ? { parts: item.parts.map((p) => describePart(item, p)) }
      : {}),
    ...(Object.keys(settings).length ? { settings } : {}),
    ...(layers ? { layers } : {}),
  };
}

export const names = (items: Item[]) =>
  items.length === 1 ? `“${items[0].name}”` : `${items.length} objects`;
