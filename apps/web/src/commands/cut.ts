/** Cutting objects in two, with connectors to put them together again. */
import { invert } from '@alpaca/formats';
import { z } from 'zod';
import { engineTool } from '../engine/client.ts';
import {
  boxOn,
  CONNECTOR_SHAPES,
  type Connectors,
  type CutAnswer,
  type CutPlan,
  cutRequest,
  type Halves,
  halvesOf,
} from '../project/cut.ts';
import { addItems, type Bed } from '../project/import.ts';
import { itemBox, sizeOf } from '../project/meshes.ts';
import {
  connectorsFor,
  isCut,
  type Place,
  type Plane,
  planeMatrix,
  type Section,
  sectionOf,
} from '../project/section.ts';
import { app, type Cut, commit, itemsOn, type State, set, useApp } from '../project/store.ts';
import type { Item, Project, Vec3 } from '../project/types.ts';
import { bed, showAdded } from './objects.ts';
import { command } from './registry.ts';
import { describeItem, loaded, round, targets } from './shared.ts';

const point = z.tuple([z.number(), z.number(), z.number()]);
const AXES: Record<'x' | 'y' | 'z', Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

/** Through the middle of the object, unless a place is given. */
export function planeFor(item: Item, normal: Vec3, through?: Vec3): Plane {
  const n = Math.hypot(...normal);
  if (!n) throw new Error('The normal of the plane needs a direction.');
  const { min, max } = itemBox(item);
  const middle = min.map((v, i) => (v + max[i]) / 2) as Vec3;
  return { point: through ?? middle, normal: normal.map((v) => v / n) as Vec3 };
}

/** From bed coordinates to places on the plane, straight along its normal. */
const placesOn = (plane: Plane, points: Vec3[]): Place[] => {
  const m = invert(planeMatrix(plane));
  return points.map(([x, y, z]) => [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
  ]);
};

export const cutObject = command({
  name: 'cut_object',
  title: 'Cut',
  description:
    'Cuts an object in two along a plane, for example because it is too large for the printer, or because each half prints better alone. The plane is level through the middle unless you say otherwise. Connectors help to put the halves together again: “pin”: loose pins that go into holes in both halves; “peg”: pegs on the lower half and holes in the upper one; “snap”: pegs that click into place. Without places of their own they are spread over the cut face in a fitting size. The lower half stays where it is, everything else goes to a free place. Returns the new objects.',
  input: z.object({
    object: z
      .string()
      .optional()
      .describe('Id or name of the object; leave out for the selected or only one'),
    axis: z
      .enum(['x', 'y', 'z'])
      .default('z')
      .describe(
        'What the plane is square to: z cuts level, x into left and right, y into front and back',
      ),
    at_mm: z
      .number()
      .optional()
      .describe(
        'Where on that axis, in bed coordinates; for z the height over the bed. Default: the middle',
      ),
    normal: point
      .optional()
      .describe('For a slanted plane, instead of axis: its direction, pointing to the upper half'),
    through_mm: point.optional().describe('A point on the slanted plane, in bed coordinates'),
    keep: z
      .enum(['both', 'above', 'below'])
      .default('both')
      .describe('“above” is the half that the plane looks to: top, right or back'),
    into: z
      .enum(['objects', 'parts'])
      .default('objects')
      .describe(
        '“parts” keeps the halves together as parts of one object, to print them in different filaments or with different settings',
      ),
    lay_on_cut: z
      .boolean()
      .default(false)
      .describe(
        'Turns the halves so that they lie flat on the cut; a half with pegs has them on top',
      ),
    connectors: z
      .object({
        type: z.enum(['pin', 'peg', 'snap']),
        count: z.number().int().min(1).max(20).optional(),
        at_mm: z
          .array(point)
          .min(1)
          .max(50)
          .optional()
          .describe('Places on the cut, in bed coordinates'),
        size_mm: z.number().min(1).max(50).optional().describe('Width'),
        depth_mm: z.number().min(1).max(50).optional().describe('How deep they go into a half'),
        gap_mm: z.number().min(0).max(1).default(0.1).describe('Air on each side'),
        shape: z.enum(CONNECTOR_SHAPES).default('round').describe('Snaps are always round'),
      })
      .strict()
      .optional(),
  }),
  effect: 'modifies',
  async run({ object, axis, at_mm, normal, through_mm, keep, into, lay_on_cut, connectors }) {
    const items = targets(object ? [object] : undefined);
    if (items.length > 1) throw new Error('Select one object, or say which one.');
    const [item] = items;
    const together = into === 'parts';
    if (together && connectors) throw new Error('Connectors need two objects, not parts of one.');
    if (together && keep !== 'both') throw new Error('Only two halves can be parts of one object.');
    if (through_mm && !normal)
      throw new Error('through_mm needs a normal; with an axis use at_mm.');
    const plane = planeFor(item, normal ?? AXES[axis], through_mm);
    if (!normal && at_mm !== undefined) plane.point['xyz'.indexOf(axis)] = at_mm;
    const section = sectionOf(item, plane);
    if (!isCut(section)) {
      const { min, max } = boxOn(planeFor(item, plane.normal, [0, 0, 0]), item);
      throw new Error(
        `The plane doesn’t meet “${item.name}”, which reaches from ${round(min[2])} to ${round(max[2])} mm in that direction.`,
      );
    }
    let fitted: Connectors | null = null;
    if (connectors) {
      const { type, shape, count, size_mm, depth_mm, gap_mm, at_mm: points } = connectors;
      const fit = connectorsFor(section, {
        type,
        count,
        radius: size_mm && size_mm / 2,
        depth: depth_mm,
        places: points && placesOn(plane, points),
      });
      if (!fit)
        throw new Error(
          points
            ? 'None of these places has enough material around it for a connector of this size.'
            : 'The cut is too narrow for connectors. Cut somewhere else, or glue the halves.',
        );
      fitted = { ...fit, type, shape: type === 'snap' ? 'round' : shape, gap: gap_mm };
    }
    const plan: CutPlan = { plane, keep, together, lay: lay_on_cut, connectors: fitted };
    const { args, meshes } = cutRequest(item, plan);
    const answer = (await engineTool('cut', args, meshes)) as CutAnswer;
    if (!app().project.items.includes(item))
      throw new Error(`“${item.name}” was changed in the meantime. Try again.`);
    const { project, added } = seated(
      loaded().project,
      item,
      halvesOf(item, plan, section, answer),
      bed(),
    );
    commit('Cut', project);
    set({ tool: null });
    showAdded(added);
    return {
      objects: added.map(describeItem),
      ...(fitted
        ? {
            connectors: {
              count: fitted.places.length,
              size_mm: round(fitted.radius * 2),
              depth_mm: round(fitted.depth),
            },
          }
        : {}),
    };
  },
});

/** Puts the pieces in place of the object. The lower half stays where it is, if there is room. */
function seated(project: Project, item: Item, { halves, pins }: Halves, bed: Bed) {
  const stays = halves[halves.length - 1];
  const others = [...halves.slice(0, -1), ...(pins ? [pins] : [])];
  const beside = itemsOn(project, item.plate).filter((i) => i !== item);
  const box = itemBox(stays);
  const fits =
    box.min[0] >= -0.01 &&
    box.min[1] >= -0.01 &&
    box.max[0] <= bed.width + 0.01 &&
    box.max[1] <= bed.depth + 0.01 &&
    beside.map(itemBox).every((b) => {
      const apart = [0, 1].some((k) => box.max[k] < b.min[k] || box.min[k] > b.max[k]);
      // Objects that stood too close before may go on doing so.
      return apart || stays.rotation.every((v, i) => v === [0, 0, 0, 1][i]);
    });
  if (!others.length || fits) {
    const swapped = {
      ...project,
      items: project.items.map((i) => (i === item ? stays : i)),
    };
    const rest = addItems(swapped, item.plate, others, bed);
    return { project: rest.project, added: [stays, ...rest.added] };
  }
  const without = { ...project, items: project.items.filter((i) => i !== item) };
  return addItems(without, item.plate, [stays, ...others], bed);
}

// ---- setting up a cut with the mouse ----

const target = ({ tool, selection, project, plate }: State): Item | null =>
  tool === 'cut' && selection.length === 1
    ? (project.items.find((i) => i.id === selection[0] && i.plate === plate) ?? null)
    : null;

/** The object that someone is about to cut. */
export const cutting = (s = app()): Item | null => (s.mode === 'prepare' ? target(s) : null);

/** A plane is for one object as it stands. Once that is moved or changed, or another one selected, it is gone. */
useApp.subscribe((s, before) => {
  if (s.tool !== 'cut' || before.tool !== 'cut') return;
  const [now, old] = [target(s), target(before)];
  const stands = (['id', 'parts', 'position', 'rotation', 'scale'] as const).every(
    (k) => now?.[k] === old?.[k],
  );
  // Not at once, so that everyone hears of the changes in their order.
  if (!now || !stands) queueMicrotask(() => app().tool === 'cut' && set({ tool: null }));
});

export const setCut = (change: Partial<Cut>) => set((s) => ({ cut: { ...s.cut, ...change } }));

/** Where the plane may be: counted from the lower, left or front side, or from the middle if it leans. */
export function cutRange(item: Item, { plane, tilted }: Cut) {
  const middle = planeFor(item, plane.normal);
  const { min } = itemBox(item);
  const zero: Plane = tilted
    ? middle
    : { ...middle, point: middle.point.map((v, i) => (plane.normal[i] ? min[i] : v)) as Vec3 };
  const box = boxOn(zero, item);
  const at = plane.normal.reduce((sum, n, i) => sum + n * (plane.point[i] - zero.point[i]), 0);
  return { at, min: box.min[2], max: box.max[2] };
}

/** Moves the plane along its normal; it stays inside the object. */
export function moveCut(to: number) {
  const item = cutting();
  if (!item || !Number.isFinite(to)) return;
  const { cut } = app();
  const { at, min, max } = cutRange(item, cut);
  const edge = Math.min(0.1, (max - min) / 4);
  const by = Math.max(min + edge, Math.min(max - edge, to)) - at;
  const { point, normal } = cut.plane;
  if (by) setCut({ plane: { point: point.map((v, i) => v + normal[i] * by) as Vec3, normal } });
}

/** Turns the plane. Connectors that someone placed belong to the old one. */
export function turnCut(normal: Vec3, tilted: boolean) {
  const item = cutting();
  if (!item) return;
  const { plane } = app().cut;
  const same = normal.every((v, i) => Math.abs(v - plane.normal[i]) < 1e-9);
  setCut({
    tilted,
    ...(same
      ? {}
      : { places: null, plane: planeFor(item, normal, tilted ? plane.point : undefined) }),
  });
}

let known: { item: Item; cut: Cut; section: Section; fitted: Connectors | null } | null = null;

/** The cut face, and the connectors that would be there. */
export function cutFace(item: Item, cut: Cut): { section: Section; fitted: Connectors | null } {
  if (known?.item === item && known.cut === cut) return known;
  const { plane, type, shape, size, depth, gap, places } = cut;
  const section =
    known?.item === item && known.cut.plane === plane ? known.section : sectionOf(item, plane);
  const fit =
    type && !cut.together
      ? connectorsFor(section, {
          type,
          radius: size ? size / 2 : undefined,
          depth: depth ?? undefined,
          places: places ?? undefined,
        })
      : null;
  const fitted = fit && { ...fit, type: type!, shape: type === 'snap' ? 'round' : shape, gap };
  known = { item, cut, section, fitted };
  return known;
}

/** Puts connectors where someone wants them. Says no when one of them doesn’t fit there. */
export function placeConnectors(places: Place[]): boolean {
  const item = cutting();
  if (!item) return false;
  const { cut } = app();
  if (!places.length) {
    setCut({ type: null, places: null, size: null });
    return true;
  }
  // From now on they keep their size, wherever they go.
  const radius = cutFace(item, cut).fitted?.radius;
  const next = { ...cut, places, size: cut.size ?? (radius ? radius * 2 : null) };
  if (cutFace(item, next).fitted?.places.length !== places.length) return false;
  set({ cut: next });
  return true;
}

export async function cutNow() {
  const item = cutting();
  if (!item) return;
  const { plane, keep, together, lay, type, shape, size, depth, gap, places } = app().cut;
  const m = planeMatrix(plane);
  const onBed = ([x, y]: Place) => [0, 1, 2].map((i) => m[i] * x + m[i + 4] * y + m[i + 12]);
  await cutObject({
    object: item.id,
    normal: plane.normal,
    through_mm: plane.point,
    keep: together ? 'both' : keep,
    into: together ? 'parts' : 'objects',
    lay_on_cut: lay && !together,
    connectors:
      type && !together
        ? {
            type,
            shape,
            gap_mm: gap,
            size_mm: size ?? undefined,
            depth_mm: depth ?? undefined,
            at_mm: places?.map(onBed) as Vec3[] | undefined,
          }
        : undefined,
  });
}

export const startCutting = command({
  name: 'start_cutting',
  title: 'Cut',
  description: 'Shows a plane through the selected object, to cut it in two.',
  input: z.object({}),
  effect: 'none',
  agent: false,
  menu: {
    label: 'Cut in two',
    keys: 'c',
    when: () => app().mode === 'prepare' && app().selection.length === 1 && !cutting(),
  },
  run() {
    const [item] = targets(undefined);
    const { width, depth, height } = bed();
    // Whoever cuts something that is too large wants it shorter on that side.
    const [w, d, h] = sizeOf(itemBox(item));
    const axis = h > height ? 'z' : w > width ? 'x' : d > depth ? 'y' : 'z';
    const plane = planeFor(item, AXES[axis]);
    set((s) => ({
      tool: 'cut',
      part: null,
      cut: { ...s.cut, plane, tilted: false, places: null },
    }));
  },
});
