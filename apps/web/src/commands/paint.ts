/** Paint on objects. A person uses the brush; for agents there are regions in words and numbers. */
import type { PaintLayer } from '@alpaca/formats';
import { z } from 'zod';
import { Canvas, type Dab, measure, nearest, paintFacets, surfaceAround } from '../paint/brush.ts';
import { type Coat, type Codes, coatOf, codesOf } from '../paint/coat.ts';
import { along, between, both, box, everywhere, type Region } from '../paint/regions.ts';
import { slotOf } from '../project/filaments.ts';
import { getMesh, itemBox, partOnPlate, sizeOf } from '../project/meshes.ts';
import { app, changeItems, commit, set } from '../project/store.ts';
import type { Item, Part } from '../project/types.ts';
import { command } from './registry.ts';
import { setFilament } from './settings.ts';
import { findItem, loaded, round, targets } from './shared.ts';

const LABELS: Record<PaintLayer, string> = {
  color: 'Paint',
  support: 'Paint supports',
  seam: 'Paint the seam',
  fuzzy: 'Paint fuzzy skin',
};

/** An object with new paint on some of its parts. */
const painted = (item: Item, coats: Map<string, Codes>, layer: PaintLayer): Item => ({
  ...item,
  parts: item.parts.map((part) => {
    const codes = coats.get(part.id);
    if (!codes) return part;
    const { [layer]: _, ...rest } = part.paint;
    return { ...part, paint: codes.length ? { ...rest, [layer]: codes } : rest };
  }),
});

/** Puts new paint on parts of an object: one step to undo. */
export function keepPaint(object: string, coats: Map<string, Codes>, layer: PaintLayer) {
  commit(
    LABELS[layer],
    changeItems(app().project, [object], (item) => painted(item, coats, layer)),
  );
}

/** An object that is all in one filament from a height up. */
export function paintedAbove(item: Item, height: number, filament: number): Item {
  const coats = new Map<string, Codes>();
  for (const part of item.parts) {
    if (part.type !== 'part') continue;
    const canvas = new Canvas(getMesh(part.mesh), partOnPlate(item, part));
    const state = filament === slotOf(item, part) + 1 ? 0 : filament;
    const dab: Dab = { region: between(height, Infinity), state, fine: 0.12 };
    const facets = canvas.between(height, Infinity);
    coats.set(part.id, codesOf(paintFacets(canvas, coatOf(part.paint.color), facets, dab)));
  }
  return painted(item, coats, 'color');
}

const point = z.array(z.number()).length(3);

const FACING = {
  up: [0, 0, 1],
  down: [0, 0, -1],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  front: [0, -1, 0],
  back: [0, 1, 0],
};

const where = {
  object: z.string().optional().describe('Id or name; leave out for the selected or only one'),
  part: z.string().optional().describe('Id of one part of the object'),
  facing: z
    .enum(['up', 'down', 'left', 'right', 'front', 'back'])
    .optional()
    .describe('Only surfaces that look this way; “front” is towards the viewer, y = 0'),
  facing_within: z
    .number()
    .min(0)
    .max(180)
    .default(45)
    .describe('How many degrees a surface may be turned away from `facing`'),
  from_height: z.number().optional().describe('Only above this height over the plate, in mm'),
  to_height: z.number().optional().describe('Only below this height over the plate, in mm'),
  box: z
    .object({ min: point, max: point })
    .optional()
    .describe('Only inside this box, [x, y, z] in mm on the plate'),
  surface_at: point
    .optional()
    .describe('Only the smooth surface that is nearest to this point [x, y, z], up to its edges'),
  edge_angle: z
    .number()
    .min(0)
    .max(180)
    .default(30)
    .describe('What counts as an edge for `surface_at`, in degrees'),
  line: z
    .object({ points: z.array(point).min(1).max(200), width: z.number().positive() })
    .optional()
    .describe('Only along this line, like a stroke with a ball of this width'),
};

type Where = z.output<z.ZodObject<typeof where>>;

/** Puts one state where all conditions meet. */
function paintWhere(
  item: Item,
  parts: Part[],
  layer: PaintLayer,
  state: (p: Part) => number,
  w: Where,
) {
  const canvases = new Map(
    parts.map((p) => [p, new Canvas(getMesh(p.mesh), partOnPlate(item, p))] as const),
  );
  let only: { part: Part; facets: number[] } | null = null;
  if (w.surface_at) {
    const at = parts.map((part) => ({ part, ...nearest(canvases.get(part)!, w.surface_at!) }));
    const { part, facet } = at.reduce((a, b) => (b.far < a.far ? b : a));
    only = { part, facets: surfaceAround(canvases.get(part)!, facet, w.edge_angle) };
  }
  const regions: Region[] = [];
  if (w.from_height !== undefined || w.to_height !== undefined)
    regions.push(between(w.from_height ?? -Infinity, w.to_height ?? Infinity));
  if (w.box) regions.push(box(w.box.min, w.box.max));
  if (w.line) regions.push(along(w.line.points, w.line.width / 2));
  const region = regions.reduce(both, everywhere);
  const least = Math.cos((w.facing_within * Math.PI) / 180) - 1e-6;
  const way = w.facing && FACING[w.facing];

  const coats = new Map<Part, Coat>();
  for (const [part, canvas] of canvases) {
    if (only && only.part !== part) continue;
    let facets = only?.facets ?? Array.from({ length: canvas.facets }, (_, i) => i);
    if (way)
      facets = facets.filter((f) => {
        const n = canvas.normal(f);
        return n[0] * way[0] + n[1] * way[1] + n[2] * way[2] >= least;
      });
    const dab: Dab = { region, state: state(part), fine: w.line ? 0.12 : 0.15 };
    coats.set(part, paintFacets(canvas, coatOf(part.paint[layer]), facets, dab));
  }
  const fresh = [...coats].filter(([part, coat]) => coat !== coatOf(part.paint[layer]));
  if (fresh.length)
    keepPaint(item.id, new Map(fresh.map(([p, coat]) => [p.id, codesOf(coat)])), layer);
  return { canvases, changed: fresh.length > 0 };
}

function solidParts(item: Item, part?: string): Part[] {
  const parts = item.parts.filter((p) => p.type === 'part' && (!part || p.id === part));
  if (!parts.length) throw new Error(`“${item.name}” has no part ${part ?? 'to paint on'}.`);
  return parts;
}

function oneItem(ref?: string): Item {
  if (ref) return findItem(ref);
  const items = targets(undefined);
  if (items.length > 1) throw new Error('Paint one object at a time.');
  return items[0];
}

/** How much of the surface each filament has, in mm². */
function shares(id: string) {
  const item = app().project.items.find((i) => i.id === id)!;
  const areas = new Map<number, number>();
  for (const p of solidParts(item)) {
    const canvas = new Canvas(getMesh(p.mesh), partOnPlate(item, p));
    for (const [state, area] of measure(canvas, coatOf(p.paint.color))) {
      const filament = state || slotOf(item, p) + 1;
      areas.set(filament, (areas.get(filament) ?? 0) + area);
    }
  }
  const all = [...areas.values()].reduce((a, b) => a + b, 0);
  return [...areas]
    .sort((a, b) => a[0] - b[0])
    .map(([filament, area]) => ({
      filament,
      mm2: round(area, 1),
      share: `${round((100 * area) / all, 1)} %`,
    }));
}

export const paintObject = command({
  name: 'paint_object',
  title: 'Paint an object',
  description:
    'Paints the surface of an object with another filament, for prints in several colours. The conditions narrow down where; all that are given must be met, and without any the whole object is painted. For example {"filament": 2, "facing": "up"} colours the top sides, {"filament": 2, "from_height": 10, "to_height": 12} a ring. Every layer with a second colour costs a filament change, which takes about 1.5 minutes and some waste, so colours that share few layers print much faster. Returns how much of the surface each filament has.',
  input: z.object({
    filament: z
      .number()
      .int()
      .min(0)
      .max(16)
      .describe('Number of the filament (set_filament adds one); 0 takes the paint off'),
    ...where,
  }),
  effect: 'modifies',
  run({ filament, ...w }) {
    const { project } = loaded();
    if (filament > project.filaments.length)
      throw new Error(
        `There ${project.filaments.length === 1 ? 'is 1 filament' : `are ${project.filaments.length} filaments`}. Add another one with set_filament first.`,
      );
    const item = oneItem(w.object);
    const own = (p: Part) => (filament === slotOf(item, p) + 1 ? 0 : filament);
    const { changed } = paintWhere(item, solidParts(item, w.part), 'color', own, w);
    return {
      object: item.name,
      ...(changed ? {} : { note: 'Nothing changed: no unpainted surface fits these conditions.' }),
      surface: shares(item.id),
    };
  },
});

export const clearPaint = command({
  name: 'clear_paint',
  title: 'Remove all paint',
  description: 'Takes all colour off an object again, so that it prints in its own filament.',
  input: z.object({ object: z.string().optional() }),
  effect: 'modifies',
  run({ object }) {
    const item = oneItem(object);
    const painted = item.parts.filter((p) => p.paint.color?.length);
    if (painted.length) keepPaint(item.id, new Map(painted.map((p) => [p.id, []])), 'color');
    return { object: item.name, cleared: painted.length > 0 };
  },
});

/** The size of the brush was chosen by hand and stays. */
let sized = false;
export function setBrush(change: Partial<ReturnType<typeof app>['paint']>) {
  if (change.radius) {
    sized = true;
    change = { ...change, radius: Math.min(30, Math.max(0.2, round(change.radius, 2))) };
  }
  set((s) => ({ paint: { ...s.paint, ...change } }));
}

export const startPainting = command({
  name: 'start_painting',
  title: 'Paint with the brush',
  description: 'Opens the brush for the selected object.',
  input: z.object({}),
  effect: 'none',
  agent: false,
  menu: {
    label: 'Paint colours',
    keys: 'p',
    when: () => app().selection.length === 1 || app().project.items.length === 1,
  },
  async run() {
    const item = oneItem();
    if (app().project.filaments.length < 2) await setFilament({ number: 2 });
    const { project, paint } = app();
    const own = slotOf(item, item.parts[0]) + 1;
    const free = project.filaments.map((_, i) => i + 1).filter((n) => n !== own);
    const radius = Math.min(
      6,
      Math.max(1, Math.round(Math.max(...sizeOf(itemBox(item))) / 16) / 2),
    );
    set({
      mode: 'prepare',
      tool: 'paint',
      selection: [item.id],
      paint: {
        ...paint,
        layer: 'color',
        state: free.includes(paint.state) ? paint.state : free[0],
        ...(sized ? {} : { radius }),
      },
    });
  },
});
