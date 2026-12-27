/** What the view in the chat says about a plate, in the words of the app. */
import { FEATURES } from '@alpaca/formats';
import { FEATURE_COLORS, hex, SEAM_COLOR } from '../viewer/colors.ts';
import type { PlateView } from './pack.ts';
import type { Kinds } from './stage.ts';

const grams = (g: number) => (g < 9.95 ? g.toFixed(1) : Math.round(g).toString());

const listed = new Intl.ListFormat('en-GB', { type: 'conjunction' });

/** What the print takes, in pieces: every second one stands out. */
export function numbersOf({ result, estimate, pauses }: PlateView): string[] {
  const waits = pauses.length ? ` Pauses at ${listed.format(pauses)}.` : '';
  if (result?.ok) {
    const { filament_changes: changes } = result;
    const more = changes
      ? `, ${changes.time} and ${grams(changes.purged_g + changes.prime_tower_g)} g of it for ${
          changes.count === 1 ? 'one filament change' : `${changes.count} filament changes`
        }`
      : '';
    const taken = grams(result.filament_g);
    return ['Takes ', result.print_time, ' and ', `${taken} g`, `${more}.${waits}`];
  }
  if (result) return ['It can’t be sliced as it is.'];
  if (!estimate) return [`Not sliced yet.${waits}`];
  const { time, grams: g, without } = estimate;
  const but = without.length ? `, not counting ${listed.format(without)}` : '';
  return ['Takes about ', time, ' and ', `${grams(g)} g`, `${but}.${waits}`];
}

/** What to look after, in whole sentences. */
export function warningsOf({ result }: PlateView): string {
  if (!result) return '';
  if (!result.ok) return result.error;
  return [...(result.warnings ?? []), ...(result.hanging ?? [])].join(' ');
}

export interface Entry {
  /** The name of a kind of line, or the number of a filament. */
  key: string | number;
  name: string;
  color: string;
}

/** What the colours of the lines mean. */
export function legendOf(
  by: 'feature' | 'filament',
  kinds: Kinds,
  { filaments }: PlateView,
): Entry[] {
  if (by === 'filament')
    return [...kinds.tools]
      .sort((a, b) => a - b)
      .map((tool): Entry => {
        const { color, name } = filaments[tool] ?? { color: '#999999', name: 'Filament' };
        return { key: tool, name: `${tool + 1} ${name}`, color };
      });
  const lines = FEATURES.filter((_, i) => kinds.features.has(i));
  return [
    ...lines.map((name): Entry => ({ key: name, name, color: hex(FEATURE_COLORS[name]) })),
    { key: 'Seam', name: 'Seam', color: hex(SEAM_COLOR) },
  ];
}
