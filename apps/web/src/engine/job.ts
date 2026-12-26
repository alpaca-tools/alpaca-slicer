/** What the engine gets to see of the project. */
import { eventsOn, heeded } from '../project/events.ts';
import { getMesh, partOnPlate } from '../project/meshes.ts';
import type { Item, Project } from '../project/types.ts';
import type { Catalog } from '../settings/catalog.ts';
import { resolve } from '../settings/resolve.ts';
import type { Config, JobObject, Schema, SliceJob } from './types.ts';

export function jobObject(item: Item): JobObject {
  // The engine needs a solid part first: it stands for the object.
  const parts = [...item.parts].sort(
    (a, b) => Number(b.type === 'part') - Number(a.type === 'part'),
  );
  return {
    name: item.name,
    config: item.settings,
    parts: parts.map((p) => ({
      name: p.name,
      type: p.type,
      mesh: getMesh(p.mesh),
      transform: partOnPlate(item, p),
      config: p.settings,
      paint: p.paint,
    })),
    ...(item.layerHeights?.length ? { layerHeightProfile: item.layerHeights } : {}),
  };
}

export const printed = (project: Project, plate: string): Item[] =>
  project.items.filter(
    (i) => i.plate === plate && i.printable && i.parts.some((p) => p.type === 'part'),
  );

export function plateConfig(
  project: Project,
  plate: string,
  schema: Schema,
  catalog: Catalog,
): Config {
  const config = resolve(schema, catalog, project);
  const tower = project.plates.find((p) => p.id === plate)?.tower;
  if (tower) {
    config.wipe_tower_x = [String(tower[0])];
    config.wipe_tower_y = [String(tower[1])];
  }
  return config;
}

export function jobFor(
  project: Project,
  plate: string,
  schema: Schema,
  catalog: Catalog,
): SliceJob {
  const config = plateConfig(project, plate, schema, catalog);
  const items = printed(project, plate);
  return {
    config,
    objects: items.map(jobObject),
    customGcodes: heeded(eventsOn(project, plate), items, config),
    mixedTemperatures: project.mixedTemperatures,
  };
}

const ids = new WeakMap<object, number>();
let count = 0;
/** Paint never changes either, there is only new paint. Its codes can be half a million letters. */
export const idOf = (paint: object): number => {
  if (!ids.has(paint)) ids.set(paint, ++count);
  return ids.get(paint)!;
};

const keys = new WeakMap<Project, Map<string, string>>();

/** Two states with the same key give the same G-code. Meshes never change, so their ids stand for them. */
export function jobKey(project: Project, plate: string): string {
  const known = keys.get(project) ?? new Map<string, string>();
  keys.set(project, known);
  let key = known.get(plate);
  if (key === undefined) {
    const { printer, process, filaments, bedType } = project;
    const p = project.plates.find((x) => x.id === plate);
    const items = printed(project, plate).map(({ id, plate, parts, ...rest }) => ({
      ...rest,
      parts: parts.map(({ paint, ...part }) => ({
        ...part,
        paint: Object.entries(paint).map(([layer, codes]) => [layer, idOf(codes)]),
      })),
    }));
    const mixed = !!project.mixedTemperatures;
    key = JSON.stringify([printer, process, filaments, bedType, p?.events, p?.tower, mixed, items]);
    known.set(plate, key);
  }
  return key;
}
