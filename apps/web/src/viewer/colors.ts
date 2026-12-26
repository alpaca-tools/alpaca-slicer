/** What the colours of the layer view mean. */
import { FEATURES, type FeatureName, type Toolpath } from '@alpaca/formats';
import type { Preview } from '../engine/preview.ts';
import type { ColorBy } from '../project/store.ts';

export const FEATURE_COLORS: Record<FeatureName, number> = {
  Travel: 0x7f8aa3,
  'Outer wall': 0xff8a3d,
  'Inner wall': 0xf5c84b,
  'Overhang wall': 0x3b62e0,
  'Sparse infill': 0xc0453f,
  'Internal solid infill': 0x9a62d8,
  'Top surface': 0xf2545b,
  'Bottom surface': 0x5f7be8,
  Bridge: 0x4d9de0,
  'Internal bridge': 0x74b3e8,
  'Gap infill': 0xe8ecf4,
  Ironing: 0xff9db0,
  Skirt: 0x1fa58a,
  Brim: 0x1f9d6b,
  Support: 0x38b45a,
  'Support interface': 0x1c8a49,
  'Prime tower': 0xb5dfae,
  Custom: 0x5ec7a0,
};

/** For marks on a line: dark on light colours, and light on dark ones. */
export const SEAM_COLOR = 0x1b1730;
export const against = (c: number): number =>
  (c >> 16) * 0.3 + ((c >> 8) & 255) * 0.59 + (c & 255) * 0.11 > 90 ? SEAM_COLOR : 0xffffff;

/** From slow, thin or short to fast, thick or long. Ordered in lightness too, so it reads without hue. */
const RAMP = [0x2b2f77, 0x2a6fb0, 0x1fa6a1, 0x6cc46a, 0xf0c93a, 0xf28a2e, 0xd9402b];

export const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
export const number = (c: string) => Number.parseInt(c.slice(1, 7), 16) || 0;

export function ramp(t: number): number {
  const x = Math.min(1, Math.max(0, t)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(x));
  const f = x - i;
  const [a, b] = [RAMP[i], RAMP[i + 1]];
  const mix = (s: number) => Math.round(((a >> s) & 255) * (1 - f) + ((b >> s) & 255) * f);
  return (mix(16) << 16) | (mix(8) << 8) | mix(0);
}

export interface Scale {
  min: number;
  max: number;
  unit: string;
}

type Measure = Exclude<ColorBy, 'feature' | 'filament'>;
type OfMove = Exclude<Measure, 'time'>;
const UNITS: Record<Measure, string> = { speed: 'mm/s', height: 'mm', width: 'mm', time: 's' };

const ranges = new WeakMap<Toolpath, Map<OfMove, [number, number]>>();
function rangeOf(path: Toolpath, by: OfMove): [number, number] {
  const known = ranges.get(path) ?? new Map<OfMove, [number, number]>();
  ranges.set(path, known);
  let r = known.get(by);
  if (r) return r;
  let min = Infinity;
  let max = -Infinity;
  const values = path[by];
  for (let i = path.layerStart[0]; i < path.count; i++) {
    if (!path.feature[i]) continue;
    // Lines in the air are round, as thick as the nozzle is wide, whatever the layer.
    if (by === 'height' && path.width[i] - path.height[i] < 1e-3) continue;
    const v = values[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  r = [min, max];
  known.set(by, r);
  return r;
}

/** Seconds for each layer; more than one piece may hold a part of it. */
function secondsOf({ z, pieces }: Preview): Float64Array {
  const out = new Float64Array(z.length);
  for (const { first, path } of pieces)
    for (let l = 0; l < path.layerSeconds.length; l++) out[first + l] += path.layerSeconds[l];
  return out;
}

/** The range that a measure covers, over everything that is printed. */
export function scaleOf(preview: Preview, by: Measure): Scale {
  let min = Infinity;
  let max = -Infinity;
  const ranges =
    by === 'time'
      ? [...secondsOf(preview)].filter((s) => s > 0).map((s) => [s, s])
      : preview.pieces.map(({ path }) => rangeOf(path, by));
  for (const [a, b] of ranges) {
    min = Math.min(min, a);
    max = Math.max(max, b);
  }
  const unit = UNITS[by];
  return Number.isFinite(min) ? { min, max, unit } : { min: 0, max: 1, unit };
}

/** Gives 0xRRGGBB for a move. Two colorizers with the same key give the same colours. */
export interface Colorizer {
  key: string;
  of: (path: Toolpath, move: number) => number;
}

export function colorizer(preview: Preview, by: ColorBy, filaments: string[]): Colorizer {
  const { Travel } = FEATURE_COLORS;
  if (by === 'feature') {
    const features = FEATURES.map((f) => FEATURE_COLORS[f]);
    return { key: by, of: (p, i) => features[p.feature[i]] };
  }
  if (by === 'filament') {
    const own = filaments.map(number);
    const of = (p: Toolpath, i: number) =>
      p.feature[i] ? (own[p.tool[i]] ?? own[0] ?? 0x999999) : Travel;
    return { key: filaments.join(), of };
  }
  const { min, max } = scaleOf(preview, by);
  const span = max - min || 1;
  if (by === 'time') {
    const seconds = secondsOf(preview);
    const firsts = new Map(preview.pieces.map(({ first, path }) => [path, first]));
    let path: Toolpath | null = null;
    let layer = 0;
    let color = 0;
    const of = (p: Toolpath, i: number) => {
      if (!p.feature[i]) return Travel;
      if (p !== path || i < p.layerStart[layer] || i >= p.layerStart[layer + 1]) {
        if (p !== path || i < p.layerStart[layer]) layer = 0;
        while (i >= p.layerStart[layer + 1] && layer < p.layerSeconds.length - 1) layer++;
        path = p;
        color = ramp((seconds[(firsts.get(p) ?? 0) + layer] - min) / span);
      }
      return color;
    };
    return { key: `${by}|${seconds}`, of };
  }
  const key = `${by}|${min}|${max}`;
  return { key, of: (p, i) => (p.feature[i] ? ramp((p[by][i] - min) / span) : Travel) };
}
