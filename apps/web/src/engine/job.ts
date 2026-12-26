/** What the engine gets to see of the project. */
import { paintStates } from '@alpaca/formats';
import { eventsOn, heeded } from '../project/events.ts';
import { LINE_FILAMENTS } from '../project/filaments.ts';
import { getMesh, partOnPlate } from '../project/meshes.ts';
import type { Item, Project } from '../project/types.ts';
import type { Catalog } from '../settings/catalog.ts';
import { resolve } from '../settings/resolve.ts';
import { at, bool, list, num } from '../settings/values.ts';
import { profilesOf } from './heights.ts';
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

const SUPPORT = ['support_filament', 'support_interface_filament'];

/** The filaments that a plate prints with, starting at 1. */
export function filamentsOf(job: SliceJob): number[] {
  const count = list(job.config.filament_colour).length || 1;
  const used = new Set<number>();
  const add = (v: unknown) => {
    const n = Number(v);
    if (n >= 1 && n <= count) used.add(n);
  };
  for (const o of job.objects) {
    const own = (key: string) => at(o.config[key]) ?? at(job.config[key]);
    const base = at(o.config.extruder) || '1';
    for (const p of o.parts) {
      if (p.type !== 'part' && p.type !== 'modifier') continue;
      if (p.type === 'part' || p.config.extruder) add(at(p.config.extruder) || base);
      const states = new Set<number>();
      for (const [, code] of p.paint?.color ?? []) paintStates(code, states);
      for (const s of states) add(s);
    }
    for (const key of LINE_FILAMENTS) add(own(key));
    if (own('enable_support') === '1' || Number(own('raft_layers')) > 0)
      for (const key of SUPPORT) add(own(key));
  }
  for (const e of job.customGcodes ?? []) if (e.type === 'tool_change') add(e.extruder);
  return [...used].sort((a, b) => a - b);
}

/** Whether these filaments call for a prime tower. */
export const hasTower = (config: Config, filaments: number[]): boolean =>
  bool(config.enable_prime_tower) &&
  (filaments.length > 1 || /smooth/i.test(at(config.timelapse_type) ?? ''));

/** Trees of the usual kind need even layers, so uneven ones are held up by the next best. */
function propped(own: Config, config: Config): Config {
  const get = (key: string) => own[key] ?? config[key];
  const props = bool(get('enable_support')) || num(get('raft_layers')) > 0;
  const trees = at(get('support_type'))?.startsWith('tree');
  const usual = /^(default)?$/.test(at(get('support_style')) ?? '');
  return props && trees && usual ? { ...own, support_style: 'tree_hybrid' } : own;
}

export function jobFor(
  project: Project,
  plate: string,
  schema: Schema,
  catalog: Catalog,
): SliceJob {
  const config = plateConfig(project, plate, schema, catalog);
  const items = printed(project, plate);
  const job: SliceJob = {
    config,
    objects: items.map(jobObject),
    customGcodes: heeded(eventsOn(project, plate), items, config),
    mixedTemperatures: project.mixedTemperatures,
  };
  const { adaptive } = project;
  const tower = adaptive !== undefined && items.length > 1 && hasTower(config, filamentsOf(job));
  profilesOf(items, config, adaptive, tower).forEach((layerHeightProfile, i) => {
    const o = job.objects[i];
    if (layerHeightProfile)
      job.objects[i] = { ...o, layerHeightProfile, config: propped(o.config, config) };
  });
  return job;
}

const known = new WeakMap<Project, Map<string, Map<string, number[]>>>();
/** The layer heights of the objects on a plate that have no even layers, by their ids. */
export function heightsOn(
  project: Project,
  plate: string,
  schema: Schema,
  catalog: Catalog,
): Map<string, number[]> {
  const plates = known.get(project) ?? new Map<string, Map<string, number[]>>();
  known.set(project, plates);
  let heights = plates.get(plate);
  if (!heights) {
    heights = new Map();
    const { config, objects } = jobFor(project, plate, schema, catalog);
    const items = printed(project, plate);
    for (const item of project.items) {
      if (item.plate !== plate) continue;
      const i = items.indexOf(item);
      const profile =
        i < 0 ? profilesOf([item], config, project.adaptive)[0] : objects[i].layerHeightProfile;
      if (profile) heights.set(item.id, profile);
    }
    plates.set(plate, heights);
  }
  return heights;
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
    const { adaptive } = project;
    const rest = [p?.events, p?.tower, mixed, adaptive];
    key = JSON.stringify([printer, process, filaments, bedType, ...rest, items]);
    known.set(plate, key);
  }
  return key;
}
