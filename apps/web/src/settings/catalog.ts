/**
 * The printers, processes and filaments that OrcaSlicer ships. A preset is what it inherits, then the
 * templates it includes, then its own values (PresetBundle::load_vendor_configs_from_json).
 *
 * Bambu Lab's are there from the start. Of the other makers only the names of the printers are known until
 * one of them is chosen: `lacks` says which files that takes, and `add` takes them in (makers.ts).
 */
import type { Config, Schema } from '../engine/types.ts';
import { toOrca } from './dialect.ts';
import { list, shape } from './values.ts';

export type PresetKind = 'machine' | 'process' | 'filament';
export type RawPreset = Record<string, unknown> & { name?: string };

/** Written by scripts/presets.ts. */
export interface PresetBundle {
  version: string;
  /** Bambu's short id ("N2S"), which only its own have, and usual build plate of each printer model. */
  model: Record<string, { id: string; bed?: string }>;
  machine: Record<string, RawPreset>;
  process: Record<string, RawPreset>;
  filament: Record<string, RawPreset>;
}

/** The printers of the other makers: preset, model and nozzle. */
export interface MakerIndex {
  makers: Record<string, { name: string; printers: Array<[string, string, string]> }>;
}

export interface Printer {
  /** The preset's name, e.g. "Bambu Lab A1 0.4 nozzle". */
  id: string;
  /** With the name of its maker. */
  model: string;
  nozzle: string;
}

/** The files of presets that have a meaning of their own. */
const BAMBU = 'bambu';
const LIBRARY = 'library';

/** Whether a printer is one of Bambu Lab's, by its model. The engine goes by the same. */
export const isBambu = (model: unknown): boolean => String(model ?? '').startsWith('Bambu Lab');

/** How a preset is called, without what it fits. */
const plain = (name: string) => name.replace(/\s*@.*$/, '');

/** Orca's numbers of the build plates, which some presets name them by. */
const PLATES = [
  '',
  'Cool Plate',
  'Engineering Plate',
  'High Temp Plate',
  'Textured PEI Plate',
  'Textured Cool Plate',
  'Supertack Plate',
];
/** What Orca takes for printers that don't come with several plates. */
const PLAIN_PLATE = 'High Temp Plate';

export interface FilamentPreset {
  id: string;
  /** Without the "@BBL A1" part. */
  name: string;
  type: string;
  vendor: string;
}

export interface ProcessPreset {
  id: string;
  name: string;
  layerHeight: number;
}

const NOT_VALUES = new Set([
  'type',
  'name',
  'inherits',
  'include',
  'from',
  'setting_id',
  'instantiation',
  'filament_id',
  'version',
  'description',
  'renamed_from',
  'url',
  'is_custom_defined',
]);

/** The key naming the columns of each table of extruder variants. */
const COLUMNS = {
  print: 'print_extruder_variant',
  printer: 'printer_extruder_variant',
  filament: 'filament_extruder_variant',
} as const;

export class Catalog {
  readonly version: string;
  private bundles = new Map<string, Partial<PresetBundle>>();
  /** The file that each preset is in. Those that others only build on may have the same name in several. */
  private home: Record<PresetKind, Map<string, string>> = {
    machine: new Map(),
    process: new Map(),
    filament: new Map(),
  };
  private others: Array<Printer & { maker: string }>;
  private schema: Schema;
  private cache = new Map<string, Config>();
  private renamed = new Map<string, string>();

  constructor(bambu: PresetBundle, schema: Schema, index: MakerIndex = { makers: {} }) {
    this.schema = schema;
    this.version = bambu.version;
    this.others = Object.entries(index.makers).flatMap(([maker, { name, printers }]) =>
      printers.map(([id, model, nozzle]) => ({
        id,
        // “MK4S” alone says little in a long list. Printers for everyone have no maker.
        model:
          maker === 'custom' || model.toLowerCase().startsWith(name.toLowerCase().slice(0, 5))
            ? model
            : `${name} ${model}`,
        nozzle,
        maker,
      })),
    );
    this.add(BAMBU, bambu);
  }

  add(file: string, bundle: Partial<PresetBundle>) {
    if (this.bundles.has(file)) return;
    this.bundles.set(file, bundle);
    for (const kind of ['machine', 'process', 'filament'] as const)
      for (const [name, raw] of Object.entries(bundle[kind] ?? {})) {
        if (!shown(raw) || this.home[kind].has(name)) continue;
        this.home[kind].set(name, file);
        for (const old of String(raw.renamed_from ?? '').split(';'))
          if (old.trim()) this.renamed.set(`${kind}:${old.trim()}`, name);
      }
  }

  /** The files that have to be added before this printer can be used. */
  lacks(printer: string | undefined): string[] {
    const maker = this.others.find((p) => p.id === printer)?.maker;
    return maker ? [LIBRARY, maker].filter((file) => !this.bundles.has(file)) : [];
  }

  /** The preset's current name, or null when the catalog doesn't have it. */
  find(kind: PresetKind, name: string | undefined): string | null {
    if (!name) return null;
    if (this.home[kind].has(name)) return name;
    return this.renamed.get(`${kind}:${name}`) ?? null;
  }

  private own(kind: PresetKind, name: string, file: string): RawPreset | undefined {
    return (
      this.bundles.get(file)?.[kind]?.[name] ??
      (file === BAMBU ? undefined : this.bundles.get(LIBRARY)?.[kind]?.[name])
    );
  }

  private raw(kind: PresetKind, name: string, file: string, depth = 0): Record<string, unknown> {
    const own = this.own(kind, name, file);
    if (!own || depth > 32) return {};
    const out: Record<string, unknown> = {};
    for (const parent of [own.inherits ?? [], own.include ?? []].flat())
      if (parent) Object.assign(out, this.raw(kind, String(parent), file, depth + 1));
    for (const [k, v] of Object.entries(toOrca(own, 'project'))) if (!NOT_VALUES.has(k)) out[k] = v;
    return out;
  }

  /** All values of a preset. Don't change the result: it is shared. */
  values(kind: PresetKind, name: string): Config {
    const key = `${kind}:${name}`;
    let out = this.cache.get(key);
    if (out) return out;
    out = {};
    for (const [k, v] of Object.entries(this.raw(kind, name, this.home[kind].get(name) ?? BAMBU))) {
      const def = this.schema.options[k];
      if (def || KEPT.has(k)) out[k] = shape(def, v);
    }
    // A list that follows a table of variants has one entry (or two) for each of its columns.
    for (const [k, v] of Object.entries(out)) {
      const def = this.schema.options[k];
      if (!def?.variant || !Array.isArray(v) || !v.length) continue;
      const columns = Math.max(1, list(out[COLUMNS[def.variant]]).length);
      const want = columns * (def.variantStride ?? 1);
      if (v.length !== want) out[k] = Array.from({ length: want }, (_, i) => v[i] ?? v[0]);
    }
    this.cache.set(key, out);
    return out;
  }

  /** Bambu's id of a filament ("GFA00"), which the printer uses to match the AMS slots. */
  filamentId(name: string): string {
    const file = this.home.filament.get(name) ?? BAMBU;
    for (let n: string | undefined = name, i = 0; n && i < 32; i++) {
      const raw: RawPreset | undefined = this.own('filament', n, file);
      if (raw?.filament_id) return String(raw.filament_id);
      n = raw?.inherits ? String(raw.inherits) : undefined;
    }
    return '';
  }

  settingId(kind: PresetKind, name: string): string {
    return String(this.own(kind, name, this.home[kind].get(name) ?? BAMBU)?.setting_id ?? '');
  }

  private model(printer: string) {
    const file = this.home.machine.get(printer) ?? BAMBU;
    return this.bundles.get(file)?.model?.[String(this.values('machine', printer).printer_model)];
  }

  /** Whether it is a printer of Bambu Lab's, which take other files than all others. */
  isBambu(printer: string): boolean {
    return isBambu(this.values('machine', printer).printer_model);
  }

  /** Bambu's id of a printer model; a sliced file for another one is refused by the printer. */
  modelId(printer: string): string {
    return this.model(printer)?.id ?? '';
  }

  /** Whether a printer comes with several build plates that need different temperatures. */
  hasPlates(printer: string): boolean {
    const several = list(this.values('machine', printer).support_multi_bed_types)[0];
    return this.isBambu(printer) || several === '1';
  }

  /** The build plate a printer comes with. */
  bedType(printer: string): string | undefined {
    const usual = this.model(printer)?.bed;
    if (this.isBambu(printer)) return usual;
    const own = list(this.values('machine', printer).default_bed_type)[0];
    return (own && (PLATES[Number(own)] ?? own)) || usual || PLAIN_PLATE;
  }

  /** Those of all makers, also the ones that `lacks` has something to say about. */
  printers(): Printer[] {
    this.all ??= [
      ...[...this.home.machine]
        .filter(([name, file]) => file === BAMBU && / nozzle$/.test(name))
        .map(([id]) => {
          const v = this.values('machine', id);
          return {
            id,
            model: String(v.printer_model ?? id.replace(/ [\d.]+ nozzle$/, '')),
            nozzle: String(v.printer_variant ?? list(v.nozzle_diameter)[0] ?? ''),
          };
        }),
      ...this.others.map(({ maker: _, ...printer }) => printer),
    ].sort(
      (a, b) =>
        a.model.localeCompare(b.model, 'en', { numeric: true }) ||
        Number.parseFloat(a.nozzle) - Number.parseFloat(b.nozzle),
    );
    return this.all;
  }
  private all: Printer[] | null = null;

  private fits(kind: 'process' | 'filament', name: string, printer: string): boolean {
    const file = this.home[kind].get(name);
    if (!file) return false;
    const named = list(this.values(kind, name).compatible_printers);
    if (file !== LIBRARY) return named.includes(printer);
    // Orca's library is for the printers of other makers. What names none of them fits all.
    return !this.isBambu(printer) && (!named.length || named.includes(printer));
  }

  /** The presets of a kind that fit a printer. The maker's own come before the library's. */
  private fitting(kind: 'process' | 'filament', printer: string): string[] {
    const maker = this.home.machine.get(printer) ?? BAMBU;
    return [maker, LIBRARY].flatMap((file) =>
      Object.keys(this.bundles.get(file)?.[kind] ?? {}).filter(
        (n) => this.home[kind].get(n) === file && this.fits(kind, n, printer),
      ),
    );
  }

  processes(printer: string): ProcessPreset[] {
    return this.fitting('process', printer)
      .map((id) => ({
        id,
        name: plain(id),
        layerHeight: Number(this.values('process', id).layer_height ?? 0),
      }))
      .sort((a, b) => a.layerHeight - b.layerHeight || a.name.localeCompare(b.name));
  }

  filaments(printer: string): FilamentPreset[] {
    const names = new Set<string>();
    return this.fitting('filament', printer)
      .map((id) => this.filament(id))
      .filter((f) => {
        // Orca, too, leaves out what the maker has its own version of.
        const twice = names.has(f.name) && this.home.filament.get(f.id) === LIBRARY;
        names.add(f.name);
        return !twice;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  filament(id: string): FilamentPreset {
    const v = this.values('filament', id);
    return {
      id,
      name: plain(id),
      type: list(v.filament_type)[0] ?? '',
      vendor: list(v.filament_vendor)[0] ?? '',
    };
  }

  defaultProcess(printer: string): string {
    const { default_print_profile, nozzle_diameter } = this.values('machine', printer);
    const wanted = String(default_print_profile ?? '');
    const every = this.processes(printer);
    // Some makers name one for fine nozzles whose layers would be as high as the nozzle is wide.
    const most = Number(list(nozzle_diameter)[0]) * 0.9;
    const low = every.filter((p) => p.layerHeight <= most);
    const all = low.length ? low : every;
    return (all.find((p) => p.id === wanted) ?? all.find((p) => /Standard/.test(p.name)) ?? all[0])
      ?.id;
  }

  defaultFilament(printer: string): string {
    const all = this.filaments(printer);
    const wanted = list(this.values('machine', printer).default_filament_profile);
    const best =
      all.find((f) => wanted.includes(f.id)) ??
      (this.isBambu(printer) ? all.find((f) => f.name === 'Bambu PLA Basic') : undefined) ??
      all.find((f) => f.type === 'PLA' && /generic/i.test(f.name)) ??
      all.find((f) => f.type === 'PLA') ??
      all[0];
    return best?.id;
  }

  /** The preset for another printer that comes closest: same name, else the same layer height or type. */
  counterpart(kind: 'process' | 'filament', id: string, printer: string): string {
    if (this.fits(kind, id, printer)) return id;
    if (kind === 'process') {
      const own = this.values('process', id);
      const all = this.processes(printer);
      const name = plain(id);
      const height = Number(own.layer_height);
      const usual = all.find((p) => p.id === this.defaultProcess(printer));
      return (
        all.find((p) => p.name === name) ??
        all.find((p) => p.layerHeight === height && /Standard/.test(p.name)) ??
        (usual?.layerHeight === height ? usual : undefined) ??
        all.find((p) => p.layerHeight === height) ?? { id: this.defaultProcess(printer) }
      ).id;
    }
    const own = this.filament(id);
    const all = this.filaments(printer);
    return (
      all.find((f) => f.name === own.name) ??
      all.find((f) => f.type === own.type && (f.vendor === 'Generic' || /generic/i.test(f.name))) ??
      all.find((f) => f.type === own.type) ?? { id: this.defaultFilament(printer) }
    ).id;
  }
}

/** Others only build on the presets that aren't. */
const shown = (raw: RawPreset) => String(raw.instantiation ?? 'true') !== 'false';

/** Preset values that are no engine options but that the app reads. */
const KEPT = new Set([
  'compatible_printers',
  'compatible_prints',
  'default_print_profile',
  'default_filament_profile',
  'default_bed_type',
  'printer_model',
  'printer_variant',
]);
