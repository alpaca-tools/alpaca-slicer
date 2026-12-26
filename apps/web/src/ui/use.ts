/** What components need to know about the current print. */
import { act } from '../commands/registry.ts';
import { changeSettings, resetSettings } from '../commands/settings.ts';
import type { Schema } from '../engine/types.ts';
import { useApp } from '../project/store.ts';
import type { Catalog } from '../settings/catalog.ts';
import { configOf, type Where } from '../settings/edit.ts';
import { at } from '../settings/values.ts';

export function useSetup() {
  const schema = useApp((s) => s.schema) as Schema;
  const catalog = useApp((s) => s.catalog) as Catalog;
  const project = useApp((s) => s.project);
  const config = configOf(schema, catalog, project);
  return { schema, catalog, project, config, value: (key: string) => at(config[key]) ?? '' };
}

/** “PLA Basic” of “Bambu PLA Basic @BBL A1”. */
export const shortFilament = (name: string) =>
  name.replace(/ @.*$/, '').replace(/^(Bambu|Generic) /, '');

const place = (w?: Where) =>
  w?.kind === 'object'
    ? { object: w.object, part: w.part }
    : w?.kind === 'filament'
      ? { filament: (w.slot ?? 0) + 1 }
      : {};

export const change = (
  settings: Record<string, string | number | boolean>,
  where?: Where,
  merge = '',
) => act(changeSettings({ settings, merge, ...place(where) }));

export const reset = (keys: string[], where?: Where) =>
  act(resetSettings({ keys, ...place(where) }));

/** White as long as large letters read well on the colour, else dark. */
export function inkOn(hex: string): string {
  return contrast(hex, '#ffffff') >= 3 ? '#ffffff' : '#17142a';
}

export function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** The colour itself, or mixed with ink until it stands out from the background. */
export function visibleOn(hex: string, background: string, ink: string): string {
  const channel = (c: string, i: number) => Number.parseInt(c.slice(i, i + 2), 16);
  let out = hex;
  for (let t = 0.1; contrast(out, background) < 1.9 && t <= 1; t += 0.1)
    out = `#${[1, 3, 5]
      .map((i) =>
        Math.round(channel(hex, i) * (1 - t) + channel(ink, i) * t)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')}`;
  return out;
}
