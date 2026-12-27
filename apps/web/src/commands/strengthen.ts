/** Strong spots: someone points at where a print would break, and it is filled there. */
import { z } from 'zod';
import type { Config } from '../engine/types.ts';
import { frameOf, placedAt, reframed } from '../project/frame.ts';
import { addMesh, itemBox, newId } from '../project/meshes.ts';
import { shapeMesh } from '../project/shapes.ts';
import {
  acrossOf,
  distanceTo,
  filled,
  fillOf,
  isFull,
  isSpot,
  LEAST_FILL,
  middleBelow,
  type Place,
  spotsOf,
  usualSize,
} from '../project/spots.ts';
import { app, itemsOn, notify, set } from '../project/store.ts';
import type { Item, Part, Vec3 } from '../project/types.ts';
import { configOf } from '../settings/edit.ts';
import { num } from '../settings/values.ts';
import { freeName, keep, objectInput, oneItem, placePart, point, report } from './parts.ts';
import { act, command } from './registry.ts';
import { loaded, partCalled, round } from './shared.ts';

/** What counts in an object where nothing else is said. */
function configFor(item: Item): Config {
  const { schema, catalog, project } = loaded();
  return { ...configOf(schema, catalog, project), ...item.settings };
}

/** How much of an object is filled where nothing else is said, in per cent. */
export const restOf = (item: Item): number => num(configFor(item).sparse_infill_density);

/** The spot that a new one takes after: the chosen one, or else the last. */
function modelFor(item: Item): Part | undefined {
  const spots = spotsOf(item);
  return spots.find((p) => p.id === app().part) ?? spots.at(-1);
}

/** How large the next spot will be. */
export function nextSize(item: Item): number {
  const like = modelFor(item);
  return like ? acrossOf(item, like) : usualSize(item);
}

/** The same for one that is made at a place: around a hole it reaches as far again as the hole is wide. */
export const sizeAt = (item: Item, { hole = 0 }: Place): number =>
  Math.max(nextSize(item), Math.round(hole * 2));

/** The size of a spot that goes so far across, in the shape that it has. */
const sized = (item: Item, spot: Part, across: number): Vec3 =>
  frameOf(item, spot).size.map((v) => (v * across) / acrossOf(item, spot)) as Vec3;

export const strengthen = command({
  name: 'strengthen',
  title: 'Strengthen a spot',
  description:
    'Makes one place of an object stronger, for example where it would break or where a screw goes: everything within a ball around a point is filled. Holes in it stay open, and nothing of it shows on the outside. {"center_mm": [128, 120, 30], "size_mm": 20} makes a new spot; positions are in mm on the plate. Every spot turns and moves along with its object. It has a name (“Strong spot 2”) and an id: give it as `existing_spot` to move or change just that one, or to delete_part as `part` to remove it.',
  input: z.object({
    object: objectInput,
    existing_spot: z
      .string()
      .optional()
      .describe(
        'Id or name of a spot that is there already, to change it. Leave out for a new one',
      ),
    center_mm: point
      .optional()
      .describe(
        'The middle [x, y, z] of the ball: a point in the object, on its surface, or in a hole to strengthen what is around it',
      ),
    size_mm: z
      .number()
      .min(1)
      .max(1000)
      .optional()
      .describe(
        'How far it goes across, for a screw as far as it goes in. Left out, a new spot is as large as the chosen or the last one, and the first gets a size that suits the object',
      ),
    infill_percent: z
      .number()
      .min(LEAST_FILL)
      .max(100)
      .optional()
      .describe(
        'How much of it is filled. 100 makes it solid; 50 saves filament and time where a spot is large. Left out, a new spot takes it from the chosen or the last one, and the first is solid',
      ),
  }),
  effect: 'modifies',
  run({ object, existing_spot: spot, center_mm: center, size_mm, infill_percent: fill }) {
    const item = oneItem(object);
    const old = spot === undefined ? null : partCalled(item, spot);
    if (old === undefined) {
      const spots = item.parts.filter(isSpot).map((p) => `“${p.name}” (${p.id})`);
      throw new Error(
        `“${item.name}” has no spot “${spot}”. Leave \`existing_spot\` out to make a new one${spots.length ? `, or take one of these: ${spots.join(', ')}` : ''}.`,
      );
    }
    if (old && !isSpot(old))
      throw new Error(`“${old.name}” is no strong spot. Use change_part and change_settings.`);
    let part: Part;
    if (old) {
      part = reframed(item, old, {
        center,
        ...(size_mm ? { size: sized(item, old, size_mm) } : {}),
      });
      if (fill) part = { ...part, settings: filled(fill) };
    } else {
      if (!center) throw new Error('Say where: `center_mm` is a point in the object.');
      const size = size_mm ?? nextSize(item);
      const like = modelFor(item);
      part = {
        id: newId('t'),
        name: freeName(item, 'Strong spot', true),
        type: 'modifier',
        mesh: addMesh(shapeMesh('sphere', [size, size, size])),
        matrix: placedAt(item, center),
        settings: filled(fill ?? (like ? fillOf(like) : 100)),
        paint: {},
      };
    }
    // One in a hole may also be too small to reach what is around it.
    const middle = center ?? (size_mm ? frameOf(item, part).center : null);
    const far = middle ? distanceTo(item, middle) : 0;
    if (middle && far > acrossOf(item, part) / 2) {
      const { min, max } = itemBox(item);
      const text = (p: Vec3) => `[${p.map((v) => round(v, 1)).join(', ')}]`;
      throw new Error(
        `Nothing of “${item.name}” is in there: it is ${round(far, 1)} mm away from ${text(middle)}. It reaches from ${text(min)} to ${text(max)}.`,
      );
    }
    const now = keep(
      old ? 'Change a strong spot' : 'Strengthen a spot',
      item,
      old ? item.parts.map((p) => (p === old ? part : p)) : [...item.parts, part],
    );
    set({
      mode: 'prepare',
      tool: 'strengthen',
      selection: [item.id],
      part: part.id,
      plate: item.plate,
    });
    return {
      ...report(now, part.id),
      ...(restOf(item) >= fillOf(part)
        ? { note: `The rest of “${item.name}” is filled to ${restOf(item)} % as well.` }
        : {}),
    };
  },
});

/** A click on the surface, or into a hole. */
export function strengthenAt(item: Item, place: Place) {
  const size = sizeAt(item, place);
  const full = [place, place.wall].some((p) => p && isFull(p.thick, p.out, configFor(item)));
  act(
    strengthen({
      object: item.id,
      center_mm: middleBelow(place, size),
      ...(size > nextSize(item) ? { size_mm: size } : {}),
    }).then(() => {
      if (full) notify('It’s solid here already. Only more material would make it stronger.');
    }),
  );
}

/** Along the surface, for dragging. */
export function moveSpot(item: Item, spot: Part, place: Place, merge: string) {
  const center = middleBelow(place, acrossOf(item, spot));
  act(placePart({ object: item.id, part: spot.id, center, merge }));
}

export const resizeSpot = (item: Item, spot: Part, across: number) =>
  act(
    placePart({
      object: item.id,
      part: spot.id,
      size: sized(item, spot, across),
      merge: `size of ${spot.id}`,
    }),
  );

export const startStrengthening = command({
  name: 'start_strengthening',
  title: 'Strengthen',
  description: 'Lets someone click where an object has to be stronger.',
  input: z.object({}),
  effect: 'none',
  agent: false,
  menu: {
    label: 'Strengthen a spot',
    keys: 's',
    when: () => app().mode === 'prepare' && itemsOn(app().project, app().plate).length > 0,
  },
  run() {
    const { project, plate, selection } = app();
    const here = itemsOn(project, plate);
    const item = here.find((i) => selection.includes(i.id)) ?? here[0];
    if (item) set({ tool: 'strengthen', selection: [item.id], part: null });
  },
});
