/** Puts a slice into words and numbers for the interface and for agents. */
import {
  FEATURES,
  type FeatureName,
  feature,
  featureNamed,
  modelSeconds,
  type Toolpath,
} from '@alpaca/formats';
import type { LiveNumbers, LiveResult } from '../project/store.ts';
import { isBambu } from '../settings/catalog.ts';
import { num } from '../settings/values.ts';
import type { Weak, Weakness } from './air.ts';
import { type Cost, costOf } from './changes.ts';
import type { Config, SliceResult } from './types.ts';

/** What it takes to go from one filament to another. */
export interface ChangeCosts {
  count: number;
  /** With the prime tower. */
  seconds: number;
  towerSeconds: number;
  /** Filament that doesn't end up in the model: purged, and in the prime tower. */
  grams: number;
  purgedGrams: number;
  towerGrams: number;
}

export interface Summary {
  seconds: number;
  /** Heating, levelling and purging before the first layer. */
  prepareSeconds: number;
  layers: number;
  height: number;
  grams: number;
  metres: number;
  cost: number;
  /** Empty when it isn't known how the filament is shared out. */
  perFilament: Array<{ slot: number; grams: number; metres: number }>;
  changes: ChangeCosts;
  /** Seconds for each kind of line; only the exact engine knows. */
  kinds: Map<FeatureName, number>;
  supports: boolean;
  /** What hangs in the air, or stands on next to nothing. */
  hanging: string[];
  warnings: string[];
}

const cache = new WeakMap<SliceResult, Summary>();

const OVER_AIR = new Set([feature('Bridge'), feature('Overhang wall')]);

type Space = Record<'x' | 'y' | 'z', [number, number]>;

const grow = (a: [number, number], b: [number, number]): [number, number] => [
  Math.min(a[0], b[0]),
  Math.max(a[1], b[1]),
];

/** Where lines have nothing below them. What follows from layer to layer is one place. */
export function overAir({ positions: p, feature: f, layerStart, layerZ }: Toolpath) {
  const found: Array<Space & { mm: number }> = [];
  let last = -2;
  for (let layer = 0; layer < layerZ.length; layer++) {
    const none: [number, number] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    const here = { mm: 0, x: none, y: none, z: [layerZ[layer], layerZ[layer]] as [number, number] };
    for (let i = Math.max(1, layerStart[layer]); i < layerStart[layer + 1]; i++) {
      if (!OVER_AIR.has(f[i])) continue;
      const [x, y, u, v] = [p[i * 3 - 3], p[i * 3 - 2], p[i * 3], p[i * 3 + 1]];
      here.mm += Math.hypot(u - x, v - y);
      here.x = grow(here.x, [Math.min(x, u), Math.max(x, u)]);
      here.y = grow(here.y, [Math.min(y, v), Math.max(y, v)]);
    }
    if (here.mm < 3) continue;
    const before = found.at(-1);
    if (before && last === layer - 1) {
      before.mm += here.mm;
      for (const axis of ['x', 'y', 'z'] as const) before[axis] = grow(before[axis], here[axis]);
    } else found.push(here);
    last = layer;
  }
  // Of many, the largest ones.
  return found
    .sort((a, b) => b.mm - a.mm)
    .slice(0, 8)
    .sort((a, b) => a.z[0] - b.z[0])
    .map(({ x, y, z }) => ({ height_mm: text(z), x_mm: text(x), y_mm: text(y) }));
}

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

/** Notes that come with every slice for these printers and ask for nothing. */
const NOISE = /timelapse|^\s*$/i;

/** What the engine calls it when something hangs in the air, and what that means for the print. */
const HANGS =
  /^It seems object (.+) has (?:a )?(floating cantilever|floating regions|large overhangs)/;
const HANGING: Record<string, (name: string) => string> = {
  'floating cantilever': (name) =>
    `Something on ${name} sticks out with nothing below it, so it will sag.`,
  'floating regions': (name) =>
    `Something on ${name} begins in mid-air, so there is nothing to print it on.`,
  'large overhangs': (name) => `${name} has wide overhangs, which may sag.`,
};

const WEAK: Record<Weakness, (place: Weak) => string> = {
  bridge: ({ name, size }) =>
    `${name} has a bridge of ${Math.round(size)} mm with nothing below it, so it will sag.`,
  slope: ({ name }) =>
    `${name} has a surface that rises so little that its walls are printed into the air.`,
  ledge: ({ name }) => HANGING['floating cantilever'](name),
  foot: ({ name, size }) =>
    `${name} touches the bed with only ${Math.max(1, Math.round(size))} mm², so it may come off.`,
};

/** What the engine says, and what it doesn't know. */
function hangingIn(warnings: string[], weak: Weak[]): string[] {
  const told = new Set<string>();
  const theirs = warnings.flatMap((w) => {
    const [, name, what] = HANGS.exec(w) ?? [];
    if (!what) return [];
    told.add(name);
    return [HANGING[what](name)];
  });
  // Both know when something sticks out. Once is enough.
  const ours = weak.filter((p) => p.what !== 'ledge' || !told.has(p.name));
  return [...new Set([...theirs, ...ours.map((place) => WEAK[place.what](place))])];
}

const KIND: Record<Weakness, string> = {
  bridge: 'long bridge',
  slope: 'shallow slope',
  ledge: 'sticks out',
  foot: 'small foot',
};

const text = ([from, to]: [number, number]) =>
  [...new Set([from, to].map((v) => Number(v.toFixed(1))))].join(' to ');

/** The places that something hangs or stands on, for agents. */
export const whereWeak = ({ weak, toolpath }: SliceResult) =>
  weak.length
    ? weak.slice(0, 8).map(({ what, name, x, y, z }) => ({
        what: KIND[what],
        object: name,
        height_mm: text(z),
        x_mm: text(x),
        y_mm: text(y),
      }))
    : overAir(toolpath);

const TOWER = 'Prime tower';

function kindsOf(roles: Record<string, number>, travel: number): Map<FeatureName, number> {
  const kinds = new Map<FeatureName, number>([['Travel', travel]]);
  for (const [name, seconds] of Object.entries(roles)) {
    const kind = FEATURES[featureNamed(name)];
    kinds.set(kind, (kinds.get(kind) ?? 0) + seconds);
  }
  return kinds;
}

export function summarize(result: SliceResult, config: Config): Summary {
  let s = cache.get(result);
  if (s) return s;
  const stats = result.report.stats!;
  const { seconds, volumes } = stats.usage;
  const weigh = (mm3: number[]) =>
    sum(mm3.map((v, t) => (v / 1000) * num(config.filament_density, t, 1.24)));
  const purgedGrams = weigh(volumes.flushed);
  const towerGrams = weigh(
    stats.filamentCm3.map((v, t) =>
      Math.max(0, v * 1000 - volumes.model[t] - volumes.support[t] - volumes.flushed[t]),
    ),
  );
  const model = modelSeconds(result.gcode);
  const warnings = [...new Set(result.report.warnings.map((w) => w.message.trim()))].filter(
    (w) => !NOISE.test(w),
  );
  s = {
    seconds: stats.printTimeSec,
    // The worker has taken it from the first layer, where the G-code doesn't say how long it is.
    prepareSeconds: Math.max(
      0,
      model === null
        ? (seconds.layers[0] ?? 0) - (result.toolpath.layerSeconds[0] ?? 0)
        : stats.printTimeSec - model,
    ),
    layers: stats.layers,
    height: stats.maxZ,
    grams: sum(stats.filamentG),
    metres: sum(stats.filamentMm) / 1000,
    cost: sum(stats.filamentCost),
    perFilament: stats.filamentG.flatMap((grams, slot) =>
      grams > 0 ? [{ slot, grams, metres: stats.filamentMm[slot] / 1000 }] : [],
    ),
    changes: {
      count: Math.max(0, (stats.sliceInfo?.filamentChangeSequence?.length ?? 1) - 1),
      seconds: seconds.change + (seconds.roles[TOWER] ?? 0),
      towerSeconds: seconds.roles[TOWER] ?? 0,
      grams: purgedGrams + towerGrams,
      purgedGrams,
      towerGrams,
    },
    kinds: kindsOf(seconds.roles, seconds.travel),
    supports: result.toolpath.feature.includes(FEATURES.indexOf('Support')),
    hanging: hangingIn(warnings, result.weak),
    warnings: warnings.filter((w) => !HANGS.test(w)),
  };
  cache.set(result, s);
  return s;
}

/** How far the live numbers were off the last time, and how long the printer prepares itself. */
interface Lesson {
  seconds: number;
  grams: number;
}
const learned = new Map<string, Lesson>();
/** The same for changes of filament: what one of them costs on a printer, and how many a plate has. */
const each = new Map<string, Record<keyof Cost, number>>();
const EXPECTED: Record<keyof Cost, number> = { change: 1, tower: 1, purged: 1, built: 1 };
const counted = new Map<string, { paint: string; share: number }>();
const preparing = new Map<string, number>();
/**
 * What printers take on average before the first layer: Bambu Lab's, and those of others. The engine
 * doesn't count how long those heat up.
 */
const PREPARE = 375;
const PREPARE_OTHERS = 15;

/** What the live engine leaves out has a different share on every plate; the rest depends on the printer. */
const lesson = (printer: string, plate: string, missing: string[]) =>
  missing.length ? [printer, plate, ...missing].join('|') : printer;

/** Orca's time also has the way to each next layer, and what printers do at the end. */
export const usual = (n: Pick<LiveNumbers, 'seconds' | 'layers'>): number =>
  n.seconds + n.layers * 0.1 + 20;

const weightOf = (volume: number[], config: Config) =>
  volume.map(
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
  const n = live.numbers;
  if (!n) return;
  const s = summarize(exact, config);
  preparing.set(printer, s.prepareSeconds);
  const grams = sum(weightOf(n.volume, config));
  const seconds = usual(n);
  if (seconds > 0 && grams > 0)
    learned.set(lesson(printer, plate, missingIn(live)), {
      seconds: (s.seconds - s.prepareSeconds - s.changes.seconds) / seconds,
      grams: (s.grams - s.changes.grams) / grams,
    });
  const { count } = n.changes;
  counted.delete(plate);
  if (!count || !s.changes.count) return;
  const guess = costOf(n.changes, config);
  const share = s.changes.count / count;
  const ratio = (real: number, guessed: number) => (real > 0 && guessed > 0 ? real / guessed : 1);
  counted.set(plate, { paint: n.changes.paint, share });
  each.set(printer, {
    change: ratio(s.changes.seconds - s.changes.towerSeconds, guess.change * share),
    tower: ratio(s.changes.towerSeconds, guess.tower),
    purged: ratio(s.changes.purgedGrams, sum(weightOf(guess.purged, config)) * share),
    built: ratio(s.changes.towerGrams, sum(weightOf(guess.built, config))),
  });
}

/** Colours move filament from one spool to another, and neither the time nor the weight change much. */
const missingIn = (live: LiveResult) => live.missing.filter((m) => m !== 'painted colours');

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
  const one = each.get(printer) ?? EXPECTED;
  const last = counted.get(plate);
  const share = last?.paint === n.changes.paint ? last.share : 1;
  const cost = costOf(n.changes, config);
  const purged = weightOf(cost.purged, config).map((g) => g * one.purged * share);
  const built = weightOf(cost.built, config).map((g) => g * one.built);
  const grams = weightOf(n.volume, config).map(
    (g, t) => g * base.grams + (purged[t] ?? 0) + (built[t] ?? 0),
  );
  const metres = grams.map((g, t) => {
    const area = (Math.PI / 4) * num(config.filament_diameter, t, 1.75) ** 2;
    return g / num(config.filament_density, t, 1.24) / area;
  });
  const prepareSeconds =
    preparing.get(printer) ?? (isBambu(config.printer_model) ? PREPARE : PREPARE_OTHERS);
  const towerSeconds = cost.tower * one.tower;
  const changing = cost.change * one.change * share + towerSeconds;
  return {
    seconds: usual(n) * base.seconds + changing + prepareSeconds,
    prepareSeconds,
    layers: n.layers,
    height: n.height,
    grams: sum(grams),
    metres: sum(metres),
    cost: sum(grams.map((g, t) => (g / 1000) * num(config.filament_cost, t))),
    perFilament: live.missing.includes('painted colours')
      ? []
      : grams.flatMap((g, slot) => (g > 0 ? [{ slot, grams: g, metres: metres[slot] }] : [])),
    changes: {
      count: Math.round(n.changes.count * share),
      seconds: changing,
      towerSeconds,
      grams: sum(purged) + sum(built),
      purgedGrams: sum(purged),
      towerGrams: sum(built),
    },
    kinds: new Map(),
    supports: n.supports,
    hanging: [],
    warnings: [],
    without: known ? [] : missing.filter((m) => m !== 'fuzzy skin'),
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
