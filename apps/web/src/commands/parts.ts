/** Parts of an object: areas with settings of their own, holes, and places with or without supports. */
import { invert, multiply, type PartType } from '@alpaca/formats';
import { z } from 'zod';
import { areasOf, carried, reshaped } from '../project/areas.ts';
import { slotOf } from '../project/filaments.ts';
import { frameOf, placedAt, reframed } from '../project/frame.ts';
import {
  addMesh,
  axisAngle,
  dropped,
  itemBox,
  itemMatrix,
  meshBox,
  newId,
  partOnPlate,
  recentre,
  sizeOf,
} from '../project/meshes.ts';
import { SHAPES, type Shape, shapeMesh } from '../project/shapes.ts';
import { isSpot } from '../project/spots.ts';
import { app, changeItems, commit, set } from '../project/store.ts';
import type { Item, Part, Vec3 } from '../project/types.ts';
import { isEditable, mayOwn, parseSetting } from '../settings/edit.ts';
import { sizeInput } from './objects.ts';
import { heedMarks, supportNote } from './paint.ts';
import { command } from './registry.ts';
import { describeItem, describePart, findItem, findPart, loaded, targets } from './shared.ts';

const TYPES = ['modifier', 'negative', 'support_enforcer', 'support_blocker', 'part'] as const;

/** What a new part is called. */
const NAMES: Record<PartType, string> = {
  modifier: 'Area',
  negative: 'Hole',
  support_enforcer: 'Supports',
  support_blocker: 'No supports',
  part: 'Piece',
};

const typeInput = z
  .enum(TYPES)
  .describe(
    '“modifier”: an area with settings of its own; “negative”: a hole; “support_enforcer”: supports wherever something hangs over in it; “support_blocker”: no supports in it; “part”: more material',
  );
export const point = z.tuple([z.number(), z.number(), z.number()]);
export const objectInput = z
  .string()
  .optional()
  .describe('Id or name of the object; leave out for the selected or only one');

export const oneItem = (ref?: string): Item => {
  const items = targets(ref ? [ref] : undefined);
  if (items.length > 1) throw new Error('Select one object, or say which one.');
  return items[0];
};

/** The selected part, for commands that need one. */
function chosen(): string {
  const { part } = app();
  if (!part) throw new Error('Say which part.');
  return part;
}

/** The state with a part chosen: a strong spot has a tool of its own. */
export const picked = (part: Part) => ({
  part: part.id,
  tool: isSpot(part) ? ('strengthen' as const) : null,
});

export const isPrinted = (type: PartType) => type === 'part' || type === 'modifier';

/** `numbered`: the first one has a number too. */
export function freeName(item: Item, name: string, numbered = false): string {
  const taken = new Set(item.parts.map((p) => p.name));
  if (!numbered && !taken.has(name)) return name;
  let n = numbered ? 1 : 2;
  while (taken.has(`${name} ${n}`)) n++;
  return `${name} ${n}`;
}

const neat = (v: number) => Math.max(0.2, Math.round(v * 10) / 10);
/** In whole millimetres, unless that is too coarse. */
const whole = (v: number) => (v < 3 ? neat(v) : Math.round(v));

/** Where a new part goes when nobody says so: somewhere it can be seen and does something. */
function usual(item: Item, type: PartType): { shape: Shape; size: Vec3; center: Vec3 } {
  const box = itemBox(item);
  const [w, d, h] = sizeOf(box);
  const [x, y, z] = box.min.map((v, i) => (v + box.max[i]) / 2);
  const small = Math.min(w, d);
  switch (type) {
    case 'modifier':
      return { shape: 'box', size: [neat(w + 2), neat(d + 2), whole(h / 3)], center: [x, y, z] };
    case 'negative': {
      const round = whole(Math.min(small / 3, 20));
      return { shape: 'cylinder', size: [round, round, neat(h + 2)], center: [x, y, z] };
    }
    case 'part': {
      const side = whole(Math.min(small / 2, 20));
      return { shape: 'box', size: [side, side, side], center: [x, y, box.max[2] + side / 2] };
    }
    default: {
      const size: Vec3 = [whole(w / 2), whole(d / 2), whole(h / 2)];
      return { shape: 'box', size, center: [x, y, box.min[2] + size[2] / 2] };
    }
  }
}

/** Settings as the engine spells them, if a part may have them. */
function ownSettings(input: Record<string, string | number | boolean>): Record<string, string> {
  const { schema } = loaded();
  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => {
      const def = schema.options[key];
      if (!isEditable(key, def))
        throw new Error(`There is no setting “${key}”. Use find_settings.`);
      if (!mayOwn(def, true)) throw new Error(`A part can’t have a “${key}” of its own.`);
      return [key, parseSetting(schema, key, value)];
    }),
  );
}

/** An object whose solid parts have changed: its origin is its middle again, and it stands on the bed. */
const settled = (item: Item): Item => dropped(recentre(item));

/** Puts the changed parts into their object. `solid`: what is printed changes its shape or place. */
export function keep(
  label: string,
  item: Item,
  parts: Part[],
  { solid = false, supports = false, merge = '' } = {},
): Item {
  if (!parts.some((p) => p.type === 'part'))
    throw new Error(`“${item.name}” needs at least one part that is printed.`);
  const project = changeItems(app().project, [item.id], (i) =>
    solid ? settled({ ...i, parts }) : { ...i, parts },
  );
  // Without supports a place for them would do nothing.
  commit(label, supports ? heedMarks(project, item.id, 'support') : project, merge);
  return findItem(item.id);
}

/** The part after a change, and what else there is to know about it. */
export function report(item: Item, id: string) {
  const part = findPart(item, id);
  const note = part.type.startsWith('support_') && supportNote(item);
  return { object: item.name, part: describePart(item, part), ...(note ? { note } : {}) };
}

export const addPart = command({
  name: 'add_part',
  title: 'Add an area',
  description:
    'Adds a simple body to an object that changes how it prints there: an area with other settings (“modifier”), a hole (“negative”), a place with or without supports, or more material. Examples: {"type": "modifier", "size_mm": [30, 30, 10], "center_mm": [128, 128, 5], "settings": {"sparse_infill_density": "80%"}} fills the lowest 10 mm there more; {"type": "negative", "shape": "cylinder", "size_mm": [5, 5, 40]} drills a hole through the middle. Positions are in mm on the plate; get_project tells where objects are. Without size and centre it gets a useful default. Returns the part with its id. For a place that has to be stronger, strengthen is simpler.',
  input: z.object({
    object: objectInput,
    type: typeInput,
    shape: z.enum(SHAPES).optional().describe('A box when left out, for holes a cylinder'),
    size_mm: sizeInput.optional(),
    center_mm: point.optional().describe('The middle of the body [x, y, z] on the plate'),
    name: z.string().min(1).optional(),
    settings: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
      .optional()
      .describe('Its own settings, for example {"wall_loops": 4}'),
    filament: z.number().int().min(1).optional().describe('Prints this area in that filament'),
  }),
  effect: 'modifies',
  run({ object, type, shape, size_mm, center_mm, name, settings, filament }) {
    const { project } = loaded();
    const item = oneItem(object);
    if ((settings || filament) && !isPrinted(type))
      throw new Error('Only a “modifier” or a “part” has settings and a filament.');
    if (filament && filament > project.filaments.length)
      throw new Error(`There are ${project.filaments.length} filaments.`);
    const plain = usual(item, type);
    const size = size_mm ?? plain.size;
    const part: Part = {
      id: newId('t'),
      name: freeName(item, name ?? NAMES[type]),
      type,
      mesh: addMesh(shapeMesh(shape ?? plain.shape, size)),
      matrix: placedAt(item, center_mm ?? plain.center),
      settings: {
        ...ownSettings(settings ?? {}),
        ...(filament ? { extruder: String(filament) } : {}),
      },
      paint: {},
    };
    const now = keep(`Add ${part.name.toLowerCase()}`, item, [...item.parts, part], {
      solid: type === 'part',
      supports: type === 'support_enforcer',
    });
    set({ mode: 'prepare', tool: null, selection: [item.id], part: part.id, plate: item.plate });
    return report(now, part.id);
  },
});

export const changePart = command({
  name: 'change_part',
  title: 'Change a part',
  description:
    'Moves, resizes, turns or renames a part of an object, or makes another kind of it, for example a hole out of a solid part. Leave out what stays. A solid part takes along the areas and holes that are in it. Its settings are changed with change_settings (`object` and `part`), its filament with assign_filament.',
  input: z.object({
    object: objectInput,
    part: z.string().describe('Id or name of the part, from get_project'),
    type: typeInput.optional(),
    name: z.string().min(1).optional(),
    shape: z.enum(SHAPES).optional().describe('Another body of the same size'),
    size_mm: sizeInput.optional(),
    center_mm: point.optional().describe('New middle [x, y, z] on the plate'),
    by_mm: point.optional().describe('Distance to move [x, y, z]'),
    rotate: z
      .object({ axis: z.enum(['x', 'y', 'z']), degrees: z.number() })
      .optional()
      .describe('Turn it around its own middle'),
  }),
  effect: 'modifies',
  run({ object, part: ref, type, name, shape, size_mm, center_mm, by_mm, rotate }) {
    if (center_mm && by_mm) throw new Error('Give either center_mm or by_mm.');
    const item = oneItem(object);
    const old = findPart(item, ref);
    let part = old;
    if (shape) {
      const { min, max } = meshBox(part.mesh);
      const middle = min.map((v, i) => (v + max[i]) / 2);
      const body = shapeMesh(shape, min.map((v, i) => max[i] - v) as Vec3);
      const matrix = multiply(part.matrix, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...middle, 1]);
      part = { ...part, mesh: addMesh(body), matrix, paint: {} };
    }
    const { center } = frameOf(item, part);
    const from = part.matrix;
    part = reframed(item, part, {
      size: size_mm,
      center: center_mm ?? (by_mm && (center.map((v, i) => v + by_mm[i]) as Vec3)),
      turn:
        rotate &&
        axisAngle(
          [Number(rotate.axis === 'x'), Number(rotate.axis === 'y'), Number(rotate.axis === 'z')],
          rotate.degrees,
        ),
    });
    if (type && type !== part.type)
      part = {
        ...part,
        type,
        // An area called “Area” that becomes a hole is no area any more.
        name: new RegExp(`^${NAMES[part.type]}( \\d+)?$`).test(part.name)
          ? freeName(item, NAMES[type])
          : part.name,
        settings: isPrinted(type) ? part.settings : {},
      };
    if (name) part = { ...part, name };
    const now = keep(
      'Change part',
      item,
      carried(item, old, from, part.matrix).map((p) => (p === old ? part : p)),
      {
        solid: old.type === 'part' || part.type === 'part',
        supports: type === 'support_enforcer',
      },
    );
    const along = from === part.matrix ? [] : areasOf(item, old);
    return {
      ...report(now, part.id),
      ...(along.length ? { went_along: along.map((p) => p.name) } : {}),
    };
  },
});

/** For dragging: sets where a part is directly. */
export const placePart = command({
  name: 'place_part',
  title: 'Place a part',
  description: 'Sets the middle, size and turn of a part directly.',
  input: z.object({
    object: z.string(),
    part: z.string(),
    center: point.optional(),
    size: point.optional(),
    turn: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
    merge: z.string().default(''),
  }),
  effect: 'modifies',
  agent: false,
  run({ object, part: id, center, size, turn, merge }) {
    const item = findItem(object);
    const part = findPart(item, id);
    keep(
      turn ? 'Turn part' : size ? 'Resize part' : 'Move part',
      item,
      reshaped(item, part, { center, size, turn }),
      { solid: part.type === 'part', merge },
    );
  },
});

export const deletePart = command({
  name: 'delete_part',
  title: 'Delete a part',
  description: 'Removes a part from an object, for example an area made with add_part.',
  input: z.object({
    object: objectInput,
    part: z.string().optional().describe('Id or name; leave out for the selected one'),
  }),
  effect: 'modifies',
  menu: { label: 'Delete the part', keys: 'backspace', when: () => !!app().part },
  run({ object, part: ref }) {
    const item = oneItem(object);
    const part = findPart(item, ref ?? chosen());
    keep(
      `Delete ${part.name.toLowerCase()}`,
      item,
      item.parts.filter((p) => p !== part),
      { solid: part.type === 'part' },
    );
    return { object: item.name, deleted: part.name };
  },
});

/** The same thing again beside it, for example for a row of holes. A body has its own areas again, too. */
export const copyPart = command({
  name: 'copy_part',
  title: 'Copy the part',
  description: 'Copies the selected part.',
  input: z.object({}),
  effect: 'modifies',
  agent: false,
  menu: { label: 'Copy the part', keys: 'mod+d', when: () => !!app().part },
  run() {
    const item = oneItem();
    const part = findPart(item, chosen());
    const { center, size } = frameOf(item, part);
    const room = itemBox(item).max[0] - center[0];
    const step = (size[0] + 2) * (room > size[0] ? 1 : -1);
    const there = reshaped(item, part, { center: [center[0] + step, center[1], center[2]] });
    const parts = [...item.parts];
    for (const old of [part, ...areasOf(item, part)]) {
      const name = freeName({ ...item, parts }, old.name.replace(/ \d+$/, ''), isSpot(old));
      parts.push({ ...there[item.parts.indexOf(old)], id: newId('t'), name });
    }
    keep('Copy part', item, parts, { solid: part.type === 'part' });
    set({ part: parts[item.parts.length].id });
  },
});

export const mergeObjects = command({
  name: 'merge_objects',
  title: 'Merge into one object',
  description:
    'Makes several objects the parts of one, where they are now, so that they move and print together: for a model whose colours come as separate files, or to put a body into another. Parts keep their filament and those of their settings that a part can have. split_object undoes it.',
  input: z.object({
    objects: z.array(z.string()).min(2).optional().describe('Leave out for the selected ones'),
    name: z.string().min(1).optional(),
  }),
  effect: 'modifies',
  menu: { label: 'Merge into one object', when: () => app().selection.length > 1 },
  run({ objects, name }) {
    const { schema, project } = loaded();
    const items = [...new Set(targets(objects))];
    if (items.length < 2) throw new Error('Select at least two objects to merge.');
    const [first] = items;
    if (items.some((i) => i.plate !== first.plate))
      throw new Error('Only objects on the same plate can be merged.');
    const into = invert(itemMatrix(first));
    const parts = items.flatMap((item) => {
      const own = Object.entries(item.settings).filter(([key]) => {
        const def = schema.options[key];
        return def && mayOwn(def, true);
      });
      return item.parts.map(
        (p): Part => ({
          ...p,
          name: item.parts.length === 1 ? item.name : p.name,
          matrix: multiply(into, partOnPlate(item, p)),
          settings: isPrinted(p.type)
            ? {
                ...(item === first ? {} : Object.fromEntries(own)),
                ...p.settings,
                // A modifier without a filament goes on taking that of what it lies in.
                ...(p.type === 'part' ? { extruder: String(slotOf(item, p) + 1) } : {}),
              }
            : {},
        }),
      );
    });
    const gone = new Set(items.slice(1).map((i) => i.id));
    const merged = recentre({ ...first, name: name ?? first.name, parts });
    commit('Merge', {
      ...project,
      items: project.items
        .filter((i) => !gone.has(i.id))
        .map((i) => (i.id === first.id ? merged : i)),
    });
    set({ selection: [first.id], part: null });
    return describeItem(merged);
  },
});

const startArea = (type: PartType, label: string) =>
  command({
    name: `start_${type}`,
    title: label,
    description: label,
    input: z.object({}),
    effect: 'modifies',
    agent: false,
    menu: {
      label,
      when: () => app().selection.length === 1 || app().project.items.length === 1,
    },
    run: () => addPart({ type }),
  });

export const startPart = {
  modifier: startArea('modifier', 'Other settings in one area'),
  negative: startArea('negative', 'Cut a hole'),
  support_enforcer: startArea('support_enforcer', 'Supports in one area'),
  support_blocker: startArea('support_blocker', 'No supports in one area'),
};
