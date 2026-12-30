/** What goes in and out of the OrcaSlicer engine. Follows the "Cubby Slicer ABI v1" of orcaslicer-wasm. */
import type {
  Mat4,
  Mesh,
  Paint,
  PartType,
  PlateGcode,
  SliceStats,
  Toolpath,
  Usage,
} from '@alpaca/formats';

import type { Weak } from './air.ts';

export type { PlateGcode, SliceInfo, SliceStats } from '@alpaca/formats';

/** Orca's own spelling of a value; lists hold one entry per filament, extruder or nozzle variant. */
export type ConfigValue = string | string[];
export type Config = Record<string, ConfigValue>;

export interface JobPart {
  name: string;
  type: PartType;
  mesh: Mesh;
  /** Mesh to bed. */
  transform: Mat4;
  config: Config;
  paint?: Paint;
}

export interface JobObject {
  name: string;
  /** The first part is the object's own body. */
  parts: JobPart[];
  config: Config;
  /** [z, height, …] from the object's bottom; empty for even layers. */
  layerHeightProfile?: number[];
}

export interface SliceJob {
  config: Config;
  objects: JobObject[];
  customGcodes?: PlateGcode[];
  /** Lets filaments print together although their nozzle temperatures don't overlap. */
  mixedTemperatures?: boolean;
}

export interface SliceReport {
  ok: boolean;
  error: string | null;
  warnings: Array<{ code: string; message: string }>;
  stats: (SliceStats & { usage: Usage }) | null;
  timings?: { processMs: number; exportMs: number };
  threads?: number;
}

export interface SliceResult {
  gcode: Uint8Array;
  toolpath: Toolpath;
  report: SliceReport;
  /** Where it is likely to fail. */
  weak: Weak[];
}

export type OptionType =
  | 'bool'
  | 'int'
  | 'float'
  | 'percent'
  | 'floatOrPercent'
  | 'string'
  | 'enum'
  | 'point'
  | 'point3'
  | 'bools'
  | 'ints'
  | 'floats'
  | 'percents'
  | 'floatsOrPercents'
  | 'strings'
  | 'enums'
  | 'points'
  | 'none';

export interface OptionDef {
  type: OptionType;
  label: string;
  fullLabel: string;
  category: string;
  tooltip: string;
  sidetext: string;
  mode: 'simple' | 'advanced' | 'expert';
  min: number | null;
  max: number | null;
  default: string;
  enumValues?: string[];
  enumLabels?: string[];
  multiline?: boolean;
  readonly?: boolean;
  nullable?: boolean;
  scope: 'print' | 'filament' | 'machine' | 'other';
  /** What may have a value of its own: each part, or only a whole object. Missing when nothing may. */
  level?: 'part' | 'object';
  /** The table of extruder variants this list follows. */
  variant?: 'print' | 'printer' | 'filament';
  variantStride?: number;
}

export interface Schema {
  version: string;
  options: Record<string, OptionDef>;
}

export type Lane = 'slice' | 'tools';

export type Request =
  | { type: 'slice'; id: number; job: SliceJob }
  | { type: 'orient'; id: number; object: JobObject }
  | { type: 'arrange'; id: number; config: Config; objects: JobObject[]; args: unknown }
  | { type: 'tool'; id: number; op: string; args: unknown; meshes: Mesh[] };

export type Reply =
  | { type: 'progress'; id: number; percent: number; message: string }
  | ({ type: 'slice'; id: number } & SliceResult)
  | { type: 'orient'; id: number; rotation: number[] }
  | { type: 'tool'; id: number; result: any; meshes: Mesh[] }
  | {
      type: 'error';
      id: number;
      message: string;
      report?: SliceReport;
      fatal: boolean;
      stalled?: boolean;
    };

export interface Init {
  type: 'init';
  /** Directory of slicer.mjs, slicer.wasm and slicer.data. */
  base: string;
  threads: boolean;
  /** 0 lets the engine use every core. */
  threadCount: number;
  wasm: WebAssembly.Module;
  data: ArrayBuffer | null;
}
