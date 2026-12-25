/** Puts a slice into words and numbers for the interface and for agents. */
import { FEATURES, type SliceStats, wasteOf } from '@alpaca/formats';
import { num } from '../settings/values.ts';
import type { Config, SliceResult } from './types.ts';

export interface Summary {
  seconds: number;
  /** Heating, levelling and purging before the first layer. */
  prepareSeconds: number;
  layers: number;
  height: number;
  grams: number;
  metres: number;
  cost: number;
  perFilament: Array<{ slot: number; grams: number; metres: number }>;
  /** Grams that don't end up in the model. */
  wasteGrams: number;
  changes: number;
  supports: boolean;
  warnings: string[];
}

const cache = new WeakMap<SliceResult, Summary>();

/** Orca notes the time for the model alone in the header: "; model printing time: 1h 36m 11s; …" */
function modelSeconds(gcode: Uint8Array): number {
  const head = new TextDecoder('latin1').decode(gcode.subarray(0, 4096));
  const text = /model printing time: ([^;\n]+)/.exec(head)?.[1];
  if (!text) return Number.POSITIVE_INFINITY;
  const unit = { d: 86400, h: 3600, m: 60, s: 1 } as Record<string, number>;
  return [...text.matchAll(/(\d+)([dhms])/g)].reduce((t, m) => t + Number(m[1]) * unit[m[2]], 0);
}

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

/** Notes that come with every slice for these printers and ask for nothing. */
const NOISE = /timelapse|^\s*$/i;

export function summarize(result: SliceResult, config: Config): Summary {
  let s = cache.get(result);
  if (s) return s;
  const stats = result.report.stats as SliceStats;
  const several = stats.filamentG.filter((g) => g > 0).length > 1;
  const waste = several ? wasteOf(result.gcode, result.toolpath) : { purged: 0, tower: 0 };
  s = {
    seconds: stats.printTimeSec,
    prepareSeconds: Math.max(0, stats.printTimeSec - modelSeconds(result.gcode)),
    layers: stats.layers,
    height: stats.maxZ,
    grams: sum(stats.filamentG),
    metres: sum(stats.filamentMm) / 1000,
    cost: sum(stats.filamentCost),
    perFilament: stats.filamentG.flatMap((grams, slot) =>
      grams > 0 ? [{ slot, grams, metres: stats.filamentMm[slot] / 1000 }] : [],
    ),
    wasteGrams: ((waste.purged + waste.tower) / 1000) * num(config.filament_density, 0, 1.24),
    changes: Math.max(0, (stats.sliceInfo?.filamentChangeSequence?.length ?? 1) - 1),
    supports: result.toolpath.feature.includes(FEATURES.indexOf('Support')),
    warnings: [
      ...new Set(result.report.warnings.map((w) => w.message.trim()).filter((m) => !NOISE.test(m))),
    ],
  };
  cache.set(result, s);
  return s;
}

export function duration(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 1) return `${Math.round(seconds)} s`;
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  if (d) return `${d} d ${h % 24} h`;
  if (!h) return `${m} min`;
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}
