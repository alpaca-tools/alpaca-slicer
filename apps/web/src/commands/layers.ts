/** What a plate does at a certain layer: go on with another filament, or pause. */
import type { PlateGcode } from '@alpaca/formats';
import { z } from 'zod';
import { liveSettled } from '../engine/live.ts';
import { shownPreview } from '../engine/preview.ts';
import { eventsOn, obstacle, tidied } from '../project/events.ts';
import { app, changeItems, commit, itemsOn } from '../project/store.ts';
import { configOf } from '../settings/edit.ts';
import { paintedAbove } from './paint.ts';
import { command } from './registry.ts';
import { loaded, round } from './shared.ts';

/** The layer of a print, counted from 0, that an event belongs to; −1 when it is above the print. */
export const layerOfEvent = (tops: ArrayLike<number>, event: PlateGcode): number =>
  Array.prototype.findIndex.call(tops, (top) => top >= event.z - 1e-4);

/** The events of the shown plate in words. */
export function describeEvents(plate: string) {
  const events = eventsOn(app().project, plate);
  const tops = plate === app().plate ? shownPreview()?.z : undefined;
  return events.map((e) => {
    const layer = tops ? layerOfEvent(tops, e) : -1;
    return {
      ...(layer < 0
        ? { height_mm: round(e.z) }
        : { layer: layer + 1, height_mm: round(layer ? tops![layer - 1] : 0) }),
      action: e.type === 'tool_change' ? 'filament' : e.type,
      ...(e.type === 'tool_change' ? { filament: e.extruder } : {}),
    };
  });
}

export const setLayerEvent = command({
  name: 'set_layer_event',
  title: 'Pause or change the filament at a layer',
  description:
    'Makes the print on the shown plate go on with another filament from a height up to the top (`action` "filament"), or pause there so that magnets or nuts can be put in ("pause"). "none" takes both away at this layer. One filament change for a whole plate is by far the cheapest way to print in several colours, for example raised letters on a sign. When the objects already print in several filaments, everything above is painted instead, which looks the same. Returns all events of the plate.',
  input: z.object({
    layer: z.number().int().min(1).optional().describe('Before which layer; the lowest one is 1'),
    height_mm: z
      .number()
      .min(0)
      .optional()
      .describe('Or: before the layer that starts at this height over the plate'),
    action: z.enum(['filament', 'pause', 'none']),
    on: z.boolean().default(true).describe('False takes only the pause away'),
    filament: z
      .number()
      .int()
      .min(1)
      .max(16)
      .optional()
      .describe('Number of the filament to go on with (set_filament adds one)'),
  }),
  effect: 'modifies',
  async run({ layer, height_mm, action, on, filament }) {
    await liveSettled();
    const { project, plate, schema, catalog } = loaded();
    const tops = shownPreview()?.z;
    if (!tops?.length) throw new Error('There are no layers yet. Open a model first.');
    const bottom = (l: number) => (l ? tops[l - 1] : 0);
    let at = (layer ?? 0) - 1;
    if (layer === undefined) {
      if (height_mm === undefined) throw new Error('Say where: `layer` or `height_mm`.');
      at = Array.from(tops, (_, l) => bottom(l)).findIndex((b) => b >= height_mm - 0.02);
    }
    if (at < 0 || at >= tops.length)
      throw new Error(
        `The print has ${tops.length} layers and is ${round(tops[tops.length - 1])} mm high.`,
      );
    if (at === 0 && action !== 'none')
      throw new Error('Nothing can happen before the first layer. Choose the filament instead.');

    const { filaments } = project;
    if (action === 'filament' && !(filament && filament <= filaments.length))
      throw new Error(
        `Give the number of the filament to go on with, 1 to ${filaments.length}. set_filament adds another one.`,
      );
    const items = itemsOn(project, plate).filter((i) => i.printable);
    const type = action === 'pause' ? 'pause' : 'tool_change';
    const why = action !== 'none' && obstacle(items, type, configOf(schema, catalog, project));
    if (why === 'in turn')
      throw new Error(
        'The objects are printed one after the other (print_sequence “by object”), so nothing can happen at a layer of all of them.',
      );
    if (why) {
      const ids = items.map((i) => i.id);
      commit(
        'Change filament',
        changeItems(project, ids, (i) => paintedAbove(i, bottom(at), filament!)),
      );
      return { painted: items.map((i) => i.name), events: describeEvents(plate) };
    }

    const here = (e: PlateGcode) => layerOfEvent(tops, e) === at;
    const kept = eventsOn(project, plate).filter(
      (e) => !here(e) || (action !== 'none' && e.type !== type),
    );
    if (action === 'pause' && on)
      kept.push({ z: round(tops[at], 4), type, extruder: 1, extra: '' });
    if (action === 'filament')
      kept.push({
        z: round(tops[at], 4),
        type,
        extruder: filament,
        color: filaments[filament! - 1].color,
      });
    const events = tidied(kept, items);
    commit(
      action === 'filament' ? 'Change filament' : action === 'pause' && on ? 'Pause' : 'No event',
      { ...project, plates: project.plates.map((p) => (p.id === plate ? { ...p, events } : p)) },
    );
    return { events: describeEvents(plate) };
  },
});
