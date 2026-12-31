import { z } from 'zod';
import type { OptionDef } from '../engine/types.ts';
import { isHeadless } from '../local/client.ts';
import { withoutFilament } from '../project/filaments.ts';
import { bedFor } from '../project/import.ts';
import { app, changeItems, commit, notify } from '../project/store.ts';
import type { Project } from '../project/types.ts';
import type { PresetKind, Printer } from '../settings/catalog.ts';
import {
  changedSettings,
  choiceAt,
  configOf,
  isEditable,
  kindOf,
  mayOwn,
  parseSetting,
  placeOf,
  readable,
  relevant,
  searchSettings,
  spoken,
  valueAt,
  type Where,
  withSetting,
} from '../settings/edit.ts';
import { bring } from '../settings/makers.ts';
import { findByName } from '../settings/match.ts';
import { nameOf } from '../settings/names.ts';
import { firstBedType, purgePair, usualPurge } from '../settings/resolve.ts';
import { forgetPreset, savedPresets, savePreset } from '../settings/saved.ts';
import { entryType, list, parseInput } from '../settings/values.ts';
import { inBrowser } from '../storage.ts';
import { command } from './registry.ts';
import {
  describeLayers,
  findItem,
  findPart,
  loaded,
  names,
  objectsInput,
  targets,
} from './shared.ts';

function option(key: string): OptionDef {
  const { schema } = loaded();
  const def = schema.options[key];
  if (isEditable(key, def)) return def;
  const near = searchSettings(schema, key).slice(0, 5);
  throw new Error(
    `There is no setting “${key}”.${near.length ? ` Did you mean ${near.join(', ')}?` : ' Use find_settings.'}`,
  );
}

const placeInput = {
  object: z
    .string()
    .optional()
    .describe('Id or name of one object: applies there only, not to the whole print'),
  part: z.string().optional().describe('Id or name of a part of that object'),
  filament: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Number of the filament, for filament settings. Leave out for the first one.'),
};

function whereFor(
  key: string,
  def: OptionDef,
  at: { object?: string; part?: string; filament?: number },
): Where {
  if (at.object) {
    const item = findItem(at.object);
    if (!mayOwn(def))
      throw new Error(`${nameOf(key, def)} applies to the whole print, not to one object.`);
    if (!at.part) return { kind: 'object', object: item.id };
    const part = findPart(item, at.part);
    if (!mayOwn(def, true))
      throw new Error(`${nameOf(key, def)} applies to a whole object, not to one of its parts.`);
    if (part.type !== 'part' && part.type !== 'modifier')
      throw new Error(`“${part.name}” is not printed, so it has no settings.`);
    return { kind: 'object', object: item.id, part: part.id };
  }
  if (at.part) throw new Error('Say which object the part belongs to.');
  const kind = kindOf(def);
  return kind === 'filament' ? { kind, slot: (at.filament ?? 1) - 1 } : { kind };
}

function describe(key: string, where?: Where) {
  const { schema, catalog, project } = loaded();
  const def = schema.options[key];
  const w = where ?? whereFor(key, def, {});
  const v = valueAt(schema, catalog, project, key, w);
  return {
    key,
    name: nameOf(key, def),
    value: spoken(v.value),
    ...(v.inherited === undefined ? {} : { default: v.inherited }),
    ...(v.changed ? { preset_value: spoken(v.before) } : {}),
    ...(def.sidetext ? { unit: def.sidetext } : {}),
  };
}

export const findSettings = command({
  name: 'find_settings',
  title: 'Find settings',
  description:
    'Searches the more than 600 print settings by everyday words (“walls”, “bed temperature”, “stringing”) and returns keys, current values, what each does and which values it takes. Use it before change_settings when you are not sure of a key.',
  input: z.object({ query: z.string().min(1), limit: z.number().int().min(1).max(30).default(8) }),
  effect: 'none',
  run({ query, limit }) {
    const { schema, catalog, project } = loaded();
    const counts = (key: string) => relevant(schema, catalog, project, key);
    const keys = searchSettings(schema, query, counts);
    return {
      settings: keys.slice(0, limit).map((key) => {
        const def = schema.options[key];
        const type = entryType(def.type);
        return {
          ...describe(key),
          about: def.tooltip.split('\n')[0].slice(0, 300),
          type,
          ...(type === 'enum' ? { values: def.enumValues } : {}),
          ...(def.min !== null ? { min: def.min } : {}),
          ...(def.max !== null ? { max: def.max } : {}),
          belongs_to: kindOf(def),
          page: placeOf(key),
          // Where a value of its own is possible besides the one for the whole print.
          own_value_for: mayOwn(def, true) ? 'objects and parts' : mayOwn(def) ? 'objects' : 'none',
          ...(relevant(schema, catalog, project, key)
            ? {}
            : { note: 'Has no effect with the current settings.' }),
        };
      }),
      more: Math.max(0, keys.length - limit),
    };
  },
});

export const getSettings = command({
  name: 'get_settings',
  title: 'Read settings',
  description:
    'Reads settings by key. Without keys it returns everything that was changed from the chosen presets.',
  input: z.object({ keys: z.array(z.string()).max(50).optional(), ...placeInput }),
  effect: 'none',
  run({ keys, ...place }) {
    if (!keys)
      return { changed: changedSettings(app().project).map((c) => describe(c.key, c.where)) };
    return { settings: keys.map((k) => describe(k, whereFor(k, option(k), place))) };
  },
});

/** The app counts from there, and a printer that doesn't would print beside the place that it shows. */
const fromCorner = (area: string) => {
  const points = area.split(',').map((p) => p.split('x').map(Number));
  return [0, 1].every((k) => Math.min(...points.map((p) => p[k])) === 0);
};

export const changeSettings = command({
  name: 'change_settings',
  title: 'Change settings',
  description:
    'Changes one or more settings, for example {"wall_loops": 3, "sparse_infill_density": "25%", "enable_support": true}. Values are checked; nothing changes if one is wrong. “default” leaves a filament setting to the printer. With `object` they apply to that object only, with `part` too to one of its parts, for example an area made with add_part; find_settings tells which settings can do that. The plate is sliced again afterwards. Returns the old and new values.',
  input: z.object({
    settings: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    ...placeInput,
    merge: z.string().default('').describe('For sliders in the interface; leave out'),
  }),
  effect: 'modifies',
  run({ settings, merge, ...place }) {
    const s = loaded();
    const entries = Object.entries(settings);
    if (!entries.length) throw new Error('Give at least one setting.');
    let project = s.project;
    const spots = new Map<string, Where>();
    const done = entries.map(([key, input]) => {
      const def = option(key);
      const value = parseSetting(s.schema, key, input);
      if (key === 'printable_area' && !fromCorner(value))
        throw new Error(
          'The bed has to start at its front left corner, for example “0x0,220x0,220x220,0x220”.',
        );
      const where = whereFor(key, def, place);
      spots.set(key, where);
      const old = valueAt(s.schema, s.catalog, project, key, where).value;
      project = withSetting(s.schema, s.catalog, project, key, value, where);
      return { key, name: nameOf(key, def), from: spoken(old), to: spoken(value) };
    });
    commit(
      done.length === 1 ? nameOf(done[0].key, s.schema.options[done[0].key]) : 'Settings',
      project,
      merge && `${merge}:${entries.map(([k]) => k).join()}`,
    );
    const idle = done
      .filter((d) => !relevant(s.schema, s.catalog, project, d.key, spots.get(d.key)))
      .map((d) => d.key);
    return {
      changed: done,
      ...(idle.length
        ? { note: `${idle.join(', ')} has no effect until the feature it belongs to is on.` }
        : {}),
    };
  },
});

export const resetSettings = command({
  name: 'reset_settings',
  title: 'Reset settings',
  description:
    'Puts settings back to the value of the chosen preset: the given keys, or all changes when no keys are given.',
  input: z.object({ keys: z.array(z.string()).optional(), ...placeInput }),
  effect: 'modifies',
  menu: {
    label: 'Reset all changed settings',
    when: () => changedSettings(app().project).length > 0,
  },
  run({ keys, ...place }) {
    const s = loaded();
    let project: Project = s.project;
    if (keys) {
      for (const key of keys)
        project = withSetting(
          s.schema,
          s.catalog,
          project,
          key,
          null,
          whereFor(key, option(key), place),
        );
    } else if (place.object) {
      const item = findItem(place.object);
      const part = place.part && findPart(item, place.part).id;
      // The filament is not a setting that came from somewhere else.
      const bare = ({ extruder }: Record<string, string>): Record<string, string> =>
        extruder ? { extruder } : {};
      project = changeItems(project, [item.id], (i) =>
        part
          ? {
              ...i,
              parts: i.parts.map((p) => (p.id === part ? { ...p, settings: bare(p.settings) } : p)),
            }
          : { ...i, settings: bare(i.settings) },
      );
    } else {
      project = {
        ...project,
        printer: { ...project.printer, changes: {} },
        process: { ...project.process, changes: {} },
        filaments: project.filaments.map((f) => ({ ...f, changes: {} })),
      };
      notify('All settings are back to the preset.', { undo: true });
    }
    commit('Reset settings', project);
    return { changed: changedSettings(project).map((c) => describe(c.key, c.where)) };
  },
});

const KINDS: Record<'printer' | 'quality' | 'filament', PresetKind> = {
  printer: 'machine',
  quality: 'process',
  filament: 'filament',
};

const bare = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** With the model, where the preset's name doesn't tell it: “MyKlipper 0.4 nozzle (Generic Klipper Printer)”. */
const printerName = ({ id, model }: Printer) =>
  bare(id).includes(bare(model)) ? id : `${id} (${model})`;

function presetNames(kind: keyof typeof KINDS, printer: string): string[] {
  const { catalog } = loaded();
  const own = savedPresets(KINDS[kind])
    .filter(
      (p) =>
        kind === 'printer' ||
        catalog.counterpart(KINDS[kind] as 'process', p.parent, printer) === p.parent,
    )
    .map((p) => p.name);
  const system =
    kind === 'printer'
      ? catalog.printers().map(printerName)
      : kind === 'quality'
        ? catalog.processes(printer).map((p) => p.id)
        : catalog.filaments(printer).map((f) => f.id);
  return [...own, ...system];
}

export const listPresets = command({
  name: 'list_presets',
  title: 'List presets',
  description:
    'Lists the printers, or the quality presets or filaments that fit the chosen printer, so choose_printer comes first. `query` narrows the list.',
  input: z.object({
    kind: z.enum(['printer', 'quality', 'filament']),
    query: z.string().default(''),
  }),
  effect: 'none',
  run({ kind, query }) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const printer = app().project.printer.preset;
    const all = presetNames(kind, printer);
    const found = all.filter((n) => words.every((w) => n.toLowerCase().includes(w)));
    const more = found.length - 60;
    return {
      ...(kind === 'printer' ? {} : { for: printer }),
      presets: found.slice(0, 60),
      ...(more > 0 ? { more } : {}),
      ...(all.length && !found.length
        ? {
            note: `None of the ${all.length} is called that. Without \`query\` they are all listed.`,
          }
        : {}),
    };
  },
});

/** A preset by its full name, its short name or words from it. */
function findPreset(kind: keyof typeof KINDS, name: string, printer: string) {
  const all = presetNames(kind, printer);
  const { project } = app();
  const now = { printer: project.printer.preset, quality: project.process.preset, filament: '' };
  const hit =
    all.find((n) => n === name || n.startsWith(`${name} (`)) ?? findByName(all, name, now[kind]);
  const own = savedPresets(KINDS[kind]).find((p) => p.name === hit);
  if (own) return { preset: own.parent, changes: own.changes };
  const { catalog } = loaded();
  const printers = kind === 'printer' ? catalog.printers() : [];
  if (hit) return { preset: printers.find((p) => printerName(p) === hit)?.id ?? hit, changes: {} };
  throw new Error(
    `There is no ${kind} “${name}” here. ${kind === 'printer' ? 'Printers' : 'What fits this printer'}: ${all.slice(0, 25).join('; ')}${all.length > 25 ? '; … (list_presets shows more)' : ''}.`,
  );
}

const summary = () => {
  const { printer, process, filaments, bedType } = app().project;
  return {
    printer: printer.preset,
    quality: process.preset,
    filaments: filaments.map((f, i) => ({ number: i + 1, preset: f.preset, color: f.color })),
    plate_type: bedType,
  };
};

export const choosePrinter = command({
  name: 'choose_printer',
  title: 'Choose printer',
  description:
    'Sets the printer and nozzle, for example “Bambu Lab A1 0.4 nozzle”, “Prusa MK4S” or “Creality K1”. For a printer that isn’t in the list there are “Generic Klipper Printer” and “Generic Marlin Printer”. “A1” leaves the size of the nozzle as it is, and “0.6 nozzle” the printer. Quality preset and filaments switch to the ones that fit it; changed settings stay.',
  input: z.object({ printer: z.string() }),
  effect: 'modifies',
  async run({ printer }) {
    const { preset, changes } = findPreset('printer', printer, '');
    await bring(loaded().catalog, preset);
    const { schema, catalog, project } = loaded();
    const was = project.printer.preset;
    const next: Project = {
      ...project,
      printer: { preset, changes },
      process: {
        ...project.process,
        base: preset === was ? project.process.base : undefined,
        preset: catalog.counterpart('process', project.process.preset, preset),
      },
      filaments: project.filaments.map((f) => ({
        ...f,
        base: preset === was ? f.base : undefined,
        preset: catalog.counterpart('filament', f.preset, preset),
      })),
    };
    const to = bedFor(catalog, next.printer);
    const from = was ? bedFor(catalog, project.printer) : to;
    // Keeps everything in the middle of a bed of another size.
    const items = next.items.map((i) => ({
      ...i,
      position: [
        i.position[0] + (to.width - from.width) / 2,
        i.position[1] + (to.depth - from.depth) / 2,
        i.position[2],
      ] as typeof i.position,
    }));
    // Another maker's plate is another one, too. Within Bambu Lab's printers people keep theirs.
    const kept = catalog.hasPlates(preset) && (!was || catalog.hasPlates(was));
    const bedType = [kept ? project.bedType : catalog.bedType(preset), firstBedType(schema)].find(
      (b) => b && schema.options.curr_bed_type?.enumValues?.includes(b),
    );
    commit('Printer', { ...next, bedType: bedType ?? project.bedType, items });
    remember();
    return summary();
  },
});

export const chooseQuality = command({
  name: 'choose_quality',
  title: 'Choose quality',
  description:
    'Sets the quality preset, which decides layer height, speeds and strength, for example “0.20mm Standard”. Changed settings stay unless `keep_changes` is false; those of single objects always do.',
  input: z.object({ quality: z.string(), keep_changes: z.boolean().default(true) }),
  effect: 'modifies',
  run({ quality, keep_changes }) {
    const { project } = loaded();
    const found = findPreset('quality', quality, project.printer.preset);
    const kept = keep_changes ? { ...project.process.changes } : {};
    // The preset is chosen for its layer height, so an older change must not hide it.
    delete kept.layer_height;
    commit('Quality', {
      ...project,
      process: { preset: found.preset, changes: { ...kept, ...found.changes } },
    });
    remember();
    return summary();
  },
});

export const varyLayerHeight = command({
  name: 'vary_layer_height',
  title: 'Variable layer height',
  description:
    'Lets the height of the layers follow the shape of the objects: thin layers where a surface slopes, so that its steps hardly show, and thick ones where walls are upright. `pace` goes from 0, the finest, over 0.5 to 1, the fastest. Objects with a layer height of their own keep it. `on: false` makes all layers the same height again. Returns how thin and thick the layers of each object get; slice tells what it means for the time.',
  input: z.object({
    on: z.boolean().default(true),
    pace: z.number().min(0).max(1).optional().describe('0.5 when left out the first time'),
    merge: z.string().default('').describe('For sliders in the interface; leave out'),
  }),
  effect: 'modifies',
  menu: {
    label: 'Vary the layer height',
    when: () => app().project.items.length > 0 && app().project.adaptive === undefined,
  },
  run({ on, pace, merge }) {
    const { project } = loaded();
    const { adaptive, ...rest } = project;
    const to = on ? (pace ?? adaptive ?? 0.5) : undefined;
    // Heights that a file brought along make way for the new ones.
    const brought = project.items.some((i) => i.layerHeights);
    const items = brought ? project.items.map(({ layerHeights, ...item }) => item) : project.items;
    if (to !== adaptive || brought)
      commit(
        on ? 'Variable layer height' : 'Even layers',
        { ...rest, items, ...(on ? { adaptive: to } : {}) },
        merge,
      );
    const now = app().project;
    return {
      on,
      ...(on ? { pace: now.adaptive } : {}),
      objects: now.items.flatMap((i) => {
        const layers = describeLayers(i);
        return layers ? [{ name: i.name, layers }] : [];
      }),
    };
  },
});

const color = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'A colour looks like #FF8800.')
  .transform((c) => c.toUpperCase());

export const setFilament = command({
  name: 'set_filament',
  title: 'Set filament',
  description:
    'Changes the preset or colour of a filament. A number one higher than the last adds a filament (up to 16), for prints in several colours or materials; it takes the preset of the last one unless `preset` says otherwise.',
  input: z.object({
    number: z.number().int().min(1).max(16).default(1),
    preset: z
      .string()
      .optional()
      .describe('For example “Bambu PLA Basic” or “Generic PETG” (list_presets has them all)'),
    color: color.optional(),
  }),
  effect: 'modifies',
  run({ number, preset, color }) {
    const { catalog, project } = loaded();
    const i = number - 1;
    if (i > project.filaments.length)
      throw new Error(
        `The last filament is number ${project.filaments.length}. Add number ${project.filaments.length + 1} first.`,
      );
    const adds = i === project.filaments.length;
    const base = project.filaments[i] ?? {
      ...project.filaments[i - 1],
      preset: project.filaments[i - 1]?.preset ?? catalog.defaultFilament(project.printer.preset),
      changes: {},
      color: nextColor(project.filaments.map((f) => f.color)),
    };
    const found = preset ? findPreset('filament', preset, project.printer.preset) : null;
    const next = {
      ...base,
      ...(found && found.preset !== base.preset ? { ...found, base: undefined } : {}),
      ...(color ? { color } : {}),
    };
    const filaments = adds
      ? [...project.filaments, next]
      : project.filaments.map((f, k) => (k === i ? next : f));
    commit(adds ? 'Add filament' : 'Filament', { ...project, filaments }, color ? `color${i}` : '');
    remember();
    return summary();
  },
});

const PALETTE = [
  '#FFFFFF',
  '#161616',
  '#F2502E',
  '#1E88E5',
  '#FFC21A',
  '#00AE42',
  '#9C6ADE',
  '#FF8FB1',
];
const nextColor = (used: string[]) => PALETTE.find((c) => !used.includes(c)) ?? '#9E9E9E';

export const setPurge = command({
  name: 'set_purge_volume',
  title: 'Set purge volume',
  description:
    'How much plastic is purged when the filament changes. Volumes are calculated from the colours; less saves plastic and time, too little lets the old colour show. Sets one change (from, to, mm3), or scales all of them (factor); without either, everything is calculated again.',
  input: z.object({
    from: z.number().int().min(1).optional().describe('Filament number before the change'),
    to: z.number().int().min(1).optional().describe('Filament number after it'),
    mm3: z.number().min(0).max(1500).nullable().optional().describe('null: as calculated'),
    factor: z
      .number()
      .min(0)
      .max(3)
      .optional()
      .describe('1 is as calculated, and usual for Bambu Lab’s printers. For others that is 0.3'),
  }),
  effect: 'modifies',
  run({ from, to, mm3, factor }) {
    const { schema, catalog, project } = loaded();
    const { filaments } = project;
    const volumes = { ...project.purge?.volumes };
    const usual = usualPurge(catalog.values('machine', project.printer.preset).printer_model);
    let next = factor ?? project.purge?.factor ?? usual;
    if (from !== undefined || to !== undefined) {
      const [a, b] = [filaments[(from ?? 0) - 1], filaments[(to ?? 0) - 1]];
      if (!a || !b || a === b || mm3 === undefined)
        throw new Error(
          `One change needs from and to (two of the ${filaments.length} filaments) and mm3.`,
        );
      if (mm3 === null) delete volumes[purgePair(a, b)];
      else volumes[purgePair(a, b)] = mm3;
    } else if (factor === undefined) {
      for (const k of Object.keys(volumes)) delete volumes[k];
      next = usual;
    }
    const purge = {
      ...(next !== usual && { factor: next }),
      ...(Object.keys(volumes).length && { volumes }),
    };
    commit(
      'Purge volume',
      { ...project, purge: Object.keys(purge).length ? purge : undefined },
      `purge${from}>${to}`,
    );
    const flat = list(configOf(schema, catalog, app().project).flush_volumes_matrix).map(Number);
    const n = filaments.length;
    return {
      factor: next,
      mm3_from_row_to_column: filaments.map((_, i) => flat.slice(i * n, i * n + n)),
    };
  },
});

export const removeFilament = command({
  name: 'remove_filament',
  title: 'Remove filament',
  description:
    'Removes a filament by its number. Objects that used it switch to the first one; higher numbers move down by one.',
  input: z.object({ number: z.number().int().min(1) }),
  effect: 'modifies',
  run({ number }) {
    const { project } = app();
    if (project.filaments.length < 2) throw new Error('A print needs at least one filament.');
    if (number > project.filaments.length)
      throw new Error(`There are ${project.filaments.length} filaments.`);
    commit('Remove filament', withoutFilament(project, number));
    return summary();
  },
});

export const assignFilament = command({
  name: 'assign_filament',
  title: 'Assign filament',
  description:
    'Prints whole objects, or one part of an object, with the filament of the given number. Paint on them stays.',
  input: z.object({
    objects: objectsInput,
    part: z.string().optional().describe('Id of a part, when only this one should change'),
    filament: z.number().int().min(1).describe('Number of the filament (set_filament adds one)'),
  }),
  effect: 'modifies',
  run({ objects, part, filament }) {
    const { project } = app();
    const items = targets(objects);
    if (filament > project.filaments.length)
      throw new Error(
        `The last filament is number ${project.filaments.length}. Add another one with set_filament first.`,
      );
    if (part && !items.some((i) => i.parts.some((p) => p.id === part)))
      throw new Error(`${names(items)} has no part ${part}.`);
    const extruder = String(filament);
    commit(
      'Assign filament',
      changeItems(
        project,
        items.map((i) => i.id),
        (i) => ({
          ...i,
          ...(part ? {} : { settings: { ...i.settings, extruder } }),
          parts: i.parts.map((p) => {
            if (part) return p.id === part ? { ...p, settings: { ...p.settings, extruder } } : p;
            const { extruder: _, ...settings } = p.settings;
            return { ...p, settings };
          }),
        }),
      ),
    );
    return {
      objects: items.map((i) => i.name),
      filament,
      color: project.filaments[filament - 1].color,
    };
  },
});

export const choosePlateType = command({
  name: 'choose_plate_type',
  title: 'Choose plate',
  description:
    'Sets which build plate is on the printer, for example “Textured PEI Plate”. It decides the bed temperature.',
  input: z.object({ plate_type: z.string() }),
  effect: 'modifies',
  run({ plate_type }) {
    const { schema, project } = loaded();
    const bedType = parseInput(schema.options.curr_bed_type, plate_type);
    commit('Plate', { ...project, bedType });
    remember();
    return summary();
  },
});

export const savePresetAs = command({
  name: 'save_preset',
  title: 'Save preset',
  description:
    'Saves the current quality, filament or printer settings with their changes under a new name, in this browser.',
  input: z.object({
    kind: z.enum(['printer', 'quality', 'filament']),
    name: z.string().trim().min(1).max(80),
    filament: z.number().int().min(1).default(1).describe('Which filament, for kind “filament”'),
  }),
  effect: 'modifies',
  run({ kind, name, filament }, { byAgent }) {
    const { catalog, project } = loaded();
    if (catalog.find(KINDS[kind], name)) throw new Error('A built-in preset has that name.');
    // Presets are not part of the project, so there is no undo for them.
    if (byAgent && savedPresets(KINDS[kind]).some((p) => p.name === name))
      throw new Error(`The user has a preset “${name}” already. Choose another name.`);
    const where: Where =
      kind === 'filament'
        ? { kind, slot: filament - 1 }
        : { kind: kind === 'quality' ? 'process' : 'printer' };
    const c = choiceAt(project, where);
    savePreset({ kind: KINDS[kind], name, parent: c.preset, changes: { ...c.base, ...c.changes } });
    notify(`Saved as “${name}”.`);
    return {
      saved: name,
      ...(isHeadless
        ? { note: 'It is only there until this session ends. A saved project keeps its settings.' }
        : {}),
    };
  },
});

export const deletePreset = command({
  name: 'delete_preset',
  title: 'Delete preset',
  description: 'Deletes a preset that was saved with save_preset. Built-in presets stay.',
  input: z.object({ kind: z.enum(['printer', 'quality', 'filament']), name: z.string() }),
  effect: 'modifies',
  // There is no way back.
  agent: false,
  run({ kind, name }) {
    if (!savedPresets(KINDS[kind]).some((p) => p.name === name))
      throw new Error(`There is no saved preset “${name}”.`);
    forgetPreset(KINDS[kind], name);
    return { deleted: name };
  },
});

const LAST = 'alpaca-setup';
/** Printer, filament and plate stay as they were for the next visit. */
function remember() {
  const { printer, process, filaments, bedType } = app().project;
  const slim = filaments.map(({ preset, color }) => ({ preset, color }));
  try {
    inBrowser.setItem(
      LAST,
      JSON.stringify({
        printer: printer.preset,
        process: process.preset,
        filaments: slim,
        bedType,
      }),
    );
  } catch {}
}

export function lastSetup(): {
  printer?: string;
  process?: string;
  filaments?: Array<{ preset: string; color: string }>;
  bedType?: string;
} {
  try {
    return JSON.parse(inBrowser.getItem(LAST) ?? '{}');
  } catch {
    return {};
  }
}

export { readable };
