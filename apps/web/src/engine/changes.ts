/**
 * What changes of filament will cost, before the exact engine has counted. In prints with several
 * colours they often take longer than the printing itself, so a quick estimate has to know them.
 */
import { Canvas } from '../paint/brush.ts';
import { coatOf } from '../paint/coat.ts';
import { type Layers, layersOf } from '../paint/layers.ts';
import { getMesh, partOnPlate } from '../project/meshes.ts';
import type { Item, Part } from '../project/types.ts';
import { at, bool, list, num } from '../settings/values.ts';
import { idOf } from './job.ts';
import type { Config } from './types.ts';

export interface Changes {
  count: number;
  /** mm³ that are purged before each filament is clean. */
  purged: number[];
  /** Layers of the prime tower, which grows as high as there are changes, and mm³ of each filament in it. */
  tower: number;
  built: number[];
  /** Stands for the paint that they come from. */
  paint: string;
}

export const NONE: Changes = { count: 0, purged: [], tower: 0, built: [], paint: '' };

export const paintOf = (items: Item[]): string =>
  items.flatMap((i) => i.parts.map((p) => (p.paint.color ? idOf(p.paint.color) : 0))).join();

/** mm³ of the prime tower on a layer without a change, for the first one, and for each further one. */
const TOWER = { idle: 19, first: 45, more: 36 };

/** mm³ for a mm of filament, and the least that is purged if anything is; both as in OrcaSlicer. */
const PER_MM = 2.4;
const LEAST = 100;

/** `used` says for each layer which of the filaments it needs. */
export function countChanges(
  used: Uint8Array,
  tools: number,
  config: Config,
): Omit<Changes, 'paint'> {
  const matrix = list(config.flush_volumes_matrix).map(Number);
  const multiplier = num(config.flush_multiplier, 0, 1);
  // Some printers push out a piece of filament to check that it is loaded, which purges as well.
  const checked = num(config.grab_length) * PER_MM;
  const purge = (from: number, to: number) => {
    const wanted = (matrix[from * tools + to] || 0) * multiplier - checked;
    return wanted > 0 ? Math.max(LEAST, wanted) : 0;
  };
  const none = () => new Array<number>(tools).fill(0);
  const purged = none();
  const built = none();
  /** Layers of the tower since the last change; without another one it doesn't grow that high. */
  let idle = none();
  let [count, tower, last] = [0, 0, -1];
  for (let l = 0; l * tools < used.length; l++) {
    const here: number[] = [];
    for (let t = 0; t < tools; t++) if (used[l * tools + t] && t !== last) here.push(t);
    // A layer starts with the filament that the last one ended with, if it needs it.
    let on = 0;
    for (const t of here) {
      if (last >= 0) {
        purged[t] += purge(last, t);
        built[t] += on ? TOWER.more : TOWER.first;
        on++;
      }
      last = t;
    }
    if (on) {
      count += on;
      tower = l + 1;
      for (let t = 0; t < tools; t++) built[t] += idle[t];
      idle = none();
    } else if (last >= 0) idle[last] += TOWER.idle;
  }
  return { count, purged, tower, built };
}

/** Canvases are kept because they remember what they found out about the paint. */
const canvases = new WeakMap<object, Map<string, Canvas>>();
function canvasOf(item: Item, part: Part): Canvas {
  const mesh = getMesh(part.mesh);
  const known = canvases.get(mesh) ?? new Map<string, Canvas>();
  canvases.set(mesh, known);
  // Layers don't care where on the plate a part stands.
  const matrix = partOnPlate(item, part).with(12, 0).with(13, 0);
  const key = matrix.join();
  let canvas = known.get(key);
  if (!canvas) {
    if (known.size > 8) known.clear();
    canvas = new Canvas(mesh, matrix);
    known.set(key, canvas);
  }
  return canvas;
}

/** The last few, because what a canvas remembers belongs to one of them. */
const recent: Layers[] = [];
function layersFor(z: ArrayLike<number>, top: number, bottom: number, line: number): Layers {
  const same = (l: Layers) =>
    l.top === top &&
    l.bottom === bottom &&
    l.line === line &&
    l.z.length === z.length &&
    Array.prototype.every.call(l.z, (v, i) => v === z[i]);
  const i = recent.findIndex(same);
  const layers = i < 0 ? { z, top, bottom, line } : recent.splice(i, 1)[0];
  recent.unshift(layers);
  recent.length = Math.min(recent.length, 8);
  return layers;
}

export const isPainted = (item: Item): boolean =>
  item.parts.some((p) => p.type === 'part' && !!p.paint.color?.length);

/**
 * Which filaments an object needs on each layer. The live engine prints all of an object in its own
 * filament, so for painted ones this is read from the paint.
 */
export function markUsed(
  used: Uint8Array,
  tools: number,
  item: Item,
  z: ArrayLike<number>,
  config: Config,
) {
  const nozzle = num(config.nozzle_diameter) || 0.4;
  for (const part of item.parts) {
    if (part.type !== 'part') continue;
    const own = Math.max(1, Number(part.settings.extruder || item.settings.extruder || 1));
    const value = (key: string) => num(part.settings[key] ?? item.settings[key] ?? config[key]);
    const shells = (side: 'top' | 'bottom') =>
      value(`${side}_color_penetration_layers`) || value(`${side}_shell_layers`);
    const line = value('outer_wall_line_width') || value('line_width') || nozzle * 1.05;
    const layers = layersFor(z, shells('top'), shells('bottom'), line);
    for (const [state, marks] of layersOf(canvasOf(item, part), coatOf(part.paint.color), layers)) {
      const tool = Math.min(tools, state || own) - 1;
      for (let l = 0; l < marks.length; l++) if (marks[l]) used[l * tools + tool] = 1;
    }
  }
}

export interface Cost {
  /** Seconds for the changes, and for printing the prime tower. */
  change: number;
  tower: number;
  /** mm³ of each filament that are purged, and that go into the tower. */
  purged: number[];
  built: number[];
}

/** What a printer does around a change besides loading and unloading, in seconds. */
const AROUND = 20;
/** Seconds for a mm³ that is purged, when the printer purges with the lines of its own G-code. */
const PURGE = 0.125;
/** Seconds from one nozzle to the other, for printers that have two. */
const SWITCH = 18.5;
/** Seconds for a layer of the prime tower. */
const LAYER = 2.4;

/** Measured with OrcaSlicer on all Bambu printers; close enough until it has worked out the real numbers. */
export function costOf({ count, purged, tower, built }: Changes, config: Config): Cost {
  const used = purged.filter((v) => v > 0).length;
  const nozzles = list(config.nozzle_diameter).length || 1;
  // With two nozzles some filaments stay loaded, and only the others are really changed.
  const real = nozzles < 2 ? 1 : Math.max(0, used - nozzles) / Math.max(1, used - 1);
  const flushed = purged.map((v) => v * real);
  const slow = /flush_length_1\b/.test(at(config.change_filament_gcode) ?? '') ? PURGE : 0;
  const load = num(config.machine_load_filament_time) + num(config.machine_unload_filament_time);
  const hasTower = bool(config.enable_prime_tower);
  return {
    change:
      count * real * (load + AROUND) +
      flushed.reduce((a, b) => a + b, 0) * slow +
      count * (1 - real) * SWITCH,
    tower: hasTower ? tower * LAYER : 0,
    purged: flushed,
    built: hasTower ? built : [],
  };
}
