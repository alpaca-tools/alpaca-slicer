/** Turns an opened file into objects, plates and settings of the project. */
import {
  determinant,
  emptyBox,
  type FileObject,
  growBox,
  type Mat4,
  multiply,
  type ProjectFile,
} from '@alpaca/formats';
import type { Config, Schema } from '../engine/types.ts';
import type { Catalog, PresetKind } from '../settings/catalog.ts';
import { orcaNames, toOrca } from '../settings/dialect.ts';
import { isEditable } from '../settings/edit.ts';
import {
  type Choice,
  type FilamentChoice,
  type Purge,
  purgePair,
  resolve,
  type Setup,
  usualPurge,
} from '../settings/resolve.ts';
import { at, defaultOf, list, same, shape } from '../settings/values.ts';
import { addMesh, dropped, itemBox, newId, quatFromRows, sizeOf } from './meshes.ts';
import type { Item, Plate, Project, Vec3 } from './types.ts';

export interface Bed {
  width: number;
  depth: number;
  height: number;
  /** Areas nothing may be printed on, like the corner where some printers cut the filament. */
  keepOut: Array<{ min: [number, number]; max: [number, number] }>;
}

export function bedOf(machine: Config): Bed {
  const points = list(machine.printable_area).map((p) => p.split('x').map(Number));
  const xs = points.map((p) => p[0]).filter(Number.isFinite);
  const ys = points.map((p) => p[1]).filter(Number.isFinite);
  return {
    width: xs.length ? Math.max(...xs) - Math.min(...xs) : 256,
    depth: ys.length ? Math.max(...ys) - Math.min(...ys) : 256,
    height: Number(at(machine.printable_height)) || 256,
    keepOut: keepOut(machine),
  };
}

/** The bed of a project's printer, also where somebody has changed its size. */
export const bedFor = (catalog: Catalog, { preset, changes }: Project['printer']): Bed =>
  bedOf({ ...catalog.values('machine', preset), ...changes });

const TINY = 0.01;

/** Whether an object is larger than the build space. */
export const isTooLarge = (item: Item, bed: Pick<Bed, 'width' | 'depth' | 'height'>): boolean => {
  const [w, d, h] = sizeOf(itemBox(item));
  return w > bed.width + TINY || d > bed.depth + TINY || h > bed.height + TINY;
};

/** Whether an object sticks out of the build space. */
export const isOutside = (item: Item, bed: Pick<Bed, 'width' | 'depth' | 'height'>): boolean => {
  const { min, max } = itemBox(item);
  return (
    Math.min(min[0], min[1]) < -TINY ||
    max[0] > bed.width + TINY ||
    max[1] > bed.depth + TINY ||
    max[2] > bed.height + TINY
  );
};

function keepOut(machine: Config): Bed['keepOut'] {
  const points = list(machine.bed_exclude_area)
    .map((p) => p.split('x').map(Number))
    .filter((p) => p.length === 2 && p.every(Number.isFinite));
  const areas: Bed['keepOut'] = [];
  // Rectangles, four corners each.
  for (let i = 0; i + 3 < points.length; i += 4) {
    const xs = points.slice(i, i + 4).map((p) => p[0]);
    const ys = points.slice(i, i + 4).map((p) => p[1]);
    const min: [number, number] = [Math.min(...xs), Math.min(...ys)];
    const max: [number, number] = [Math.max(...xs), Math.max(...ys)];
    if (max[0] > min[0] && max[1] > min[1]) areas.push({ min, max });
  }
  return areas;
}

const translate = (x: number, y: number, z: number): Mat4 => [
  1,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  1,
  0,
  x,
  y,
  z,
  1,
];

/** An object with its origin in its middle, so that turning and scaling feel natural. */
export function toItem(o: FileObject, plate: string, offset: Vec3 = [0, 0, 0]): Item {
  const t = o.transform;
  const columns = [t.slice(0, 3), t.slice(4, 7), t.slice(8, 11)];
  const scale = columns.map((c) => Math.hypot(...c)) as Vec3;
  if (determinant(t) < 0) scale[0] = -scale[0];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const skewed =
    Math.abs(dot(columns[0], columns[1])) +
      Math.abs(dot(columns[1], columns[2])) +
      Math.abs(dot(columns[0], columns[2])) >
    1e-4 * Math.abs(scale[0] * scale[1] * scale[2]);
  // A skewed object can't be described by a turn and a size, so the skew goes into its parts.
  const bake: Mat4 = skewed ? [...t.slice(0, 12), 0, 0, 0, 1] : translate(0, 0, 0);
  const rows = [0, 1, 2].flatMap((r) => columns.map((c, i) => c[r] / scale[i]));
  const matrices = o.parts.map((p) => multiply(bake, p.matrix));

  const box = emptyBox();
  const solid = o.parts.some((p) => p.type === 'part');
  o.parts.forEach((p, i) => {
    if (!solid || p.type === 'part') growBox(box, p.mesh.positions, matrices[i]);
  });
  const c = box.min.map((v, i) => (v + box.max[i]) / 2);
  const m = skewed ? translate(t[12], t[13], t[14]) : t;
  const place = (i: number) => m[i] * c[0] + m[4 + i] * c[1] + m[8 + i] * c[2] + m[12 + i];
  return {
    id: newId(),
    name: o.name,
    plate,
    parts: o.parts.map((p, i) => ({
      id: newId('t'),
      name: p.name,
      type: p.type,
      mesh: addMesh(p.mesh),
      matrix: multiply(translate(-c[0], -c[1], -c[2]), matrices[i]),
      settings: toOrca(p.settings, 'object'),
      paint: p.paint,
    })),
    position: [place(0) + offset[0], place(1) + offset[1], place(2) + offset[2]],
    rotation: skewed ? [0, 0, 0, 1] : quatFromRows(rows),
    scale: skewed ? [1, 1, 1] : scale,
    settings: toOrca(o.settings, 'object'),
    printable: o.printable,
  };
}

const GAP = 5;

/**
 * A free place on the plate for each new object, near the middle, without moving the others. An object
 * without a free place comes back as null.
 */
export function placeFree(items: Item[], others: Item[], bed: Bed): Array<Item | null> {
  const taken: Array<{ min: number[]; max: number[] }> = [...others.map(itemBox), ...bed.keepOut];
  return items.map((item) => {
    const own = itemBox(item);
    const half = sizeOf(own).map((s) => s / 2);
    const size = [bed.width, bed.depth];
    // Next to the edge of another object, or in steps across the plate.
    const candidates = [0, 1].map((a) => {
      const lo = half[a] + Math.max(0, Math.min(GAP, size[a] / 2 - half[a]));
      const hi = size[a] - lo;
      const steps = Math.min(40, Math.ceil((hi - lo) / 6));
      const at = [
        size[a] / 2,
        ...Array.from({ length: steps + 1 }, (_, i) => lo + ((hi - lo) * i) / (steps || 1)),
      ];
      for (const b of taken) at.push(b.min[a] - GAP - half[a], b.max[a] + GAP + half[a]);
      return at.filter((v) => v >= lo - 0.01 && v <= hi + 0.01);
    });
    const free = (x: number, y: number) =>
      taken.every(
        (b) =>
          x + half[0] + GAP <= b.min[0] + 0.01 ||
          x - half[0] - GAP >= b.max[0] - 0.01 ||
          y + half[1] + GAP <= b.min[1] + 0.01 ||
          y - half[1] - GAP >= b.max[1] - 0.01,
      );
    let best: [number, number] | null = taken.length ? null : [size[0] / 2, size[1] / 2];
    let distance = best ? 0 : Infinity;
    for (const x of candidates[0])
      for (const y of candidates[1]) {
        const far = Math.hypot(x - size[0] / 2, y - size[1] / 2);
        if (far < distance && free(x, y)) {
          distance = far;
          best = [x, y];
        }
      }
    if (!best) return null;
    const moved: Item = dropped({
      ...item,
      position: [
        item.position[0] + best[0] - (own.min[0] + own.max[0]) / 2,
        item.position[1] + best[1] - (own.min[1] + own.max[1]) / 2,
        item.position[2],
      ],
    });
    taken.push(itemBox(moved));
    return moved;
  });
}

/** Adds objects to a plate, and those without a free place there to further plates. */
export function addItems(project: Project, plate: string, fresh: Item[], bed: Bed) {
  const plates = [...project.plates];
  const items = [...project.items];
  const added: Item[] = [];
  let rest = fresh.map((i) => ({ ...i, plate }));
  while (rest.length) {
    const on = rest[0].plate;
    const placed = placeFree(
      rest,
      items.filter((i) => i.plate === on),
      bed,
    );
    const seated = placed.filter((i) => i !== null);
    items.push(...seated);
    added.push(...seated);
    rest = rest.filter((_, i) => !placed[i]);
    if (!rest.length) break;
    const next: Plate = { id: newId('p'), name: '', events: [] };
    plates.push(next);
    rest = rest.map((i) => ({ ...i, plate: next.id }));
  }
  return { project: { ...project, plates, items }, added };
}

/** Adds a plain model. On an empty plate its objects stay arranged as they were in the file. */
export function addModelFile(project: Project, file: ProjectFile, plate: string, bed: Bed) {
  const items = file.objects.map((o) => toItem(o, plate));
  if (items.length === 1 || project.items.some((i) => i.plate === plate))
    return addItems(project, plate, items, bed);
  const boxes = items.map(itemBox);
  const lo = [0, 1, 2].map((i) => Math.min(...boxes.map((b) => b.min[i])));
  const hi = [0, 1, 2].map((i) => Math.max(...boxes.map((b) => b.max[i])));
  if (hi[0] - lo[0] > bed.width || hi[1] - lo[1] > bed.depth)
    return addItems(project, plate, items, bed);
  const added = items.map((i) => ({
    ...i,
    position: [
      i.position[0] + bed.width / 2 - (lo[0] + hi[0]) / 2,
      i.position[1] + bed.depth / 2 - (lo[1] + hi[1]) / 2,
      i.position[2] - lo[2],
    ] as Vec3,
  }));
  return { project: { ...project, items: [...project.items, ...added] }, added };
}

/** Bambu Studio and Orca lay plates out in a grid with a fifth of the bed between them. */
export function plateOrigin(index: number, count: number, bed: Bed): Vec3 {
  const columns = Math.ceil(Math.sqrt(count));
  return [-(index % columns) * bed.width * 1.2, Math.floor(index / columns) * bed.depth * 1.2, 0];
}

/** Bambu Studio's own G-code templates use placeholders Orca doesn't know, so the catalog's are kept. */
const FROM_CATALOG =
  /gcode|^compatible_|_settings_id$|^inherits|^different_settings|_extruder_(id|variant)$/;

/** The presets don't mention these, and the two apps start with another value each. */
const OWN_START = new Set([
  'internal_solid_infill_pattern',
  'precise_outer_wall',
  'seam_gap',
  'seam_slope_conditional',
  'seam_slope_inner_walls',
]);

function choose(
  kind: PresetKind,
  schema: Schema,
  catalog: Catalog,
  preset: string,
  file: Config,
  changed: Set<string>,
): Choice {
  const own = catalog.values(kind, preset);
  const scope = kind === 'process' ? 'print' : kind;
  const base: Config = {};
  const changes: Config = {};
  // Bambu Studio's command line leaves the list of changes empty, so there every difference counts.
  const guess = kind === 'process' && changed.size === 0;
  for (const [key, raw] of Object.entries(file)) {
    const def = schema.options[key];
    const start = kind === 'process' && own[key] === undefined && OWN_START.has(key);
    if (!def || def.scope !== scope || FROM_CATALOG.test(key) || (own[key] === undefined && !start))
      if (!def || !changed.has(key)) continue;
    const value = shape(def, raw);
    if (Array.isArray(value) && (!value.length || value.includes('nil'))) continue;
    const mine = start ? defaultOf(def) : own[key];
    // Lists may have another number of columns than Orca's preset; one value for all is comparable.
    const uniform = Array.isArray(value) && value.every((v) => v === value[0]);
    const fitted =
      Array.isArray(value) && Array.isArray(mine) && value.length !== mine.length
        ? uniform
          ? mine.map(() => value[0])
          : null
        : value;
    if (!fitted || same(fitted, mine)) continue;
    if (changed.has(key) || (guess && !start && isEditable(key, def))) changes[key] = fitted;
    else if (kind !== 'machine') base[key] = fitted;
  }
  return { preset, base, changes };
}

/** The printers that a file may be made for: the one in it, or the one that it was derived from. */
export function printersIn(file: ProjectFile): string[] {
  const { printer_settings_id, inherits_group } = file.settings ?? {};
  return [...list(printer_settings_id), ...list(inherits_group).slice(-1)].filter(Boolean);
}

/** Presets and changes of an opened project. The designer's own changes stay visible as changes. */
export function readSetup(
  file: ProjectFile,
  schema: Schema,
  catalog: Catalog,
  fallback: Setup,
): { setup: Setup; otherPrinter: string | null } {
  if (!file.settings) return { setup: fallback, otherPrinter: null };
  const s = toOrca(file.settings, 'project');
  const count = Math.max(1, list(s.filament_colour ?? s.filament_settings_id).length);
  const inherits = list(s.inherits_group);
  const different = list(s.different_settings_to_system).map(
    (d) => new Set(d.split(';').filter(Boolean).flatMap(orcaNames)),
  );
  const none = new Set<string>();
  const name = (kind: PresetKind, id: string | undefined, group: number) =>
    catalog.find(kind, id) ?? catalog.find(kind, inherits[group]);

  const wanted = at(s.printer_settings_id);
  const known = name('machine', wanted, count + 1);
  const printer: Choice = known
    ? choose('machine', schema, catalog, known, s, different[count + 1] ?? none)
    : fallback.printer;

  const processId = name('process', at(s.print_settings_id), 0);
  const process = choose(
    'process',
    schema,
    catalog,
    processId
      ? catalog.counterpart('process', processId, printer.preset)
      : catalog.defaultProcess(printer.preset),
    s,
    different[0] ?? none,
  );

  const selfIndex = list(s.filament_self_index).map(Number);
  const filaments: FilamentChoice[] = Array.from({ length: count }, (_, i) => {
    const id = name('filament', list(s.filament_settings_id)[i], i + 1);
    const preset = id
      ? catalog.counterpart('filament', id, printer.preset)
      : (catalog.filaments(printer.preset).find((f) => f.type === list(s.filament_type)[i])?.id ??
        catalog.defaultFilament(printer.preset));
    const own: Config = {};
    for (const [k, v] of Object.entries(s)) {
      if (!Array.isArray(v)) continue;
      if (selfIndex.length === v.length && schema.options[k]?.variant === 'filament')
        own[k] = v.filter((_, c) => selfIndex[c] === i + 1);
      else if (v.length === count) own[k] = [v[i]];
    }
    return {
      ...choose('filament', schema, catalog, preset, own, different[i + 1] ?? none),
      color: normalColor(list(s.filament_colour)[i]),
    };
  });
  const beds = schema.options.curr_bed_type?.enumValues ?? [];
  const bed = at(s.curr_bed_type) ?? '';
  return {
    setup: {
      printer,
      process,
      filaments,
      bedType:
        [bed, catalog.bedType(printer.preset)].find((b) => b && beds.includes(b)) ??
        fallback.bedType,
    },
    otherPrinter: known ? null : (wanted ?? null),
  };
}

export const normalColor = (c: string | undefined): string =>
  /^#[0-9a-f]{6}/i.test(c ?? '') ? c!.slice(0, 7).toUpperCase() : '#00AE42';

/** What the file purges differently from the calculated volumes. */
function purgeOf(
  settings: ProjectFile['settings'],
  setup: Setup,
  schema: Schema,
  catalog: Catalog,
): Purge | undefined {
  const usualFactor = usualPurge(catalog.values('machine', setup.printer.preset).printer_model);
  const factor = Number(at(settings?.flush_multiplier) ?? usualFactor);
  const matrix = list(settings?.flush_volumes_matrix).map(Number);
  const n = setup.filaments.length;
  const volumes: Purge['volumes'] = {};
  if (matrix.length >= n * n && matrix.length % (n * n) === 0) {
    const usual = list(resolve(schema, catalog, setup).flush_volumes_matrix).map(Number);
    for (let i = 0; i < n * n; i++)
      if (Number.isFinite(matrix[i]) && Math.abs(matrix[i] - usual[i]) > 1)
        volumes[purgePair(setup.filaments[Math.floor(i / n)], setup.filaments[i % n])] = matrix[i];
  }
  const changed = Object.keys(volumes).length > 0;
  if (!changed && !(factor >= 0 && factor !== usualFactor)) return undefined;
  return { ...(factor >= 0 && factor !== usualFactor && { factor }), ...(changed && { volumes }) };
}

export function projectFrom(
  file: ProjectFile,
  name: string,
  schema: Schema,
  catalog: Catalog,
  fallback: Setup,
): { project: Project; otherPrinter: string | null } {
  const { setup, otherPrinter } = readSetup(file, schema, catalog, fallback);
  // The file's plates are spaced for the printer it was made for.
  const from = file.settings?.printable_area
    ? bedOf({ printable_area: file.settings.printable_area })
    : bedFor(catalog, setup.printer);
  const to = bedFor(catalog, setup.printer);
  const [towerX, towerY] = [file.settings?.wipe_tower_x, file.settings?.wipe_tower_y].map((v) =>
    list(v).map(Number),
  );
  const plates: Plate[] = file.plates.map((p, i) => ({
    id: newId('p'),
    name: p.name,
    events: p.events ?? [],
    ...(Number.isFinite(towerX[i]) && Number.isFinite(towerY[i])
      ? { tower: [towerX[i], towerY[i]] }
      : {}),
  }));
  const items = file.objects.map((o) => {
    const index = Math.min(o.plate, plates.length - 1);
    const [x, y] = plateOrigin(index, plates.length, from);
    const shift: Vec3 = [x + (to.width - from.width) / 2, y + (to.depth - from.depth) / 2, 0];
    return dropped(toItem(o, plates[index].id, shift));
  });
  const purge = purgeOf(file.settings, setup, schema, catalog);
  const project = { name, ...setup, ...(purge && { purge }), items, plates };
  return { project, otherPrinter };
}
