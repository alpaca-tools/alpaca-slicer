/** The user's own presets: a name for a set of changes to one of Orca's. Kept in this browser. */
import type { Config } from '../engine/types.ts';
import { inBrowser } from '../storage.ts';
import type { PresetKind } from './catalog.ts';

export interface SavedPreset {
  kind: PresetKind;
  name: string;
  parent: string;
  changes: Config;
}

const KEY = 'alpaca-presets';

export function savedPresets(kind?: PresetKind): SavedPreset[] {
  try {
    const all = JSON.parse(inBrowser.getItem(KEY) ?? '[]') as SavedPreset[];
    return kind ? all.filter((p) => p.kind === kind) : all;
  } catch {
    return [];
  }
}

const write = (all: SavedPreset[]) => inBrowser.setItem(KEY, JSON.stringify(all));

export function savePreset(preset: SavedPreset) {
  const others = savedPresets().filter((p) => p.kind !== preset.kind || p.name !== preset.name);
  write([...others, preset]);
}

export function forgetPreset(kind: PresetKind, name: string) {
  write(savedPresets().filter((p) => p.kind !== kind || p.name !== name));
}
