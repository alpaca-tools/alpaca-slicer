/** Turns the project's presets and changes into the one flat configuration the engine takes. */
import type { Config, OptionDef, Schema } from '../engine/types.ts';
import { type Catalog, isBambu, type PresetKind } from './catalog.ts';
import { at, bool, defaultOf, isList, list, num } from './values.ts';

/** A chosen preset, what the opened file says about it, and what the user changed on top. */
export interface Choice {
  preset: string;
  /** Values from an opened project that differ from the preset without being anyone's change. */
  base?: Config;
  changes: Config;
}

export interface FilamentChoice extends Choice {
  color: string;
}

export interface Setup {
  printer: Choice;
  process: Choice;
  filaments: FilamentChoice[];
  bedType: string;
  purge?: Purge;
}

/** Changes to the plastic that is purged when the filament changes. */
export interface Purge {
  /** Multiplies every volume. */
  factor?: number;
  /** mm³ by `purgePair`, where it isn't the calculated volume. */
  volumes?: Record<string, number>;
}

/** Orca's own default is for printers that purge into a tower. Bambu Lab's throw all of it out. */
export const usualPurge = (model: unknown): number => (isBambu(model) ? 1 : 0.3);

/** Named by what is loaded, so a volume goes when one of the two filaments is another one. */
export const purgePair = (from: FilamentChoice, to: FilamentChoice): string =>
  `${from.preset} ${from.color} > ${to.preset} ${to.color}`.toLowerCase();

/** Keys that describe a preset, not a print. */
const NOT_ENGINE = new Set([
  'compatible_printers',
  'compatible_prints',
  'compatible_printers_condition',
  'compatible_prints_condition',
  'default_print_profile',
  'default_filament_profile',
  'default_bed_type',
]);

const FILAMENT_COLUMNS = 'filament_extruder_variant';

export const layerOf = (catalog: Catalog, kind: PresetKind, c: Choice): Config => ({
  ...catalog.values(kind, c.preset),
  ...c.base,
});

export function resolve(schema: Schema, catalog: Catalog, setup: Setup): Config {
  const out: Config = {};
  for (const [k, def] of Object.entries(schema.options)) {
    if (def.type !== 'none' && def.scope !== 'other' && !def.readonly) out[k] = defaultOf(def);
  }
  const put = (c: Config) => {
    for (const [k, v] of Object.entries(c)) if (!NOT_ENGINE.has(k)) out[k] = v;
  };
  put(layerOf(catalog, 'machine', setup.printer));
  put(spread(schema, catalog.values('machine', setup.printer.preset), setup.printer.changes));
  put(layerOf(catalog, 'process', setup.process));
  put(spread(schema, catalog.values('process', setup.process.preset), setup.process.changes));

  const slots = setup.filaments.map((f) => {
    const layer = layerOf(catalog, 'filament', f);
    return { ...layer, ...spread(schema, layer, f.changes) };
  });
  const columns = slots.map((s) => Math.max(1, list(s[FILAMENT_COLUMNS]).length));
  const keys = new Set(slots.flatMap((s) => Object.keys(s)));
  for (const [k, def] of Object.entries(schema.options)) if (def.scope === 'filament') keys.add(k);
  for (const k of keys) {
    if (NOT_ENGINE.has(k)) continue;
    const def: OptionDef | undefined = schema.options[k];
    const fallback = def ? list(defaultOf(def)) : [];
    if (!def || !isList(def.type)) {
      const v = slots[0]?.[k];
      if (v !== undefined) out[k] = v;
    } else if (def.variant === 'filament') {
      out[k] = slots.flatMap((s, i) => {
        const own = s[k] === undefined ? fallback : list(s[k]);
        return Array.from({ length: columns[i] }, (_, c) => own[c] ?? own[0] ?? '');
      });
    } else out[k] = slots.map((s, i) => at(s[k]) ?? fallback[i] ?? fallback[0] ?? '');
  }
  out.filament_self_index = columns.flatMap((n, i) => Array<string>(n).fill(String(i + 1)));
  out.filament_colour = setup.filaments.map((f) => f.color);
  if (schema.options.filament_multi_colour) out.filament_multi_colour = out.filament_colour;
  if (schema.options.filament_colour_type) out.filament_colour_type = slots.map(() => '1');
  out.filament_settings_id = setup.filaments.map((f) => f.preset);
  out.filament_ids = setup.filaments.map((f) => catalog.filamentId(f.preset));
  out.printer_settings_id = setup.printer.preset;
  out.print_settings_id = setup.process.preset;
  out.filament_map = slots.map(() => '1');
  out.curr_bed_type = setup.bedType;

  const n = slots.length;
  const nozzles = Math.max(1, list(out.nozzle_diameter).length);
  const volumes = purgeVolumes(
    setup.filaments.map((f, i) => ({
      color: f.color,
      support: at(slots[i].filament_is_support) === '1',
      left: leftInNozzle(out, slots[i]),
    })),
  ).map((volume, i) => {
    const pair = purgePair(setup.filaments[Math.floor(i / n)], setup.filaments[i % n]);
    return String(setup.purge?.volumes?.[pair] ?? volume);
  });
  out.flush_volumes_matrix = Array(nozzles).fill(volumes).flat();
  out.flush_multiplier = Array(nozzles).fill(
    String(setup.purge?.factor ?? usualPurge(out.printer_model)),
  );
  if (list(out.flush_volumes_vector).length !== n * 2)
    out.flush_volumes_vector = Array(n * 2).fill('140');
  return out;
}

/** One changed value counts for every column of a list. */
function spread(schema: Schema, preset: Config, changes: Config): Config {
  const out: Config = {};
  for (const [k, v] of Object.entries(changes)) {
    const def = schema.options[k];
    const size = list(preset[k]).length;
    const single = !Array.isArray(v) || v.length === 1;
    out[k] =
      def && isList(def.type) && def.type !== 'points' && single && size > 1
        ? Array<string>(size).fill(at(v) ?? '')
        : def && isList(def.type) && !Array.isArray(v)
          ? [v]
          : v;
  }
  return out;
}

/** The value a setting has now, as one string. */
export const current = (config: Config, key: string): string => at(config[key]) ?? '';

const rgb = (hex: string) =>
  [1, 3, 5].map((i) => (Number.parseInt(hex.slice(i, i + 2), 16) || 0) / 255);

function hsv([r, g, b]: number[]): [number, number, number] {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  return [(h * Math.PI) / 3, max ? d / max : 0, max];
}

/** What stays in the nozzle after the filament is cut, in mm³: this much is purged for any colour. */
function leftInNozzle(config: Config, filament: Config): number {
  const own = (key: string) => {
    const v = at(filament[`filament_${key}`]);
    return v === undefined || v === 'nil' ? config[key] : v;
  };
  const cut = bool(own('long_retractions_when_cut'))
    ? num(own('retraction_distances_when_cut')) * Math.PI * (1.75 / 2) ** 2
    : 0;
  return Math.max(0, Math.floor(num(config.nozzle_volume) - cut));
}

/** mm³ to purge from one colour to another, the way Bambu Studio's FlushVolCalculator does it. */
export function purgeVolume(from: string, to: string, base: number): number {
  if (from.toLowerCase() === to.toLowerCase()) return 0;
  const a = rgb(from);
  const b = rgb(to);
  const [h1, s1, v1] = hsv(a);
  const [h2, s2, v2] = hsv(b);
  const light = (c: number[]) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
  const step = light(b) - light(a);
  let hue = Math.min(
    1.2,
    Math.hypot(
      Math.cos(h1) * s1 * v1 - Math.cos(h2) * s2 * v2,
      Math.sin(h1) * s1 * v1 - Math.sin(h2) * s2 * v2,
    ),
  );
  let brightness: number;
  if (step >= 0) brightness = step ** 0.7 * 560;
  else {
    brightness = -step * 80;
    hue = Math.min(0.67 * v2 + 0.33 * v1, hue);
  }
  const x = 230 * hue;
  const volume = Math.sqrt(x * x + brightness * brightness + x * brightness);
  return Math.min(900, Math.floor(Math.max(volume, 60) + base));
}

/** Bambu Studio's fixed amounts: support material sticks badly to other plastic, so it has to be gone. */
const TO_SUPPORT = 230;
const FROM_SUPPORT = 700;

interface Purged {
  color: string;
  support: boolean;
  /** mm³ that stay in the nozzle. */
  left: number;
}

export function purgeVolumes(filaments: Purged[]): string[] {
  return filaments.flatMap((from) =>
    filaments.map((to) => {
      if (from === to) return '0';
      if (to.support) return String(TO_SUPPORT);
      const volume = purgeVolume(from.color, to.color, from.left);
      return String(from.support ? Math.max(FROM_SUPPORT, volume) : volume);
    }),
  );
}

export const firstBedType = (schema: Schema): string =>
  schema.options.curr_bed_type?.enumValues?.includes('Textured PEI Plate')
    ? 'Textured PEI Plate'
    : (schema.options.curr_bed_type?.enumValues?.[0] ?? 'Textured PEI Plate');
