import type { Mesh, ProjectFile } from '@alpaca/formats';
import { paintOn, splitBodies } from '@alpaca/formats';
import { z } from 'zod';
import { arrangeObjects, orientObject } from '../engine/client.ts';
import { jobObject, plateConfig } from '../engine/job.ts';
import { addItems, addModelFile, bedOf, placeFree, projectFrom } from '../project/import.ts';
import {
  addMesh,
  axisAngle,
  dropped,
  getMesh,
  itemBox,
  newId,
  quatFromRows,
  quatMultiply,
  rotationBetween,
  sizeOf,
} from '../project/meshes.ts';
import {
  app,
  changeItems,
  commit,
  emptyProject,
  itemsOn,
  notify,
  set,
  step,
} from '../project/store.ts';
import type { Item, Plate, Project, Vec3 } from '../project/types.ts';
import { command } from './registry.ts';
import { describeItem, loaded, names, objectsInput, targets } from './shared.ts';

const machine = () => {
  const { catalog, project } = loaded();
  return catalog.values('machine', project.printer.preset);
};
export const bed = () => bedOf(machine());

let parser: Worker | null = null;
let parseId = 0;
function parse(name: string, bytes: Uint8Array): Promise<ProjectFile> {
  parser ??= new Worker(new URL('../project/parse.worker.ts', import.meta.url), { type: 'module' });
  const id = ++parseId;
  const w = parser;
  return new Promise((resolve, reject) => {
    const answer = (e: MessageEvent<{ id: number; file?: ProjectFile; error?: string }>) => {
      if (e.data.id !== id) return;
      w.removeEventListener('message', answer);
      if (e.data.file) resolve(e.data.file);
      else reject(new Error(e.data.error));
    };
    w.addEventListener('message', answer);
    w.postMessage({ id, name, bytes }, [bytes.buffer as ArrayBuffer]);
  });
}

/** Selects what is new, and shows the plate it went to. */
function showAdded(items: Item[], select = true) {
  const { plate, project } = app();
  const there = items.some((i) => i.plate === plate) ? plate : items[0].plate;
  set({
    plate: there,
    part: null,
    mode: 'prepare',
    selection: select ? items.filter((i) => i.plate === there).map((i) => i.id) : [],
  });
  const away = items.filter((i) => i.plate !== plate);
  if (!away.length) return;
  const number = project.plates.findIndex((p) => p.id === away[0].plate) + 1;
  notify(`There was no room left, so ${names(away)} went to plate ${number}.`);
}

/** Opens files: a project replaces an empty project, models join the current one. */
export async function openBytes(
  files: Array<{ name: string; bytes: Uint8Array }>,
): Promise<Item[]> {
  const added: Item[] = [];
  for (const { name, bytes } of files) {
    const file = await parse(name, bytes);
    const s = loaded();
    const title = name.replace(/(\.gcode)?\.[^.]+$/, '');
    const { items, printer, process, filaments, bedType } = s.project;
    const fallback = { printer, process, filaments, bedType };
    if (file.settings && !items.length) {
      const { project, otherPrinter } = projectFrom(file, title, s.schema, s.catalog, fallback);
      commit('Open', project);
      set({
        selection: [],
        mode: 'prepare',
        layers: { from: 0, to: null },
        plate: project.plates[0].id,
      });
      added.push(...project.items);
      if (otherPrinter)
        notify(`This project was made for ${otherPrinter}. It is set up for your printer instead.`);
      continue;
    }
    const here = itemsOn(s.project, s.plate);
    const seated = addModelFile(s.project, file, s.plate, bed());
    commit('Open', { ...seated.project, name: s.project.name || title });
    showAdded(seated.added, here.length > 0);
    added.push(...seated.added);
  }
  return added;
}

export const openModel = command({
  name: 'open_model',
  title: 'Open model',
  description:
    'Opens a 3MF, STL or OBJ file from a web address and puts it on the plate. A 3MF project from Bambu Studio, OrcaSlicer or MakerWorld brings its plates and settings along when the project is empty. The address must allow downloads from other sites (CORS). Returns the new objects.',
  input: z.object({ url: z.url().describe('Address of the file') }),
  effect: 'modifies',
  untrusted: true,
  async run({ url }, { signal }) {
    let response: Response;
    try {
      response = await fetch(url, { signal });
    } catch {
      throw new Error(
        'That address can’t be read from here. Its server may not allow other sites to download from it; save the file and drop it on the page instead.',
      );
    }
    if (!response.ok) throw new Error(`The server answered with ${response.status}.`);
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'model.stl');
    const items = await openBytes([{ name, bytes: new Uint8Array(await response.arrayBuffer()) }]);
    return { objects: items.map(describeItem) };
  },
});

export const addModel = command({
  name: 'add_model',
  title: 'Add model from text',
  description:
    'Puts a model you wrote yourself on the plate, as OBJ or ASCII STL text in millimetres with Z up. Use it for custom geometry; for simple bodies use add_shape. The mesh must be closed, with faces listed counter-clockwise seen from outside.',
  input: z.object({
    name: z.string().min(1),
    format: z.enum(['obj', 'stl']),
    text: z.string().min(10).describe('The file content'),
  }),
  effect: 'modifies',
  async run({ name, format, text }) {
    const items = await openBytes([
      { name: `${name}.${format}`, bytes: new TextEncoder().encode(text) },
    ]);
    return { objects: items.map(describeItem) };
  },
});

export const SHAPES = ['box', 'cylinder', 'sphere', 'cone'] as const;

export function shapeMesh(shape: (typeof SHAPES)[number], [w, d, h]: Vec3): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  if (shape === 'box') {
    for (const z of [-0.5, 0.5])
      for (const [x, y] of [
        [-0.5, -0.5],
        [0.5, -0.5],
        [0.5, 0.5],
        [-0.5, 0.5],
      ])
        positions.push(x * w, y * d, z * h);
    // biome-ignore format: one side per line
    indices.push(
      0, 2, 1, 0, 3, 2,
      4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4,
      1, 2, 6, 1, 6, 5,
      2, 3, 7, 2, 7, 6,
      3, 0, 4, 3, 4, 7,
    );
  } else {
    const n = Math.max(48, Math.min(180, Math.round(Math.max(w, d) * 2)));
    const rings = shape === 'sphere' ? n >> 1 : 1;
    // Rings from bottom to top between two poles; a cone's upper ring is its tip.
    const profile: Array<[number, number]> =
      shape === 'sphere'
        ? Array.from({ length: rings - 1 }, (_, i) => {
            const a = -Math.PI / 2 + (Math.PI * (i + 1)) / rings;
            return [Math.cos(a) / 2, Math.sin(a) / 2];
          })
        : shape === 'cylinder'
          ? [
              [0.5, -0.5],
              [0.5, 0.5],
            ]
          : [[0.5, -0.5]];
    positions.push(0, 0, -h / 2);
    for (const [r, z] of profile)
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        positions.push(Math.cos(a) * r * w, Math.sin(a) * r * d, z * h);
      }
    positions.push(0, 0, h / 2);
    const top = positions.length / 3 - 1;
    const ring = (k: number, i: number) => 1 + k * n + (i % n);
    for (let i = 0; i < n; i++) {
      indices.push(0, ring(0, i + 1), ring(0, i));
      for (let k = 0; k + 1 < profile.length; k++) {
        const [a, b, c, e] = [ring(k, i), ring(k, i + 1), ring(k + 1, i + 1), ring(k + 1, i)];
        indices.push(a, b, c, a, c, e);
      }
      indices.push(ring(profile.length - 1, i), ring(profile.length - 1, i + 1), top);
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

const sizeInput = z
  .tuple([z.number().positive(), z.number().positive(), z.number().positive()])
  .describe('Width (X), depth (Y) and height (Z) in mm');

export const addShape = command({
  name: 'add_shape',
  title: 'Add shape',
  description:
    'Puts a box, cylinder, sphere or cone of the given size on the plate as a new object.',
  input: z.object({ shape: z.enum(SHAPES), size_mm: sizeInput.default([20, 20, 20]) }),
  effect: 'modifies',
  run({ shape, size_mm }) {
    const s = loaded();
    const name = shape[0].toUpperCase() + shape.slice(1);
    const item: Item = {
      id: newId(),
      name,
      plate: s.plate,
      parts: [
        {
          id: newId('t'),
          name,
          type: 'part',
          mesh: addMesh(shapeMesh(shape, size_mm)),
          matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          settings: {},
          paint: {},
        },
      ],
      position: [0, 0, size_mm[2] / 2],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      settings: {},
      printable: true,
    };
    const { project, added } = addItems(s.project, s.plate, [item], bed());
    commit(`Add ${shape}`, { ...project, name: s.project.name || name });
    showAdded(added);
    return describeItem(added[0]);
  },
});

export const selectObjects = command({
  name: 'select_objects',
  title: 'Select objects',
  description:
    'Selects objects, so that the user sees which ones are meant and the next commands apply to them. An empty list selects nothing.',
  input: z.object({ objects: z.array(z.string()) }),
  effect: 'none',
  run({ objects }) {
    const items = objects.length ? targets(objects) : [];
    set({
      selection: items.map((i) => i.id),
      part: null,
      ...(items[0] ? { plate: items[0].plate } : {}),
    });
    return { selected: items.map((i) => i.name) };
  },
});

export const selectAll = command({
  name: 'select_all',
  title: 'Select all',
  description: 'Selects every object on the shown plate.',
  input: z.object({}),
  effect: 'none',
  agent: false,
  menu: {
    label: 'Select all',
    keys: 'mod+a',
    when: () => itemsOn(app().project, app().plate).length > 1,
  },
  run() {
    set({ selection: itemsOn(app().project, app().plate).map((i) => i.id), part: null });
  },
});

/** Changes the objects and reports how they are afterwards. */
function transform(label: string, refs: string[] | undefined, fn: (i: Item) => Item, merge = '') {
  const items = targets(refs);
  const ids = items.map((i) => i.id);
  commit(label, changeItems(app().project, ids, fn), merge);
  const after = app().project.items.filter((i) => ids.includes(i.id));
  return { objects: after.map(describeItem), ...placement(after) };
}

/** Tells right away when something no longer fits on the bed. */
function placement(items: Item[]) {
  const b = bed();
  const outside = items.filter((i) => {
    const box = itemBox(i);
    return (
      box.min[0] < 0 ||
      box.min[1] < 0 ||
      box.max[0] > b.width ||
      box.max[1] > b.depth ||
      box.max[2] > b.height
    );
  });
  return outside.length
    ? {
        warning: `${names(outside)} is outside the ${b.width} × ${b.depth} × ${b.height} mm build space.`,
      }
    : {};
}

export const moveObjects = command({
  name: 'move_objects',
  title: 'Move',
  description:
    'Moves objects on the bed, in mm. X runs to the right, Y to the back; the bed’s front left corner is 0, 0. Give either the new centre or a distance. Objects stay on the bed.',
  input: z.object({
    objects: objectsInput,
    center_mm: z.tuple([z.number(), z.number()]).optional().describe('New centre [X, Y]'),
    by_mm: z.tuple([z.number(), z.number()]).optional().describe('Distance [X, Y]'),
  }),
  effect: 'modifies',
  run({ objects, center_mm, by_mm }) {
    if (!center_mm === !by_mm) throw new Error('Give either center_mm or by_mm.');
    const items = targets(objects);
    const boxes = items.map(itemBox);
    const mid = (i: 0 | 1) =>
      (Math.min(...boxes.map((b) => b.min[i])) + Math.max(...boxes.map((b) => b.max[i]))) / 2;
    const [dx, dy] = by_mm ?? [center_mm![0] - mid(0), center_mm![1] - mid(1)];
    return transform('Move', objects, (i) => ({
      ...i,
      position: [i.position[0] + dx, i.position[1] + dy, i.position[2]],
    }));
  },
});

export const rotateObjects = command({
  name: 'rotate_objects',
  title: 'Rotate',
  description:
    'Turns objects around their own centre by an angle, counter-clockwise seen against the axis, and sets them back on the bed. To put a flat side down use lay_flat instead.',
  input: z.object({
    objects: objectsInput,
    axis: z.enum(['x', 'y', 'z']),
    degrees: z.number(),
  }),
  effect: 'modifies',
  run({ objects, axis, degrees }) {
    const v: Vec3 = [Number(axis === 'x'), Number(axis === 'y'), Number(axis === 'z')];
    const q = axisAngle(v, degrees);
    return transform('Rotate', objects, (i) =>
      dropped({ ...i, rotation: quatMultiply(q, i.rotation) }),
    );
  },
});

export const scaleObjects = command({
  name: 'scale_objects',
  title: 'Scale',
  description:
    'Resizes objects, by a percentage of the size they have now, or to a size in mm along one axis. All axes keep their proportions unless `only_axis` is set.',
  input: z.object({
    objects: objectsInput,
    percent: z.number().positive().max(100_000).optional(),
    to_mm: z.object({ axis: z.enum(['x', 'y', 'z']), size: z.number().positive() }).optional(),
    only_axis: z.enum(['x', 'y', 'z']).optional().describe('Stretch along this axis of the object'),
  }),
  effect: 'modifies',
  run({ objects, percent, to_mm, only_axis }) {
    if ((percent === undefined) === (to_mm === undefined))
      throw new Error('Give either percent or to_mm.');
    return transform('Scale', objects, (i) => {
      const size = sizeOf(itemBox(i));
      const f = to_mm ? to_mm.size / size['xyz'.indexOf(to_mm.axis)] : percent! / 100;
      const only = only_axis ? 'xyz'.indexOf(only_axis) : -1;
      const scale = i.scale.map((s, k) => (only < 0 || only === k ? s * f : s)) as Vec3;
      return dropped({ ...i, scale });
    });
  },
});

export const mirrorObjects = command({
  name: 'mirror_objects',
  title: 'Mirror',
  description: 'Mirrors objects along an axis of the object.',
  input: z.object({ objects: objectsInput, axis: z.enum(['x', 'y', 'z']) }),
  effect: 'modifies',
  run({ objects, axis }) {
    const k = 'xyz'.indexOf(axis);
    return transform('Mirror', objects, (i) =>
      dropped({ ...i, scale: i.scale.map((s, n) => (n === k ? -s : s)) as Vec3 }),
    );
  },
});

/** For dragging and number fields: sets the placement directly. */
export const placeObject = command({
  name: 'place_object',
  title: 'Place object',
  description: 'Sets position, rotation and scale of one object directly.',
  input: z.object({
    id: z.string(),
    position: z.tuple([z.number(), z.number(), z.number()]).optional(),
    rotation: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
    scale: z.tuple([z.number(), z.number(), z.number()]).optional(),
    drop: z.boolean().default(true),
    merge: z.string().default(''),
  }),
  effect: 'modifies',
  agent: false,
  run({ id, position, rotation, scale, drop, merge }) {
    const label = scale ? 'Scale' : rotation ? 'Rotate' : 'Move';
    transform(
      label,
      [id],
      (i) => {
        const next = {
          ...i,
          position: position ?? i.position,
          rotation: rotation ?? i.rotation,
          scale: scale ?? i.scale,
        };
        return drop ? dropped(next) : next;
      },
      merge,
    );
  },
});

export const movePrimeTower = command({
  name: 'move_prime_tower',
  title: 'Move prime tower',
  description:
    'Puts the prime tower of the shown plate somewhere else. It is printed when a plate uses several filaments, and finds a free place by itself; if the given place is taken, the nearest free one is used.',
  input: z.object({
    x: z.number().describe('Left edge in mm'),
    y: z.number().describe('Front edge in mm'),
  }),
  effect: 'modifies',
  run({ x, y }) {
    const { project, plate, towers } = app();
    if (!towers[plate]) throw new Error('This plate prints no prime tower.');
    const tower: [number, number] = [x, y];
    commit('Move prime tower', {
      ...project,
      plates: project.plates.map((p) => (p.id === plate ? { ...p, tower } : p)),
    });
  },
});

const SIDES = {
  bottom: [0, 0, -1],
  top: [0, 0, 1],
  front: [0, -1, 0],
  back: [0, 1, 0],
  left: [-1, 0, 0],
  right: [1, 0, 0],
} satisfies Record<string, Vec3>;

export const layFlat = command({
  name: 'lay_flat',
  title: 'Lay flat',
  description:
    'Turns an object so that the given side lies on the bed. Name a side as it is now, or give the outward direction of a slanted face as a vector.',
  input: z.object({
    objects: objectsInput,
    side: z.enum(['top', 'bottom', 'front', 'back', 'left', 'right']).optional(),
    direction: z.tuple([z.number(), z.number(), z.number()]).optional(),
  }),
  effect: 'modifies',
  run({ objects, side, direction }) {
    const v = direction ?? (side && SIDES[side]);
    if (!v || !Math.hypot(...v)) throw new Error('Give a side or a direction.');
    const n = Math.hypot(...v);
    const q = rotationBetween([v[0] / n, v[1] / n, v[2] / n], [0, 0, -1]);
    return transform('Lay flat', objects, (i) =>
      dropped({ ...i, rotation: quatMultiply(q, i.rotation) }),
    );
  },
});

export const orientObjects = command({
  name: 'orient_objects',
  title: 'Auto-orient',
  description:
    'Turns objects into the position that prints best: little support, a large flat side on the bed. Uses OrcaSlicer’s auto-orient.',
  input: z.object({ objects: objectsInput }),
  effect: 'modifies',
  menu: { label: 'Auto-orient', keys: 'o', when: () => app().project.items.length > 0 },
  async run({ objects }) {
    const items = targets(objects);
    const turns = new Map<string, Item['rotation']>();
    for (const i of items) turns.set(i.id, quatFromRows(await orientObject(jobObject(i))));
    return transform(
      'Auto-orient',
      items.map((i) => i.id),
      (i) => dropped({ ...i, rotation: quatMultiply(turns.get(i.id)!, i.rotation) }),
    );
  },
});

export const arrange = command({
  name: 'arrange_objects',
  title: 'Arrange',
  description:
    'Spreads the objects of the shown plate, or of all plates, so that they fit without touching. Adds plates when one is not enough.',
  input: z.object({ all_plates: z.boolean().default(false) }),
  effect: 'modifies',
  menu: { label: 'Arrange', keys: 'a', when: () => itemsOn(app().project, app().plate).length > 0 },
  async run({ all_plates }) {
    const s = loaded();
    const { project } = s;
    const index = new Map(project.plates.map((p, i) => [p.id, i]));
    const items = project.items.filter((i) => all_plates || i.plate === s.plate);
    if (!items.length) throw new Error('There is nothing to arrange.');
    const config = plateConfig(project, s.plate, s.schema, s.catalog);
    const result = await arrangeObjects(config, items.map(jobObject), {
      mode: all_plates ? 'all' : 'plate',
      currentPlate: index.get(s.plate),
      plates: project.plates.map(() => ({ locked: false, seq: '', toolChanges: [], imexMode: '' })),
      items: items.map((i) => ({
        plate: index.get(i.plate),
        printable: i.printable,
        selected: true,
      })),
      settings: {
        distance: 0,
        enableRotation: false,
        alignToYAxis: false,
        allowMultiMaterials: true,
        avoidCaliRegion: true,
      },
      bbl: true,
    });
    const plates: Plate[] = [...project.plates];
    while (plates.length < result.plates) plates.push({ id: newId('p'), name: '', events: [] });
    const places = new Map(items.map((i, k) => [i.id, result.items[k]]));
    const next: Project = {
      ...project,
      plates,
      items: project.items.map((i) => {
        const r = places.get(i.id);
        if (!r?.moved) return i;
        const first = [...i.parts].sort(
          (a, b) => Number(b.type === 'part') - Number(a.type === 'part'),
        )[0];
        // The engine speaks of the first part's origin, which turns around the object's centre.
        const turned: Item = {
          ...i,
          rotation: quatMultiply(axisAngle([0, 0, 1], (r.dRot * 180) / Math.PI), i.rotation),
        };
        const o = jobObject(turned).parts.find((p) => p.mesh === getMesh(first.mesh))!.transform;
        return {
          ...turned,
          plate: plates[r.plate].id,
          position: [i.position[0] + r.x - o[12], i.position[1] + r.y - o[13], i.position[2]],
        };
      }),
    };
    commit('Arrange', next);
    return {
      plates: result.plates,
      unplaced: result.unplaced ?? [],
      warnings: result.warnings ?? [],
    };
  },
});

export const duplicateObjects = command({
  name: 'duplicate_objects',
  title: 'Duplicate',
  description: 'Makes copies of objects and puts them in free places on the plate.',
  input: z.object({ objects: objectsInput, copies: z.number().int().min(1).max(100).default(1) }),
  effect: 'modifies',
  menu: { label: 'Duplicate', keys: 'mod+d', when: () => app().selection.length > 0 },
  run({ objects, copies }) {
    const s = app();
    const made = Array.from({ length: copies }).flatMap(() =>
      targets(objects).map((i) => ({
        ...i,
        id: newId(),
        parts: i.parts.map((p) => ({ ...p, id: newId('t') })),
      })),
    );
    const { project, added } = addItems(s.project, made[0].plate, made, bed());
    commit('Duplicate', project);
    showAdded(added);
    return { objects: added.map(describeItem) };
  },
});

export const deleteObjects = command({
  name: 'delete_objects',
  title: 'Delete',
  description: 'Removes objects from the project. Can be undone.',
  input: z.object({ objects: objectsInput }),
  effect: 'modifies',
  menu: { label: 'Delete', keys: 'backspace', when: () => app().selection.length > 0 },
  run({ objects }) {
    const gone = targets(objects);
    const ids = new Set(gone.map((i) => i.id));
    const { project } = app();
    commit('Delete', { ...project, items: project.items.filter((i) => !ids.has(i.id)) });
    notify(`${names(gone)} deleted.`, { undo: true });
    return { deleted: gone.map((i) => i.name) };
  },
});

export const splitObject = command({
  name: 'split_object',
  title: 'Split',
  description:
    'Splits an object whose mesh consists of several separate bodies, either into objects of their own or into parts of the same object (to give them different filaments).',
  input: z.object({ objects: objectsInput, into: z.enum(['objects', 'parts']).default('objects') }),
  effect: 'modifies',
  menu: { label: 'Split into objects', when: () => app().selection.length === 1 },
  run({ objects, into }) {
    const [item] = targets(objects);
    const several = item.parts.filter((p) => p.type === 'part').length > 1;
    const pieces =
      into === 'objects' && several
        ? item.parts.map((p) => ({ ...p, id: newId('t') }))
        : item.parts.flatMap((p) => {
            const bodies = p.type === 'part' ? splitBodies(getMesh(p.mesh)) : [];
            if (bodies.length < 2) return [p];
            return bodies.map(({ mesh, facets }, k) => ({
              ...p,
              id: newId('t'),
              name: `${p.name} ${k + 1}`,
              mesh: addMesh(mesh),
              paint: paintOn(p.paint, facets),
            }));
          });
    if (pieces.length === item.parts.length && !(into === 'objects' && several))
      throw new Error(`“${item.name}” is a single body, so there is nothing to split.`);
    const { project } = app();
    const result: Item[] =
      into === 'parts'
        ? [{ ...item, parts: pieces }]
        : pieces
            .filter((p) => p.type === 'part')
            .map((p) => recentre({ ...item, id: newId(), name: p.name, parts: [p] }));
    commit('Split', {
      ...project,
      items: project.items.flatMap((i) => (i.id === item.id ? result : [i])),
    });
    set({ selection: result.map((i) => i.id), part: null });
    return { objects: result.map(describeItem) };
  },
});

/** Moves an object's origin to its middle without moving the object. */
export function recentre(item: Item): Item {
  const flat: Item = { ...item, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  const box = itemBox(flat);
  const c = box.min.map((v, i) => (v + box.max[i]) / 2) as Vec3;
  const [x, y, z] = item.rotation;
  const w = item.rotation[3];
  const v = c.map((q, i) => q * item.scale[i]);
  const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  const turned = [
    v[0] + w * t[0] + y * t[2] - z * t[1],
    v[1] + w * t[1] + z * t[0] - x * t[2],
    v[2] + w * t[2] + x * t[1] - y * t[0],
  ];
  return {
    ...item,
    parts: item.parts.map((p) => {
      const m = p.matrix.slice();
      m[12] -= c[0];
      m[13] -= c[1];
      m[14] -= c[2];
      return { ...p, matrix: m };
    }),
    position: item.position.map((p, i) => p + turned[i]) as Vec3,
  };
}

export const setPrintable = command({
  name: 'set_printable',
  title: 'Print or skip',
  description: 'Leaves objects out of the print without removing them, or takes them back in.',
  input: z.object({ objects: objectsInput, printable: z.boolean() }),
  effect: 'modifies',
  run({ objects, printable }) {
    return transform(printable ? 'Print' : 'Skip', objects, (i) => ({ ...i, printable }));
  },
});

export const showPlate = command({
  name: 'show_plate',
  title: 'Show plate',
  description:
    'Shows a plate by its number, starting at 1. A number one higher than the last adds a plate.',
  input: z.object({ number: z.number().int().min(1) }),
  effect: 'modifies',
  run({ number }) {
    const { project } = app();
    if (number === project.plates.length + 1) {
      const plate: Plate = { id: newId('p'), name: '', events: [] };
      commit('Add plate', { ...project, plates: [...project.plates, plate] });
      set({ plate: plate.id, selection: [] });
      return { plate: number, objects: [] };
    }
    const plate = project.plates[number - 1];
    if (!plate) throw new Error(`There are ${project.plates.length} plates.`);
    set({ plate: plate.id, selection: [] });
    return { plate: number, objects: itemsOn(project, plate.id).map(describeItem) };
  },
});

export const moveToPlate = command({
  name: 'move_to_plate',
  title: 'Move to plate',
  description:
    'Moves objects to another plate, given by its number. A number one higher than the last adds a plate.',
  input: z.object({ objects: objectsInput, number: z.number().int().min(1) }),
  effect: 'modifies',
  run({ objects, number }) {
    const items = targets(objects);
    const { project } = app();
    const plates = [...project.plates];
    if (number === plates.length + 1) plates.push({ id: newId('p'), name: '', events: [] });
    const plate = plates[number - 1];
    if (!plate) throw new Error(`There are ${project.plates.length} plates.`);
    const ids = new Set(items.map((i) => i.id));
    const moved = placeFree(
      items,
      itemsOn(project, plate.id).filter((i) => !ids.has(i.id)),
      bed(),
    );
    if (moved.includes(null)) throw new Error(`Plate ${number} has no room for ${names(items)}.`);
    const byId = new Map(moved.map((i) => [i!.id, { ...i!, plate: plate.id }]));
    commit('Move to plate', {
      ...project,
      plates,
      items: project.items.map((i) => byId.get(i.id) ?? i),
    });
    set({ plate: plate.id, selection: [...ids] });
    return { plate: number, objects: [...byId.values()].map(describeItem) };
  },
});

export const removePlate = command({
  name: 'remove_plate',
  title: 'Remove plate',
  description: 'Removes a plate, given by its number, with everything on it. Can be undone.',
  input: z.object({ number: z.number().int().min(1) }),
  effect: 'modifies',
  run({ number }) {
    const { project } = app();
    const plate = project.plates[number - 1];
    if (!plate) throw new Error(`There are ${project.plates.length} plates.`);
    if (project.plates.length === 1) throw new Error('The last plate can’t be removed.');
    commit('Remove plate', {
      ...project,
      plates: project.plates.filter((p) => p !== plate),
      items: project.items.filter((i) => i.plate !== plate.id),
    });
    notify(`Plate ${number} removed.`, { undo: true });
    return { plates: app().project.plates.length };
  },
});

export const newProject = command({
  name: 'new_project',
  title: 'New project',
  description: 'Clears all plates. Printer, filaments and settings stay. Can be undone.',
  input: z.object({}),
  effect: 'modifies',
  menu: { label: 'New project', when: () => app().project.items.length > 0 },
  run() {
    const { printer, process, filaments, bedType } = app().project;
    commit('New project', {
      ...emptyProject(),
      printer,
      process: { ...process, base: undefined },
      filaments,
      bedType,
    });
    set({ selection: [], mode: 'prepare' });
    notify('Project cleared.', { undo: true });
    return { ok: true };
  },
});

export const undo = command({
  name: 'undo',
  title: 'Undo',
  description: 'Takes back the last change to the project.',
  input: z.object({}),
  effect: 'modifies',
  menu: { label: 'Undo', keys: 'mod+z', when: () => app().past.length > 0 },
  run() {
    const label = step(true);
    if (label === null) throw new Error('There is nothing to undo.');
    return { undone: label };
  },
});

export const redo = command({
  name: 'redo',
  title: 'Redo',
  description: 'Brings back the change that was last undone.',
  input: z.object({}),
  effect: 'modifies',
  menu: { label: 'Redo', keys: 'mod+shift+z', when: () => app().future.length > 0 },
  run() {
    const label = step(false);
    if (label === null) throw new Error('There is nothing to redo.');
    return { redone: label };
  },
});
