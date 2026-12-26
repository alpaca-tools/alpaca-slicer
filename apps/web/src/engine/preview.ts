/**
 * What the layer view shows: the exact result once it is there, and until then what the live engine has.
 * Both are toolpaths; the live one comes in pieces of a few layers.
 */
import { FEATURES, type Toolpath, TRAVEL } from '@alpaca/formats';
import { app, type ColorBy, type State } from '../project/store.ts';
import { jobKey } from './job.ts';

export interface PathPiece {
  /** The first of its layers. */
  first: number;
  path: Toolpath;
}

export interface Preview {
  /** Top of each layer in mm. */
  z: ArrayLike<number>;
  pieces: readonly PathPiece[];
}

const whole = new WeakMap<Toolpath, Preview>();
export function previewOf(path: Toolpath): Preview {
  let p = whole.get(path);
  if (!p) {
    p = { z: path.layerZ, pieces: [{ first: 0, path }] };
    whole.set(path, p);
  }
  return p;
}

/** The result belongs to the project as it is now. */
export function isFresh(plate: string, s: State = app()): boolean {
  const r = s.results[plate];
  return !!r?.exact && r.key === jobKey(s.project, plate);
}

export function shownPreview(s: State = app()): Preview | null {
  const exact = s.results[s.plate]?.exact;
  const live = s.live[s.plate];
  if (exact && (!live || isFresh(s.plate, s))) return previewOf(exact.toolpath);
  return live?.preview ?? null;
}

interface Kinds {
  features: Set<number>;
  tools: Set<number>;
}

const kinds = new WeakMap<Toolpath, Kinds>();
/** Looked up once per path: a print has millions of moves, and the legend is drawn for every layer. */
export function kindsIn(preview: Preview): Kinds {
  const all: Kinds = { features: new Set(), tools: new Set() };
  for (const { path } of preview.pieces) {
    let found = kinds.get(path);
    if (!found) {
      found = { features: new Set(path.feature.subarray(path.layerStart[0])), tools: new Set() };
      for (let i = path.layerStart[0]; i < path.count; i++)
        if (path.feature[i] !== TRAVEL) found.tools.add(path.tool[i]);
      kinds.set(path, found);
    }
    for (const f of found.features) all.features.add(f);
    for (const t of found.tools) all.tools.add(t);
  }
  return all;
}

/** What the colours show: the filaments when there are several, else the kind of line. */
export const colorByOf = (s: State, preview: Preview): ColorBy =>
  s.peek ? 'height' : (s.colorBy ?? (kindsIn(preview).tools.size > 1 ? 'filament' : 'feature'));

/** Names of what is printed on one layer. */
export function printedOn(preview: Preview, layer: number): string[] {
  const found = new Set<string>();
  for (const { first, path } of preview.pieces) {
    const l = layer - first;
    if (l < 0 || l >= path.layerZ.length) continue;
    for (let i = path.layerStart[l]; i < path.layerStart[l + 1]; i++)
      if (path.feature[i] !== TRAVEL) found.add(FEATURES[path.feature[i]]);
  }
  return [...found];
}
