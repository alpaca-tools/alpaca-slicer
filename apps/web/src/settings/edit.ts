/** One view of every setting, wherever its value lives: printer, process, filament, object or part. */
import type { Config, OptionDef, Schema } from '../engine/types.ts';
import type { Item, Project } from '../project/types.ts';
import type { Catalog, PresetKind } from './catalog.ts';
import { PAGES } from './layout.ts';
import { nameOf } from './names.ts';
import { matters } from './relevance.ts';
import { type Choice, layerOf, resolve } from './resolve.ts';
import { at, defaultOf, entryType, isList, list, parseInput, same } from './values.ts';

export interface Where {
  kind: 'process' | 'printer' | 'filament' | 'object';
  /** 0-based filament. */
  slot?: number;
  object?: string;
  part?: string;
}

const resolved = new WeakMap<object, Array<{ parts: unknown[]; config: Config }>>();
/** The project's full configuration; the same project settings give the same object. */
export function configOf(schema: Schema, catalog: Catalog, project: Project): Config {
  const { printer, process, filaments, bedType, purge } = project;
  const parts = [printer, process, filaments, bedType, purge];
  const known = resolved.get(project.process) ?? [];
  const hit = known.find((k) => k.parts.every((p, i) => p === parts[i]));
  if (hit) return hit.config;
  const config = resolve(schema, catalog, project);
  resolved.set(project.process, [...known.slice(-3), { parts, config }]);
  return config;
}

/** Settings nobody should change by hand: what Orca derives, or what makes no sense for Bambu printers. */
const HIDDEN =
  /^(print_host|printhost|host_type|printer_technology|inherits|compatible_|upward_|default_(filament|print)_profile|default_bed_type|printer_(model|variant)|.*_extruder_(id|variant)|extruder_(type|variant_list|max_nozzle_count|colour)|physical_extruder|master_extruder|default_nozzle_volume|filament_dev_|bed_custom_|thumbnails|calib_|wiping_volumes|wipe_tower_[xy]$|parallel_print|support_parallel|filament_(colour|multi_colour|colour_type|ids|settings_id|map|self_index)|flashforge|belt_|imex_|nozzle_flush_dataset|gcode_flavor|flush_volumes|curr_bed_type|post_process|.*mixed_color.*|.*plugin.*|is_imex|enable_belt_)/;

export const isEditable = (key: string, def: OptionDef | undefined): def is OptionDef =>
  !!def && def.type !== 'none' && !def.readonly && def.scope !== 'other' && !HIDDEN.test(key);

export const kindOf = (def: OptionDef): Where['kind'] =>
  def.scope === 'filament' ? 'filament' : def.scope === 'machine' ? 'printer' : 'process';

/** Whether an object, or one of its parts, may have a value of its own. */
export const mayOwn = (def: OptionDef, part = false): boolean =>
  def.scope === 'print' && (part ? def.level === 'part' : !!def.level);

const PRESET_KIND: Record<string, PresetKind> = {
  process: 'process',
  printer: 'machine',
  filament: 'filament',
};

export function choiceAt(project: Project, where: Where): Choice {
  if (where.kind === 'filament') {
    const f = project.filaments[where.slot ?? 0];
    if (!f) throw new Error(`There are ${project.filaments.length} filaments.`);
    return f;
  }
  return where.kind === 'printer' ? project.printer : project.process;
}

export function overridesAt(project: Project, where: Where): Record<string, string> {
  const item = project.items.find((i) => i.id === where.object);
  if (!item) throw new Error('There is no such object.');
  if (!where.part) return item.settings;
  const part = item.parts.find((p) => p.id === where.part);
  if (!part) throw new Error('There is no such part.');
  return part.settings;
}

export interface Value {
  /** As the engine spells it; lists show their first entry. */
  value: string;
  /** What it would be without the change here. */
  before: string;
  changed: boolean;
  /** For what a filament may leave to the printer or process (`nil`): the value from there. */
  inherited?: string;
}

/** Where a filament setting gets its value from as long as the filament has none of its own. */
function outerKey(schema: Schema, key: string): string | null {
  const def = schema.options[key];
  if (!def?.nullable || !key.startsWith('filament_')) return null;
  const outer = key.slice('filament_'.length);
  return schema.options[outer] ? outer : null;
}

/** Orca's spelling for agents, who know a value left open as "default". */
export const spoken = (value: string): string => (value === 'nil' ? 'default' : value);

/** What a person or agent typed, in Orca's spelling. */
export const parseSetting = (schema: Schema, key: string, input: string | number | boolean) =>
  outerKey(schema, key) && /^\s*(nil|default)\s*$/i.test(String(input))
    ? 'nil'
    : parseInput(schema.options[key], input);

const show = (def: OptionDef, v: Config[string] | undefined): string => {
  const value = v ?? defaultOf(def);
  // Points only make sense together, single values repeat for each nozzle variant.
  return def.type === 'points' ? list(value).join(',') : (at(value) ?? '');
};

export function valueAt(
  schema: Schema,
  catalog: Catalog,
  project: Project,
  key: string,
  where: Where,
): Value {
  const def = schema.options[key];
  if (where.kind === 'object') {
    const own = overridesAt(project, where)[key];
    const item = project.items.find((i) => i.id === where.object)!;
    const outer = where.part ? item.settings[key] : undefined;
    const before = outer ?? show(def, configOf(schema, catalog, project)[key]);
    return { value: own ?? before, before, changed: own !== undefined };
  }
  const choice = choiceAt(project, where);
  const before = show(def, layerOf(catalog, PRESET_KIND[where.kind], choice)[key]);
  const own = choice.changes[key];
  const outer = outerKey(schema, key);
  return {
    value: own === undefined ? before : show(def, own),
    before,
    changed: own !== undefined,
    ...(outer
      ? { inherited: show(schema.options[outer], configOf(schema, catalog, project)[outer]) }
      : {}),
  };
}

/** Sets (or, with null, resets) one setting. A value equal to the preset's is no change. */
export function withSetting(
  schema: Schema,
  catalog: Catalog,
  project: Project,
  key: string,
  value: string | null,
  where: Where,
): Project {
  if (where.kind === 'object') {
    const put = (own: Record<string, string>) => {
      const { [key]: _, ...rest } = own;
      return value === null ? rest : { ...rest, [key]: value };
    };
    const change = (i: Item): Item =>
      where.part
        ? {
            ...i,
            parts: i.parts.map((p) =>
              p.id === where.part ? { ...p, settings: put(p.settings) } : p,
            ),
          }
        : { ...i, settings: put(i.settings) };
    return { ...project, items: project.items.map((i) => (i.id === where.object ? change(i) : i)) };
  }
  const def = schema.options[key];
  const choice = choiceAt(project, where);
  const { [key]: _, ...rest } = choice.changes;
  const wanted =
    value === null
      ? null
      : def.type === 'points'
        ? value.split(',')
        : isList(def.type)
          ? [value]
          : value;
  const preset = layerOf(catalog, PRESET_KIND[where.kind], choice)[key];
  const unchanged =
    wanted === null ||
    (Array.isArray(wanted) && wanted.length === 1
      ? list(preset ?? defaultOf(def)).every((v) => same(v, wanted[0]))
      : same(preset ?? defaultOf(def), wanted));
  const next = { ...choice, changes: unchanged ? rest : { ...rest, [key]: wanted! } };
  if (where.kind === 'filament')
    return {
      ...project,
      filaments: project.filaments.map((f, i) => (i === (where.slot ?? 0) ? { ...f, ...next } : f)),
    };
  return where.kind === 'printer' ? { ...project, printer: next } : { ...project, process: next };
}

const places = new Map<string, string>();
for (const p of PAGES)
  for (const g of p.groups)
    for (const k of g.keys)
      places.set(k, p.title === g.title ? p.title : `${p.title}, ${g.title.toLowerCase()}`);
export const placeOf = (key: string): string => places.get(key) ?? 'More';

const fold = (s: string) => s.toLowerCase().replace(/[_-]+/g, ' ');

/** Everyday words that Orca calls something else. */
const SYNONYMS: Array<[RegExp, string]> = [
  [/\bperimeters?\b|\bwalls\b/, 'wall loops'],
  [/\bfill\b|\bfilling\b/, 'infill'],
  [/\bvase\b/, 'spiral'],
  [/\bplate temp|\bbed temp/, 'plate temp'],
  [/\bstrength\b|\bstrong/, 'infill density wall loops'],
  [/\bstringing\b/, 'retraction length'],
  [/\belephant/, 'elefant foot'],
  [/\bnozzle temp|\bhotend\b/, 'nozzle temperature'],
  [/\bthickness\b/, 'layer height shell thickness'],
  [/\btolerance\b/, 'compensation'],
];

/** How likely it is that someone looks for a setting of the print, and not of the filament or the printer. */
const NEAR: Partial<Record<string, number>> = { print: 5, filament: 1 };

/** Settings that fit the words, best first. What does something right now goes before what doesn't. */
export function searchSettings(
  schema: Schema,
  query: string,
  counts: (key: string) => boolean = () => true,
): string[] {
  const plain = fold(query.trim());
  if (!plain) return [];
  let words = plain.split(/\s+/);
  const extra = SYNONYMS.filter(([p]) => p.test(plain)).flatMap(([, w]) => w.split(' '));
  const score = (key: string, def: OptionDef): number => {
    const name = fold(nameOf(key, def));
    const id = fold(key);
    if (id === plain || name === plain) return 1000;
    let total = 0;
    for (const w of words) {
      if (name.split(/\W+/).includes(w)) total += 12;
      else if (name.includes(w)) total += 8;
      else if (id.includes(w)) total += 6;
      else if (fold(placeOf(key)).includes(w)) total += 3;
      else if (fold(def.tooltip).includes(w)) total += 1;
      else return 0;
    }
    total += { simple: 4, advanced: 1.5, expert: 0 }[def.mode] ?? 0;
    total += NEAR[def.scope] ?? 0;
    if (!counts(key)) total -= 6;
    return total - name.length / 60;
  };
  const rank = () =>
    Object.entries(schema.options)
      .filter(([k, d]) => isEditable(k, d))
      .map(([k, d]) => [score(k, d), k] as const)
      .filter(([s]) => s > 0)
      .sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1]))
      .map(([, k]) => k);
  const found = rank();
  if (!extra.length) return found;
  words = extra.slice(0, 2);
  return [...new Set([...rank(), ...found])];
}

/** The settings that hold in one place: those of the print, with the object's and the part's own on top. */
export function configAt(
  schema: Schema,
  catalog: Catalog,
  project: Project,
  where: Pick<Where, 'object' | 'part'> = {},
): Config {
  const config = configOf(schema, catalog, project);
  const item = where.object && project.items.find((i) => i.id === where.object);
  if (!item) return config;
  const part = item.parts.find((p) => p.id === where.part);
  return { ...config, ...item.settings, ...part?.settings };
}

/** Whether a setting changes anything there. */
export const relevant = (
  schema: Schema,
  catalog: Catalog,
  project: Project,
  key: string,
  where?: Where,
): boolean =>
  matters(
    key,
    configAt(schema, catalog, project, where),
    project.items.some((i) => i.parts.some((p) => p.paint.fuzzy?.length)),
  );

/** Everything that differs from the presets, in the order of the settings pages. */
export function changedSettings(project: Project): Array<{ key: string; where: Where }> {
  const out: Array<{ key: string; where: Where }> = [];
  for (const key of Object.keys(project.process.changes))
    out.push({ key, where: { kind: 'process' } });
  project.filaments.forEach((f, slot) => {
    for (const key of Object.keys(f.changes)) out.push({ key, where: { kind: 'filament', slot } });
  });
  for (const key of Object.keys(project.printer.changes))
    out.push({ key, where: { kind: 'printer' } });
  return out;
}

export function choiceLabel(def: OptionDef, value: string): string {
  const i = def.enumValues?.indexOf(value) ?? -1;
  return (i >= 0 && def.enumLabels?.[i]) || value;
}

/** For reading: "On", "Gyroid", "0.2 mm", "Default (0.8 mm)". */
export function readable(def: OptionDef, value: string, inherited?: string): string {
  const type = entryType(def.type);
  if (value === 'nil') return inherited ? `Default (${readable(def, inherited)})` : 'Default';
  if (type === 'bool') return value === '1' ? 'On' : 'Off';
  if (type === 'enum') return choiceLabel(def, value);
  if (type === 'point' && value.includes(',')) {
    // An area, by its size.
    const points = value.split(',').map((p) => p.split('x').map(Number));
    const [w, d] = [0, 1].map((k) => {
      const along = points.map((p) => p[k]);
      return Math.max(...along) - Math.min(...along);
    });
    if (w > 0 && d > 0) return `${w} × ${d} mm`;
  }
  if (/percent/i.test(type) && value.endsWith('%')) return value.replace('%', ' %');
  const unit = def.sidetext.replace(/ or %/, '');
  return value && unit && unit !== '%' ? `${value} ${unit}` : value;
}
