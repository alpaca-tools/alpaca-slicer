/** Whether a plate and a printer go together, and which spool prints what. */
import type { PrinterInfo, Spool, Status } from '@alpaca/local/types';
import { type Catalog, isBambu, type Printer } from '../settings/catalog.ts';

/** A filament that a plate prints with. */
export interface Need {
  /** Its number in the project, counted from 0. */
  slot: number;
  /** As printers call it: “PLA-S” is support material for PLA. */
  type: string;
  /** Bambu Lab's number of the filament, like “GFA00”. */
  id: string;
  color: string;
}

export const shortModel = (model: string) => model.replace(/^Bambu Lab /, '');

/** What keeps a printer from taking a plate, in words. Null when nothing does. */
export function obstacle(
  p: PrinterInfo,
  s: Status | null,
  plate: Pick<Printer, 'model' | 'nozzle'>,
): string | null {
  // These are all Bambu Lab's, also where the list doesn't say which.
  if (!isBambu(plate.model) || (p.model && p.model !== plate.model))
    return `sliced for the ${shortModel(plate.model)}`;
  const nozzle = s?.nozzle_mm ?? p.nozzle_mm;
  if (nozzle && nozzle !== Number(plate.nozzle))
    return `${nozzle} mm nozzle, sliced for ${plate.nozzle}`;
  if (s?.state === 'printing') return `printing, ${s.percent ?? 0} % done`;
  if (s?.state === 'paused') return 'a print is paused';
  return null;
}

/** How different two colours look, from 0 to about 765 (https://www.compuphase.com/cmetric.htm). */
export function difference(a: string, b: string): number {
  const channel = (c: string, i: number) => Number.parseInt(c.slice(i, i + 2), 16);
  const [r, g, b_] = [1, 3, 5].map((i) => channel(a, i) - channel(b, i));
  const red = (channel(a, 1) + channel(b, 1)) / 2;
  return Math.sqrt((2 + red / 256) * r * r + 4 * g * g + (2 + (255 - red) / 256) * b_ * b_);
}

/**
 * For each filament the loaded spool of the same material that comes closest in colour, and no spool
 * twice. Null where no such spool is left.
 */
export function spoolsFor(needs: Need[], spools: Spool[]): Array<Spool | null> {
  const pairs = needs.flatMap((need, i) =>
    spools
      .filter((spool) => spool.type === need.type)
      .map((spool) => ({
        i,
        spool,
        // Of two that look alike, the one that is exactly this product.
        far: difference(need.color, spool.color ?? '#FFFFFF') + (spool.id === need.id ? 0 : 30),
      })),
  );
  const found: Array<Spool | null> = needs.map(() => null);
  for (const { i, spool } of pairs.sort((a, b) => a.far - b.far))
    if (!found[i] && !found.includes(spool)) found[i] = spool;
  return found;
}

/** The preset for a spool that is loaded in a printer, or a general one for its material. */
export function presetFor(catalog: Catalog, printer: string, spool: Spool): string | null {
  const all = catalog.filaments(printer);
  const same = all.filter((f) => f.type === spool.type.replace(/-S$/, ''));
  return (
    (
      all.find((f) => spool.id && catalog.filamentId(f.id) === spool.id) ??
      same.find((f) => f.vendor === 'Generic') ??
      same[0] ??
      null
    )?.id ?? null
  );
}
