/** What the engine only does for Bambu Lab's printers, made up for on those of others. */
import type { Toolpath } from '@alpaca/formats';
import { isBambu } from '../settings/catalog.ts';
import { at } from '../settings/values.ts';
import type { Config } from './types.ts';

/**
 * Some printers count from a place beside the nozzle, by up to 32 mm. Their G-code makes up for it, so
 * its lines lie beside the model. This puts them back to where the plastic ends up.
 */
export function shiftByNozzle(path: Toolpath, config: Config) {
  if (isBambu(config.printer_model)) return;
  const [x, y] = (at(config.extruder_offset) ?? '').split('x').map(Number);
  if (!(x || y)) return;
  const p = path.positions;
  for (let i = 0; i < p.length; i += 3) {
    p[i] += x || 0;
    p[i + 1] += y || 0;
  }
}

/**
 * Seconds before the first layer, where the G-code doesn't say: the engine counts them as part of that
 * layer. Its paths alone would take less, by as much as the other layers show.
 */
export function guessPreparation(layers: ArrayLike<number>, paths: ArrayLike<number>): number {
  let [whole, drawn] = [0, 0];
  for (let i = 1; i < layers.length; i++) {
    whole += layers[i];
    drawn += paths[i];
  }
  const slower = whole > 0 && drawn > 0 ? whole / drawn : 1;
  return Math.max(0, (layers[0] ?? 0) - (paths[0] ?? 0) * slower);
}
