import { FEATURES, objectIds, signGcode } from '@alpaca/formats';
import { z } from 'zod';
import { jobKey } from '../engine/job.ts';
import { liveSettled } from '../engine/live.ts';
import { isFresh, printedOn, shownPreview } from '../engine/preview.ts';
import { duration, estimate, type Summary, summarize, whereWeak } from '../engine/result.ts';
import { cancelSlice, slicePlate } from '../engine/slicing.ts';
import type { SliceResult } from '../engine/types.ts';
import { load } from '../late.ts';
import { isLocal } from '../local/client.ts';
import { modelFile, projectFile } from '../project/export.ts';
import { app, commit, itemsOn, notify, type PlateResult, set } from '../project/store.ts';
import type { Plate, Project } from '../project/types.ts';
import { changedSettings, configOf, spoken, valueAt } from '../settings/edit.ts';
import { nameOf } from '../settings/names.ts';
import { at } from '../settings/values.ts';
import { describeEvents } from './layers.ts';
import { command } from './registry.ts';
import { describeItem, loaded, round } from './shared.ts';

export const plateNumber = z
  .number()
  .int()
  .min(1)
  .optional()
  .describe('Number of the plate; leave out for the shown one');

export function plateBy(number: number | undefined): { plate: Plate; number: number } {
  const { project, plate } = app();
  const i = number === undefined ? project.plates.findIndex((p) => p.id === plate) : number - 1;
  if (!project.plates[i])
    throw new Error(`There is no plate ${number}; the project has ${project.plates.length}.`);
  return { plate: project.plates[i], number: i + 1 };
}

const describe = (r: Summary) => ({
  print_time: duration(r.seconds),
  print_seconds: Math.round(r.seconds),
  of_which_preparation_seconds: Math.round(r.prepareSeconds),
  filament_g: round(r.grams),
  filament_m: round(r.metres),
  ...(r.cost ? { filament_cost: round(r.cost) } : {}),
  ...(r.perFilament.length > 1
    ? { per_filament: r.perFilament.map((f) => ({ number: f.slot + 1, g: round(f.grams) })) }
    : {}),
  ...(r.changes.count
    ? {
        filament_changes: {
          count: r.changes.count,
          time: duration(r.changes.seconds),
          seconds: Math.round(r.changes.seconds),
          purged_g: round(r.changes.purgedGrams),
          prime_tower_g: round(r.changes.towerGrams),
        },
      }
    : {}),
  ...(r.kinds.size
    ? {
        seconds_by_line_type: Object.fromEntries(
          [...r.kinds]
            .filter(([, seconds]) => seconds >= 1)
            .sort((a, b) => b[1] - a[1])
            .map(([name, seconds]) => [name, Math.round(seconds)]),
        ),
      }
    : {}),
  layers: r.layers,
  height_mm: round(r.height),
});

/** The result in words an agent (or the interface) can pass on. */
export function describeResult(result: PlateResult) {
  if (result.error) return { ok: false as const, error: result.error.message };
  const s = loaded();
  const config = configOf(s.schema, s.catalog, s.project);
  const r = summarize(result.exact!, config);
  return {
    ok: true as const,
    ...describe(r),
    has_supports: r.supports,
    ...(r.warnings.length ? { warnings: r.warnings } : {}),
    ...(r.hanging.length
      ? {
          hanging: r.hanging,
          where: whereWeak(result.exact!),
          what_helps:
            at(config.enable_support) === '1'
              ? 'Supports are on, but don’t get there. Look for a support_blocker or no_support marks, and at support_type and support_on_build_plate_only. Or another position.'
              : 'Another position (orient_objects finds one that needs little support), or supports: change_settings with enable_support.',
        }
      : {}),
  };
}

/** What is known of a plate: the exact result, or else the live engine's numbers. */
function describePlate(plate: string) {
  const s = loaded();
  const result = s.results[plate];
  const key = jobKey(s.project, plate);
  if (result?.key === key) return { slice: describeResult(result) };
  const live = s.live[plate];
  const config = configOf(s.schema, s.catalog, s.project);
  const guess =
    live?.counted === key ? estimate(live, config, s.project.printer.preset, plate) : null;
  if (!guess) return { slice: 'not sliced yet' };
  return {
    slice: 'not sliced yet',
    estimate: {
      ...describe(guess),
      ...(guess.without.length ? { does_not_count: guess.without } : {}),
    },
  };
}

/** The whole state of the project, for agents. */
export async function describeProject() {
  await liveSettled();
  const s = loaded();
  const { project } = s;
  return {
    name: project.name,
    printer: project.printer.preset,
    quality: project.process.preset,
    ...(project.adaptive !== undefined
      ? { variable_layer_height: { pace: project.adaptive } }
      : {}),
    filaments: project.filaments.map((f, i) => ({
      number: i + 1,
      preset: f.preset,
      color: f.color,
    })),
    plate_type: project.bedType,
    changed_settings: changedSettings(project).map(({ key, where }) => {
      const v = valueAt(s.schema, s.catalog, project, key, where);
      return {
        key,
        name: nameOf(key, s.schema.options[key]),
        value: spoken(v.value),
        preset_value: spoken(v.before),
        ...(where.slot !== undefined ? { filament: where.slot + 1 } : {}),
      };
    }),
    shown_plate: plateBy(undefined).number,
    plates: project.plates.map((p, i) => ({
      number: i + 1,
      ...(p.name ? { name: p.name } : {}),
      objects: itemsOn(project, p.id).map(describeItem),
      ...(p.events.length ? { layer_events: describeEvents(p.id) } : {}),
      ...(s.towers[p.id]
        ? { prime_tower: { corner_mm: s.towers[p.id]!.position, fits: s.towers[p.id]!.fits } }
        : {}),
      ...describePlate(p.id),
    })),
    selected: s.selection,
  };
}

export const getProject = command({
  name: 'get_project',
  title: 'Look at the project',
  description:
    'Returns the whole state: printer, quality, filaments, plates with their objects (id, name, size, position), changed settings and the slicing result, or a quick estimate as long as the shown plate isn’t sliced. `flat_on_bed_mm2` is how much of an object lies flat on the bed; with next to nothing there it won’t hold. Call it first, and again whenever the user may have changed something.',
  input: z.object({}),
  effect: 'none',
  untrusted: true,
  run: describeProject,
});

export const slicePlateCommand = command({
  name: 'slice',
  title: 'Slice',
  description:
    'Slices a plate with OrcaSlicer’s engine and returns print time, filament use, layers and warnings. Takes from a second to a few minutes. Returns at once when nothing changed since the last time.',
  input: z.object({ plate: plateNumber }),
  effect: 'none',
  menu: {
    label: 'Slice now',
    keys: 'mod+r',
    when: () => itemsOn(app().project, app().plate).length > 0,
  },
  async run({ plate }, { signal }) {
    const target = plateBy(plate);
    const result = await slicePlate(target.plate.id, signal);
    return { plate: target.number, ...describeResult(result) };
  },
});

export const setAutoSlice = command({
  name: 'set_auto_slice',
  title: 'Slice automatically',
  description:
    'Turns slicing after every change on or off. Off saves energy with very large models; slice still works by hand.',
  input: z.object({ on: z.boolean() }),
  effect: 'modifies',
  run({ on }) {
    set({ autoSlice: on });
    if (!on) cancelSlice();
    return { on };
  },
});

export const allowMixedTemperatures = command({
  name: 'allow_mixed_temperatures',
  title: 'Print these filaments together anyway',
  description:
    'Lets filaments print together although their nozzle temperatures don’t overlap, which slicing refuses otherwise. This can clog the nozzle, so do it only when the user wants it.',
  input: z.object({ allow: z.boolean().default(true) }),
  effect: 'modifies',
  run({ allow }) {
    commit('Mixed temperatures', { ...app().project, mixedTemperatures: allow });
    return { allow };
  },
});

export const showModel = command({
  name: 'show_model',
  title: 'Show the model',
  description: 'Switches the view to the objects, to move them or change them.',
  input: z.object({}),
  effect: 'none',
  menu: { label: 'Show model', keys: 'tab', when: () => app().mode === 'preview' },
  run() {
    set({ mode: 'prepare' });
    return { ok: true };
  },
});

const COLOR_BY = ['feature', 'filament', 'speed', 'height', 'width', 'time'] as const;

export const showLayers = command({
  name: 'show_layers',
  title: 'Show the layers',
  description:
    'Switches the view to the sliced layers so that the user sees how the print is built up. `layer` or `height_mm` cuts the print open at that point. `color_by` colours lines by kind (feature), filament, speed, layer height, line width or layer time. Works without slicing first: a quick preview is shown until the exact layers are there. Returns what is printed in the shown layer.',
  input: z.object({
    layer: z.number().int().min(1).optional().describe('Topmost shown layer, starting at 1'),
    height_mm: z
      .number()
      .min(0)
      .optional()
      .describe('Topmost shown height instead of a layer number'),
    from_layer: z.number().int().min(1).optional().describe('Hide everything below this layer'),
    color_by: z.enum(COLOR_BY).optional(),
    hide: z
      .array(z.enum([...FEATURES, 'Seam']))
      .optional()
      .describe(
        'Kinds of lines to hide; replaces the current list, which is ["Travel", "Seam"] at first. “Seam” stands for marks where outer walls start and end',
      ),
  }),
  effect: 'none',
  menu: {
    label: 'Show layers',
    keys: 'tab',
    when: () => app().mode === 'prepare' && !!shownPreview(),
  },
  async run({ layer, height_mm, from_layer, color_by, hide }) {
    if (shownPreview()) set({ mode: 'preview' });
    await liveSettled();
    const preview = shownPreview();
    if (!preview?.z.length)
      throw new Error('There are no layers to show yet. Open a model first, or use slice.');
    const last = preview.z.length - 1;
    let to: number | null | undefined;
    if (layer !== undefined) to = layer - 1;
    else if (height_mm !== undefined) {
      to = Array.from(preview.z).findIndex((z) => z >= height_mm - 1e-3);
      if (to < 0) to = last;
    }
    if (to != null && to > last) throw new Error(`The print has ${last + 1} layers.`);
    set((s) => {
      const top = to === undefined ? s.layers.to : to === last ? null : to;
      return {
        mode: 'preview',
        progress: 1,
        layers: { from: Math.min(from_layer ? from_layer - 1 : 0, top ?? last), to: top },
        ...(color_by ? { colorBy: color_by } : {}),
        ...(hide ? { hidden: hide } : {}),
      };
    });
    const shown = Math.min(app().layers.to ?? last, last);
    return {
      layer: shown + 1,
      of: last + 1,
      from_mm: shown ? round(preview.z[shown - 1]) : 0,
      to_mm: round(preview.z[shown]),
      printed_here: printedOn(preview, shown),
      exact: isFresh(app().plate),
    };
  },
});

const FORMATS = ['gcode.3mf', 'gcode', 'project', 'stl'] as const;

export function save(name: string, bytes: Uint8Array, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Makes sure that what leaves the app is the exact result for what is on the screen. */
async function sliced(plate: string, signal?: AbortSignal): Promise<SliceResult> {
  const result = await slicePlate(plate, signal);
  if (!result.exact) throw new Error(result.error?.message ?? 'Slicing failed.');
  return result.exact;
}

export const pictures = () => load(import('../viewer/pictures.ts'));

/** As someone wants it, or after the project, with the number of the plate if there are several. */
export function fileName(ending: string, plate?: number, wanted = '') {
  const { name, plates } = app().project;
  const own = wanted.replace(/(\.gcode)?\.(3mf|gcode|stl)$/i, '');
  const plain = (own || name).replace(/[\\/:*?"<>|\p{Cc}]+/gu, '-').replace(/^[.\s]+/, '');
  const letters = [...plain.toWellFormed()].slice(0, 80);
  // Disks count in bytes, and some letters take four of them.
  while (new TextEncoder().encode(letters.join('')).length > 160) letters.pop();
  const number = !own && plate && plates.length > 1 ? `-plate-${plate}` : '';
  return `${letters.join('') || 'Print'}${number}.${ending}`;
}

/** What is in a file, for those who say more about it. */
export interface PlateFile {
  bytes: Uint8Array;
  result: SliceResult;
  /** As it was sliced. It may be another one by now. */
  project: Project;
}

/** Other printers can't read a `.gcode.3mf`, and Bambu Studio doesn't know them. */
export function onlyBambu() {
  const { catalog, project } = loaded();
  const { preset } = project.printer;
  if (!catalog.isBambu(preset))
    throw new Error(
      `That is only for Bambu Lab’s printers. For the ${preset}, save the plate as “gcode”.`,
    );
}

/** A sliced plate the way Bambu printers and Bambu Studio take it. */
export async function plateFile(plate: string, signal?: AbortSignal): Promise<PlateFile> {
  const result = await sliced(plate, signal);
  const { schema, catalog, project, towers } = loaded();
  const { plateImages } = await pictures();
  const objects = itemsOn(project, plate);
  const ids = objectIds(
    objects.map((i) => i.printable),
    result.gcode,
  );
  const byItem = new Map(objects.map((o, i) => [o.id, ids[i]]));
  const bytes = projectFile(project, schema, catalog, {
    towers,
    sliced: new Map([[plate, result]]),
    images: new Map([[plate, await plateImages(project, plate, byItem)]]),
  });
  return { bytes, result, project };
}

export const exportFile = command({
  name: 'save_file',
  title: 'Save a file',
  description:
    'Saves a file to the user’s downloads folder. “gcode.3mf” is the sliced plate for Bambu Lab’s printers and Bambu Studio, “gcode” the plain G-code that all other printers take; without `format` it is the one for the chosen printer. “project” is a 3MF with all plates and settings to go on working later, “stl” the models of the plate. Slices first when needed.',
  input: z.object({
    format: z.enum(FORMATS).optional(),
    plate: plateNumber,
    name: z.string().max(120).optional().describe('What to call it. Default: like the project'),
  }),
  effect: 'consequential',
  async run({ format: chosen, plate, name: wanted }, { save: keep, signal }) {
    const target = plateBy(plate);
    const { schema, catalog, project } = loaded();
    const bambu = catalog.isBambu(project.printer.preset);
    const format = chosen ?? (bambu ? 'gcode.3mf' : 'gcode');
    if (format === 'gcode.3mf') onlyBambu();
    const name =
      format === 'project'
        ? fileName('3mf', undefined, wanted)
        : fileName(format, target.number, wanted);
    let bytes: Uint8Array;
    if (format === 'project') {
      if (!project.items.length) throw new Error('The project is empty.');
      const { plateImages } = await pictures();
      const images = new Map(
        await Promise.all(
          project.plates.map(async (p) => [p.id, await plateImages(project, p.id)] as const),
        ),
      );
      bytes = projectFile(project, schema, catalog, { images, towers: app().towers });
    } else if (format === 'stl') bytes = modelFile(project, target.plate.id);
    else if (format === 'gcode') {
      const { gcode } = await sliced(target.plate.id, signal);
      bytes = bambu ? signGcode(gcode) : gcode;
    } else ({ bytes } = await plateFile(target.plate.id, signal));
    signal?.throwIfAborted();
    const path = await keep?.(name, bytes);
    if (!path) save(name, bytes);
    // Files that are there already keep their name, so this one may have got another.
    const saved = path?.split(/[\\/]/).at(-1) ?? name;
    notify(`Saved ${saved}.`);
    return {
      saved,
      ...(path ? { path } : {}),
      size_mb: round(bytes.length / 1e6),
      ...(saved === name ? {} : { note: `There was a ${name} already. It is still there.` }),
    };
  },
});

for (const [format, label] of [
  ['gcode.3mf', 'Save sliced file (.gcode.3mf)'],
  ['gcode', 'Save G-code'],
  ['project', 'Save project (.3mf)'],
  ['stl', 'Save models as STL'],
] as const)
  command({
    name: `save_${format.replace('.', '_')}`,
    title: label,
    description: label,
    input: z.object({}),
    effect: 'consequential',
    agent: false,
    menu: {
      label,
      ...(format === 'project' ? { keys: 'mod+s' } : {}),
      ...(format === 'gcode.3mf' && !isLocal ? { keys: 'mod+p' } : {}),
      when: () => {
        const { project, catalog } = app();
        if (!project.items.length || !catalog) return false;
        return format !== 'gcode.3mf' || catalog.isBambu(project.printer.preset);
      },
    },
    run: () => exportFile({ format }),
  });
