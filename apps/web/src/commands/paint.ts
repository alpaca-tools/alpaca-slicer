/** Paint on objects. A person uses the brush; for agents there are regions in words and numbers. */
import type { PaintLayer } from '@alpaca/formats';
import { z } from 'zod';
import { Canvas, type Dab, measure, nearest, paintFacets, surfaceAround } from '../paint/brush.ts';
import { type Coat, type Codes, coatOf, codesOf, statesOf } from '../paint/coat.ts';
import { along, between, both, box, everywhere, type Region } from '../paint/regions.ts';
import { slotOf } from '../project/filaments.ts';
import { getMesh, itemBox, partOnPlate, sizeOf } from '../project/meshes.ts';
import { app, changeItems, commit, type Paint, set } from '../project/store.ts';
import type { Item, Part, Project } from '../project/types.ts';
import { configOf, type Where, withSetting } from '../settings/edit.ts';
import { at } from '../settings/values.ts';
import { command } from './registry.ts';
import { setFilament } from './settings.ts';
import { findItem, findPart, loaded, round, targets } from './shared.ts';

const LABELS: Record<PaintLayer, string> = {
  color: 'Paint',
  support: 'Paint supports',
  seam: 'Paint the seam',
  fuzzy: 'Paint a rough surface',
};

/** What each state means where paint is a mark and no colour; 0 is no paint. */
const MARKS = {
  support: ['automatic', 'support', 'no_support'],
  seam: ['automatic', 'seam', 'no_seam'],
  fuzzy: ['smooth', 'rough'],
} as const;
type MarkLayer = keyof typeof MARKS;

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

/**
 * Marks for supports only count while supports are on, and marks for a rough surface only while that isn't
 * off. Both are then switched to “only where marked”, so that nothing else about the print changes.
 */
export function heedMarks(project: Project, object: string, layer: 'support' | 'fuzzy'): Project {
  const { schema, catalog } = loaded();
  const config = configOf(schema, catalog, project);
  const { settings } = project.items.find((i) => i.id === object)!;
  const value = (key: string) => settings[key] ?? at(config[key]) ?? '';
  const put = (key: string, to: string) => {
    // What the object decides for itself, it goes on deciding for itself.
    const where: Where = key in settings ? { kind: 'object', object } : { kind: 'process' };
    project = withSetting(schema, catalog, project, key, to, where);
  };
  if (layer === 'support' && value('enable_support') !== '1') {
    put('support_type', value('support_type').replace('(auto)', '(manual)'));
    put('enable_support', '1');
  }
  if (layer === 'fuzzy' && value('fuzzy_skin') === 'disabled_fuzzy') put('fuzzy_skin', 'none');
  return project;
}

/** Puts new paint on parts of an object: one step to undo. */
export function keepPaint(object: string, coats: Map<string, Codes>, layer: PaintLayer) {
  const project = changeItems(app().project, [object], (item) => painted(item, coats, layer));
  const wanted =
    (layer === 'support' || layer === 'fuzzy') &&
    [...coats.values()].some((codes) => statesOf(coatOf(codes)).includes(1));
  commit(LABELS[layer], wanted ? heedMarks(project, object, layer) : project);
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

type Place = z.output<z.ZodObject<typeof where>>;

/** Puts one state where all conditions meet. */
function paintWhere(
  item: Item,
  parts: Part[],
  layer: PaintLayer,
  state: (p: Part) => number,
  w: Place,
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

function solidParts(item: Item, ref?: string): Part[] {
  const only = ref && findPart(item, ref);
  const parts = item.parts.filter((p) => p.type === 'part' && (!only || p === only));
  if (!parts.length) throw new Error(`“${only ? only.name : item.name}” has nothing to paint on.`);
  return parts;
}

function oneItem(ref?: string): Item {
  if (ref) return findItem(ref);
  const items = targets(undefined);
  if (items.length > 1) throw new Error('Paint one object at a time.');
  return items[0];
}

/** How much of the surface is painted with what, in mm². */
function shares(id: string, layer: PaintLayer) {
  const item = app().project.items.find((i) => i.id === id)!;
  const areas = new Map<number, number>();
  for (const p of solidParts(item)) {
    const canvas = new Canvas(getMesh(p.mesh), partOnPlate(item, p));
    for (const [state, area] of measure(canvas, coatOf(p.paint[layer]))) {
      const which = state || (layer === 'color' ? slotOf(item, p) + 1 : 0);
      areas.set(which, (areas.get(which) ?? 0) + area);
    }
  }
  const all = [...areas.values()].reduce((a, b) => a + b, 0);
  return [...areas]
    .sort((a, b) => a[0] - b[0])
    .map(([state, area]) => ({
      ...(layer === 'color' ? { filament: state } : { mark: MARKS[layer][state] }),
      mm2: round(area, 1),
      share: `${round((100 * area) / all, 1)} %`,
    }));
}

export const paintObject = command({
  name: 'paint_object',
  title: 'Paint an object',
  description:
    'Paints the surface of an object with another filament, for prints in several colours. The conditions narrow down where; all that are given must be met, and without any the whole object is painted. For example {"filament": 2, "facing": "up"} colours the top sides, {"filament": 2, "from_height": 10, "to_height": 12} a ring. Every layer with a second colour costs a filament change, which takes about 1.5 minutes and some waste, so colours that share few layers print much faster. When all above a height gets the same colour, set_layer_event does it with a single change. Returns how much of the surface each filament has.',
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
        `The last filament is number ${project.filaments.length}. Add another one with set_filament first.`,
      );
    const item = oneItem(w.object);
    const own = (p: Part) => (filament === slotOf(item, p) + 1 ? 0 : filament);
    const { changed } = paintWhere(item, solidParts(item, w.part), 'color', own, w);
    return {
      object: item.name,
      ...(changed ? {} : { note: 'Nothing changed: no unpainted surface fits these conditions.' }),
      surface: shares(item.id, 'color'),
    };
  },
});

/** The commands for marks differ only in their words. */
function marking<L extends MarkLayer>(
  layer: L,
  about: { name: string; title: string; description: string },
  /** What else an agent should know about the print as it is now. */
  note: (item: Item) => string | null,
) {
  const marks = MARKS[layer] as readonly [string, ...string[]];
  return command({
    ...about,
    input: z.object({ mark: z.enum(marks), ...where }),
    effect: 'modifies',
    run({ mark, ...w }) {
      loaded();
      const item = oneItem(w.object);
      const { changed } = paintWhere(
        item,
        solidParts(item, w.part),
        layer,
        () => marks.indexOf(mark),
        w,
      );
      const hint = changed
        ? note(findItem(item.id))
        : 'Nothing changed: nothing fits these conditions.';
      return {
        object: item.name,
        surface: shares(item.id, layer),
        ...(hint ? { note: hint } : {}),
      };
    },
  });
}

const valueFor = (item: Item, key: string): string => {
  const { schema, catalog, project } = loaded();
  return item.settings[key] ?? at(configOf(schema, catalog, project)[key]) ?? '';
};

/** What someone who wants supports in certain places should know about this object. */
export const supportNote = (item: Item): string | null =>
  valueFor(item, 'enable_support') !== '1'
    ? 'Supports are off, so this has no effect until enable_support is on.'
    : valueFor(item, 'support_type').endsWith('(manual)')
      ? 'Supports are printed only where they are marked.'
      : null;

export const paintSupports = marking(
  'support',
  {
    name: 'paint_supports',
    title: 'Paint supports',
    description:
      'Marks where an object gets supports (“support”) or never gets any (“no_support”), whatever the automatic finds; “automatic” takes marks off. Conditions as in paint_object: {"mark": "no_support", "surface_at": [120, 80, 14]} keeps one surface clean, {"mark": "support", "facing": "down", "facing_within": 30, "from_height": 1} marks all steep overhangs. When supports are off, marking “support” switches them on for the marked places only. Look at the result with show_layers after slice.',
  },
  supportNote,
);

export const paintSeam = marking(
  'seam',
  {
    name: 'paint_seam',
    title: 'Paint the seam',
    description:
      'Marks where the seam goes, the line of small bumps where each outer wall starts and ends (“seam”), or where it must not be (“no_seam”); “automatic” takes marks off. A stroke up an edge or a side nobody sees works best, for example {"mark": "seam", "line": {"points": [[100, 120, 0], [100, 120, 40]], "width": 2}}, or {"mark": "seam", "facing": "back", "facing_within": 10}. Conditions as in paint_object.',
  },
  () => null,
);

export const paintRough = marking(
  'fuzzy',
  {
    name: 'paint_fuzzy_skin',
    title: 'Paint a rough surface',
    description:
      'Marks where outer walls get a rough, fuzzy surface (“rough”), good for grips and for hiding layer lines; “smooth” takes marks off. Conditions as in paint_object. How rough it gets is up to fuzzy_skin_thickness and fuzzy_skin_point_distance. Top and bottom surfaces always stay smooth.',
  },
  () => null,
);

const WHAT = { colour: 'color', supports: 'support', seam: 'seam', fuzzy_skin: 'fuzzy' } as const;

export const clearPaint = command({
  name: 'clear_paint',
  title: 'Remove all paint',
  description:
    'Takes all paint of one kind off an object: its colours, so that it prints in its own filament again, or the marks for supports, the seam or a rough surface.',
  input: z.object({
    object: z.string().optional(),
    what: z.enum(['colour', 'supports', 'seam', 'fuzzy_skin']).default('colour'),
  }),
  effect: 'modifies',
  run({ object, what }) {
    const item = oneItem(object);
    const layer = WHAT[what];
    const painted = item.parts.filter((p) => p.paint[layer]?.length);
    if (painted.length) keepPaint(item.id, new Map(painted.map((p) => [p.id, []])), layer);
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

/** The brushes that make sense for a layer of paint. */
export const brushesFor = (layer: PaintLayer): Array<Paint['brush']> =>
  layer === 'color'
    ? ['circle', 'sphere', 'fill', 'bucket', 'height']
    : layer === 'fuzzy'
      ? ['circle', 'sphere', 'fill', 'height']
      : layer === 'support'
        ? ['circle', 'sphere', 'fill']
        : ['circle', 'sphere'];

/** Opens the brush for the selected object. */
async function openBrush(layer: PaintLayer) {
  const item = oneItem();
  if (layer === 'color' && app().project.filaments.length < 2) await setFilament({ number: 2 });
  const { project, paint } = app();
  const own = slotOf(item, item.parts[0]) + 1;
  // Where supports come by themselves, most people want to keep some away.
  const auto =
    layer === 'support' &&
    valueFor(item, 'enable_support') === '1' &&
    valueFor(item, 'support_type').endsWith('(auto)');
  const free =
    layer === 'color'
      ? project.filaments.map((_, i) => i + 1).filter((n) => n !== own)
      : layer === 'fuzzy'
        ? [1]
        : auto
          ? [2, 1]
          : [1, 2];
  const size = Math.max(...sizeOf(itemBox(item)));
  const radius = Math.min(6, Math.max(1, Math.round(size / 16) / 2));
  set((s) => ({
    mode: 'prepare',
    tool: 'paint',
    selection: [item.id],
    part: null,
    paint: {
      ...paint,
      layer,
      brush: brushesFor(layer).includes(paint.brush) ? paint.brush : 'circle',
      state: layer === paint.layer && free.includes(paint.state) ? paint.state : free[0],
      ...(sized ? {} : { radius }),
    },
    // Whoever paints a seam wants to find it in the layers afterwards.
    ...(layer === 'seam' ? { hidden: s.hidden.filter((h) => h !== 'Seam') } : {}),
  }));
}

const brushFor = (name: string, layer: PaintLayer, label: string, keys?: string) =>
  command({
    name,
    title: label,
    description: 'Opens the brush for the selected object.',
    input: z.object({}),
    effect: 'none',
    agent: false,
    menu: {
      label,
      keys,
      when: () => app().selection.length === 1 || app().project.items.length === 1,
    },
    run: () => openBrush(layer),
  });

export const startPainting = {
  color: brushFor('start_painting', 'color', 'Paint colours', 'p'),
  support: brushFor('start_painting_supports', 'support', 'Paint supports', 'l'),
  seam: brushFor('start_painting_seam', 'seam', 'Paint the seam'),
  fuzzy: brushFor('start_painting_rough', 'fuzzy', 'Paint a rough surface'),
};
