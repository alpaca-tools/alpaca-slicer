/** What the engine gets to see of the project. */
import { multiply } from '@alpaca/formats';
import { getMesh, itemMatrix } from '../project/meshes.ts';
import type { Item, Project } from '../project/types.ts';
import type { Catalog } from '../settings/catalog.ts';
import { resolve } from '../settings/resolve.ts';
import type { Config, JobObject, Schema, SliceJob } from './types.ts';

export function jobObject(item: Item): JobObject {
  const m = itemMatrix(item);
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
      transform: multiply(m, p.matrix),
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
  return {
    config: plateConfig(project, plate, schema, catalog),
    objects: printed(project, plate).map(jobObject),
    customGcodes: project.plates.find((p) => p.id === plate)?.events,
    mixedTemperatures: project.mixedTemperatures,
  };
}

const keys = new WeakMap<Project, Map<string, string>>();

/** Two states with the same key give the same G-code. Meshes never change, so their ids stand for them. */
export function jobKey(project: Project, plate: string): string {
  const known = keys.get(project) ?? new Map<string, string>();
  keys.set(project, known);
  let key = known.get(plate);
  if (key === undefined) {
    const { printer, process, filaments, bedType } = project;
    const p = project.plates.find((x) => x.id === plate);
    const items = printed(project, plate).map(({ id, plate, ...rest }) => rest);
    const mixed = !!project.mixedTemperatures;
    key = JSON.stringify([printer, process, filaments, bedType, p?.events, p?.tower, mixed, items]);
    known.set(plate, key);
  }
  return key;
}
