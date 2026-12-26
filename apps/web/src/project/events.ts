/** What happens at certain layers of a plate: it goes on with another filament, or the printer pauses. */
import type { PlateGcode } from '@alpaca/formats';
import type { Config } from '../engine/types.ts';
import { at } from '../settings/values.ts';
import { filamentsIn } from './filaments.ts';
import type { Item, Project } from './types.ts';

/** Whether objects are printed one after the other. */
export const inTurn = (config: Config): boolean => at(config.print_sequence) === 'by object';

/**
 * Why nothing can happen at a layer; '' when it can. The engine drops such events without a word: objects
 * printed one after the other have no layer in common, and a plate only goes on with another filament as a
 * whole when it is printed with a single one.
 */
export function obstacle(items: Item[], type: PlateGcode['type'], config: Config) {
  if (inTurn(config)) return 'in turn';
  return type === 'tool_change' && filamentsIn(items, config).length > 1 ? 'several filaments' : '';
}

/** The events that come true, from the plate up. */
export const heeded = (events: PlateGcode[], items: Item[], config: Config): PlateGcode[] =>
  events.filter((e) => !obstacle(items, e.type, config)).sort((a, b) => a.z - b.z);

/** Leaves out changes to the filament that is on anyway. */
export function tidied(events: PlateGcode[], items: Item[]): PlateGcode[] {
  let on = filamentsIn(items)[0] ?? 1;
  return [...events]
    .sort((a, b) => a.z - b.z)
    .filter((e) => {
      if (e.type !== 'tool_change') return true;
      const stays = e.extruder === on;
      on = e.extruder ?? on;
      return !stays;
    });
}

export const eventsOn = (project: Project, plate: string): PlateGcode[] =>
  project.plates.find((p) => p.id === plate)?.events ?? [];

/** The filament for everything at a height, or 0 when it is the object's own. */
export const filamentAt = (changes: PlateGcode[], top: number): number =>
  changes.findLast((e) => e.type === 'tool_change' && e.z <= top + 1e-4)?.extruder ?? 0;
