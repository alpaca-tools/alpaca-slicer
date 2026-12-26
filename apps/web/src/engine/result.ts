/** Puts a slice into words and numbers for the interface and for agents. */
import { FEATURES, type SliceStats, wasteOf } from '@alpaca/formats';
import type { LiveNumbers, LiveResult } from '../project/store.ts';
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

/** How far the live numbers were off the last time, and how long the printer prepares itself. */
const learned = new Map<string, { seconds: number; grams: number }>();
const preparing = new Map<string, number>();
/** What Bambu printers take on average before the first layer. */
const PREPARE = 375;

/** What the live engine leaves out has a different share on every plate; the rest depends on the printer. */
const lesson = (printer: string, plate: string, missing: string[]) =>
  missing.length ? [printer, plate, ...missing].join('|') : printer;

/** Orca's time includes what printers do between layers, and moves the live engine doesn't have. */
const usual = (n: LiveNumbers) => n.seconds * 1.13 + n.layers * 0.4;

const weightOf = (n: LiveNumbers, config: Config) =>
  n.volume.map(
    (v, t) =>
      (v / 1000) *
      num(config.filament_density, t, 1.24) *
      (num(config.filament_flow_ratio, t, 1) || 1),
  );

/** Compares an exact result with the live numbers for the same state. */
export function learn(
  live: LiveResult,
  exact: SliceResult,
  config: Config,
  printer: string,
  plate: string,
) {
  if (!live.numbers) return;
  const s = summarize(exact, config);
  preparing.set(printer, s.prepareSeconds);
  const grams = sum(weightOf(live.numbers, config));
  const seconds = usual(live.numbers);
  if (seconds > 0 && grams > 0)
    learned.set(lesson(printer, plate, missingIn(live)), {
      seconds: (s.seconds - s.prepareSeconds) / seconds,
      grams: s.grams / grams,
    });
}

const missingIn = (live: LiveResult) => [
  ...live.missing,
  ...(live.numbers?.changes ? ['filament changes'] : []),
];

export interface Estimate extends Summary {
  /** What it doesn't count. */
  without: string[];
}

/** The live numbers in the form of a result. */
export function estimate(
  live: LiveResult,
  config: Config,
  printer: string,
  plate: string,
): Estimate | null {
  const n = live.numbers;
  if (!n) return null;
  const missing = missingIn(live);
  const known = learned.get(lesson(printer, plate, missing));
  const base = known ?? learned.get(printer) ?? { seconds: 1, grams: 1 };
  const grams = weightOf(n, config).map((g) => g * base.grams);
  const metres = grams.map((g, t) => {
    const area = (Math.PI / 4) * num(config.filament_diameter, t, 1.75) ** 2;
    return g / num(config.filament_density, t, 1.24) / area;
  });
  const prepareSeconds = preparing.get(printer) ?? PREPARE;
  return {
    seconds: usual(n) * base.seconds + prepareSeconds,
    prepareSeconds,
    layers: n.layers,
    height: n.height,
    grams: sum(grams),
    metres: sum(metres),
    cost: sum(grams.map((g, t) => (g / 1000) * num(config.filament_cost, t))),
    perFilament: grams.flatMap((g, slot) =>
      g > 0 ? [{ slot, grams: g, metres: metres[slot] }] : [],
    ),
    wasteGrams: 0,
    changes: n.changes,
    supports: n.supports,
    warnings: [],
    without: known ? [] : missing.filter((m) => m !== 'fuzzy skin' && m !== 'painted colours'),
  };
}

/** "supports", "supports and the raft", … */
export const listed = (names: string[]): string =>
  names.length < 2
    ? names.join()
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

export function duration(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 1) return `${Math.round(seconds)} s`;
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  if (d) return `${d} d ${h % 24} h`;
  if (!h) return `${m} min`;
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}
