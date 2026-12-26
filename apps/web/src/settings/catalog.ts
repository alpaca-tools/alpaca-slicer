/**
 * Bambu Lab's printers, processes and filaments as OrcaSlicer ships them. A preset is what it inherits,
 * then the templates it includes, then its own values (PresetBundle::load_vendor_configs_from_json).
 */
import type { Config, Schema } from '../engine/types.ts';
import { toOrca } from './dialect.ts';
import { list, shape } from './values.ts';

export type PresetKind = 'machine' | 'process' | 'filament';
export type RawPreset = Record<string, unknown> & { name?: string };

/** Written by scripts/fetch-engine.ts. */
export interface PresetBundle {
  version: string;
  /** Bambu's short id ("N2S") and usual build plate of each printer model. */
  model: Record<string, { id: string; bed?: string }>;
  machine: Record<string, RawPreset>;
  process: Record<string, RawPreset>;
  filament: Record<string, RawPreset>;
}

export interface Printer {
  /** The preset's name, e.g. "Bambu Lab A1 0.4 nozzle". */
  id: string;
  model: string;
  nozzle: string;
}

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
  private bundle: PresetBundle;
  private schema: Schema;
  private cache = new Map<string, Config>();
  private renamed = new Map<string, string>();

  constructor(bundle: PresetBundle, schema: Schema) {
    this.bundle = bundle;
    this.schema = schema;
    this.version = bundle.version;
    for (const kind of ['machine', 'process', 'filament'] as const)
      for (const [name, raw] of Object.entries(bundle[kind]))
        for (const old of String(raw.renamed_from ?? '').split(';'))
          if (old.trim()) this.renamed.set(`${kind}:${old.trim()}`, name);
  }

  /** The preset's current name, or null when the catalog doesn't have it. */
  find(kind: PresetKind, name: string | undefined): string | null {
    if (!name) return null;
    if (this.bundle[kind][name] && this.visible(kind, name)) return name;
    return this.renamed.get(`${kind}:${name}`) ?? null;
  }

  private visible(kind: PresetKind, name: string): boolean {
    const raw = this.bundle[kind][name];
    return String(raw.instantiation ?? 'true') !== 'false';
  }

  private raw(kind: PresetKind, name: string, depth = 0): Record<string, unknown> {
    const own = this.bundle[kind][name];
    if (!own || depth > 32) return {};
    const out: Record<string, unknown> = {};
    if (own.inherits) Object.assign(out, this.raw(kind, String(own.inherits), depth + 1));
    for (const name of [own.include ?? []].flat())
      Object.assign(out, this.raw(kind, String(name), depth + 1));
    for (const [k, v] of Object.entries(toOrca(own, 'project'))) if (!NOT_VALUES.has(k)) out[k] = v;
    return out;
  }

  /** All values of a preset. Don't change the result: it is shared. */
  values(kind: PresetKind, name: string): Config {
    const key = `${kind}:${name}`;
    let out = this.cache.get(key);
    if (out) return out;
    out = {};
    for (const [k, v] of Object.entries(this.raw(kind, name))) {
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
    for (let n: string | undefined = name, i = 0; n && i < 32; i++) {
      const raw: RawPreset | undefined = this.bundle.filament[n];
      if (raw?.filament_id) return String(raw.filament_id);
      n = raw?.inherits ? String(raw.inherits) : undefined;
    }
    return '';
  }

  settingId(kind: PresetKind, name: string): string {
    return String(this.bundle[kind][name]?.setting_id ?? '');
  }

  /** Bambu's id of a printer model; a sliced file for another one is refused by the printer. */
  modelId(printer: string): string {
    return this.bundle.model[String(this.values('machine', printer).printer_model)]?.id ?? '';
  }

  /** The build plate a printer comes with. */
  bedType(printer: string): string | undefined {
    return this.bundle.model[String(this.values('machine', printer).printer_model)]?.bed;
  }

  printers(): Printer[] {
    return Object.keys(this.bundle.machine)
      .filter((n) => this.visible('machine', n) && / nozzle$/.test(n))
      .map((id) => {
        const v = this.values('machine', id);
        return {
          id,
          model: String(v.printer_model ?? id.replace(/ [\d.]+ nozzle$/, '')),
          nozzle: String(v.printer_variant ?? list(v.nozzle_diameter)[0] ?? ''),
        };
      })
      .sort((a, b) => a.model.localeCompare(b.model) || Number(a.nozzle) - Number(b.nozzle));
  }

  private fits(kind: 'process' | 'filament', name: string, printer: string): boolean {
    return (
      this.visible(kind, name) &&
      list(this.values(kind, name).compatible_printers).includes(printer)
    );
  }

  processes(printer: string): ProcessPreset[] {
    return Object.keys(this.bundle.process)
      .filter((n) => this.fits('process', n, printer))
      .map((id) => ({
        id,
        name: id.replace(/\s*@.*$/, ''),
        layerHeight: Number(this.values('process', id).layer_height ?? 0),
      }))
      .sort((a, b) => a.layerHeight - b.layerHeight || a.name.localeCompare(b.name));
  }

  filaments(printer: string): FilamentPreset[] {
    return Object.keys(this.bundle.filament)
      .filter((n) => this.fits('filament', n, printer))
      .map((id) => this.filament(id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  filament(id: string): FilamentPreset {
    const v = this.values('filament', id);
    return {
      id,
      name: id.replace(/\s*@.*$/, ''),
      type: list(v.filament_type)[0] ?? '',
      vendor: list(v.filament_vendor)[0] ?? '',
    };
  }

  defaultProcess(printer: string): string {
    const wanted = String(this.values('machine', printer).default_print_profile ?? '');
    const all = this.processes(printer);
    return (all.find((p) => p.id === wanted) ?? all.find((p) => /Standard/.test(p.name)) ?? all[0])
      ?.id;
  }

  defaultFilament(printer: string): string {
    const all = this.filaments(printer);
    const wanted = list(this.values('machine', printer).default_filament_profile);
    const best =
      all.find((f) => wanted.includes(f.id)) ??
      all.find((f) => f.name === 'Bambu PLA Basic') ??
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
      const name = id.replace(/\s*@.*$/, '');
      const height = Number(own.layer_height);
      return (
        all.find((p) => p.name === name) ??
        all.find((p) => p.layerHeight === height && /Standard/.test(p.name)) ??
        all.find((p) => p.layerHeight === height) ?? { id: this.defaultProcess(printer) }
      ).id;
    }
    const own = this.filament(id);
    const all = this.filaments(printer);
    return (
      all.find((f) => f.name === own.name) ??
      all.find((f) => f.type === own.type && f.vendor === 'Generic') ??
      all.find((f) => f.type === own.type) ?? { id: this.defaultFilament(printer) }
    ).id;
  }
}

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
