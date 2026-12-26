import { z } from 'zod';
import type { Schema } from '../engine/types.ts';
import { filamentsIn } from '../project/filaments.ts';
import { itemBox, sizeOf } from '../project/meshes.ts';
import { app, itemsOn, type State } from '../project/store.ts';
import type { Item } from '../project/types.ts';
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

export function describeItem(item: Item) {
  const box = itemBox(item);
  return {
    id: item.id,
    name: item.name,
    plate: app().project.plates.findIndex((p) => p.id === item.plate) + 1,
    size_mm: sizeOf(box).map((v) => round(v)),
    center_mm: [0, 1].map((i) => round((box.min[i] + box.max[i]) / 2)),
    bottom_mm: round(box.min[2]),
    printable: item.printable,
    ...(app().project.filaments.length > 1 ? { filaments: filamentsIn([item]) } : {}),
    ...(item.parts.length > 1 || item.parts[0].type !== 'part'
      ? {
          parts: item.parts.map((p) => ({
            id: p.id,
            name: p.name,
            type: p.type,
            ...(Object.keys(p.settings).length ? { settings: p.settings } : {}),
          })),
        }
      : {}),
    ...(Object.keys(item.settings).length ? { settings: item.settings } : {}),
  };
}

export const names = (items: Item[]) =>
  items.length === 1 ? `“${items[0].name}”` : `${items.length} objects`;
