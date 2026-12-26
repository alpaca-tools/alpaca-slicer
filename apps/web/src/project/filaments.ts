/** Filaments are known by their number, so removing one changes everything that names a later one. */
import { mapPaint, type Paint } from '@alpaca/formats';
import type { Config } from '../engine/types.ts';
import { coatOf, statesOf } from '../paint/coat.ts';
import { isFilamentNumber } from '../settings/dialect.ts';
import type { Choice } from '../settings/resolve.ts';
import { num } from '../settings/values.ts';
import type { Item, Part, Project } from './types.ts';

/** The filament of a part, counted from 0. */
export const slotOf = (item: Item, part: Part): number =>
  Math.max(0, Number(part.settings.extruder || item.settings.extruder || 1) - 1);

/** Settings that give some kinds of lines a filament of their own, whatever the object is printed in. */
export const LINE_FILAMENTS = [
  'outer_wall_filament_id',
  'inner_wall_filament_id',
  'sparse_infill_filament_id',
  'internal_solid_filament_id',
  'top_surface_filament_id',
  'bottom_surface_filament_id',
];

/** The filaments that objects are printed in, counted from 1; those of supports are left out. */
export function filamentsIn(items: Item[], config: Config = {}): number[] {
  const found = new Set<number>();
  for (const item of items) {
    for (const p of item.parts) {
      if (p.type === 'part' || (p.type === 'modifier' && p.settings.extruder))
        found.add(slotOf(item, p) + 1);
      if (p.type === 'part') for (const s of statesOf(coatOf(p.paint.color))) found.add(s);
    }
    for (const key of LINE_FILAMENTS) found.add(num(item.settings[key] ?? config[key]));
  }
  // 0 and nothing at all stand for the filament of the object.
  return [...found].filter((n) => n > 0).sort((a, b) => a - b);
}

/** What used the removed filament goes back to the filament of its object, and an object to the first one. */
export function withoutFilament(project: Project, number: number): Project {
  const moved = (n: number, instead: number) => (n === number ? instead : n > number ? n - 1 : n);

  const settings = <T extends string | string[]>(own: Record<string, T>): Record<string, T> =>
    Object.fromEntries(
      Object.entries(own).map(([key, value]) => {
        if (typeof value !== 'string' || !(key === 'extruder' || isFilamentNumber(key)))
          return [key, value];
        return [key, String(moved(Number(value), key === 'extruder' ? 1 : 0)) as T];
      }),
    );
  const choice = (c: Choice): Choice => ({
    ...c,
    changes: settings(c.changes),
    ...(c.base && { base: settings(c.base) }),
  });
  const paint = ({ color, ...rest }: Paint): Paint => {
    const left = (color ?? [])
      .map(([facet, code]): [number, string] => [facet, mapPaint(code, (n) => moved(n, 0))])
      .filter(([, code]) => code);
    return left.length ? { ...rest, color: left } : rest;
  };
  const item = (i: Item): Item => ({
    ...i,
    settings: settings(i.settings),
    parts: i.parts.map((p) => ({
      ...p,
      settings: settings(p.settings),
      paint: paint(p.paint),
    })),
  });

  return {
    ...project,
    process: choice(project.process),
    filaments: project.filaments.filter((_, i) => i !== number - 1),
    items: project.items.map(item),
    plates: project.plates.map((p) => ({
      ...p,
      events: p.events
        .filter((e) => e.type !== 'tool_change' || e.extruder !== number)
        .map((e) => (e.extruder ? { ...e, extruder: moved(e.extruder, 1) } : e)),
    })),
  };
}
