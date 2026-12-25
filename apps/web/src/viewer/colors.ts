/** What the colours of the layer view mean. */
import { FEATURES, type FeatureName, type Toolpath } from '@alpaca/formats';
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
const UNITS: Record<Measure, string> = { speed: 'mm/s', height: 'mm', width: 'mm', time: 's' };

const scales = new WeakMap<Toolpath, Map<Measure, Scale>>();
/** The range that a measure covers, over everything that is printed. */
export function scaleOf(path: Toolpath, by: Measure): Scale {
  const known = scales.get(path) ?? new Map<Measure, Scale>();
  scales.set(path, known);
  let s = known.get(by);
  if (s) return s;
  let min = Infinity;
  let max = -Infinity;
  if (by === 'time') {
    for (const v of path.layerSeconds) {
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
  } else {
    const values = path[by];
    for (let i = path.layerStart[0]; i < path.count; i++) {
      if (!path.feature[i]) continue;
      const v = values[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  s = Number.isFinite(min) ? { min, max, unit: UNITS[by] } : { min: 0, max: 1, unit: UNITS[by] };
  known.set(by, s);
  return s;
}

export function colorizer(path: Toolpath, by: ColorBy, filaments: string[]) {
  const features = FEATURES.map((f) => FEATURE_COLORS[f]);
  if (by === 'feature') return (p: Toolpath, i: number) => features[p.feature[i]];
  if (by === 'filament') {
    const own = filaments.map(number);
    return (p: Toolpath, i: number) =>
      p.feature[i] ? (own[p.tool[i]] ?? own[0] ?? 0x999999) : FEATURE_COLORS.Travel;
  }
  const { min, max } = scaleOf(path, by);
  const span = max - min || 1;
  if (by === 'time') {
    const perLayer = Array.from(path.layerSeconds, (s) => ramp((s - min) / span));
    let layer = 0;
    return (p: Toolpath, i: number) => {
      if (i < p.layerStart[layer]) layer = 0;
      while (i >= p.layerStart[layer + 1] && layer < perLayer.length - 1) layer++;
      return p.feature[i] ? perLayer[layer] : FEATURE_COLORS.Travel;
    };
  }
  const values = path[by];
  return (p: Toolpath, i: number) =>
    p.feature[i] ? ramp((values[i] - min) / span) : FEATURE_COLORS.Travel;
}
