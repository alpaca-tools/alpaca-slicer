/** The plate for a view in the chat, which shows it without this page: everything on it, as text. */
import type { Mesh } from '@alpaca/formats';
import { z } from 'zod';
import { describeEvents } from '../commands/layers.ts';
import { describeResult, plateBy, plateNumber } from '../commands/print.ts';
import type { Command } from '../commands/registry.ts';
import { type Loaded, loaded, round } from '../commands/shared.ts';
import { limitsFor } from '../engine/heights.ts';
import { jobKey } from '../engine/job.ts';
import { liveSettled } from '../engine/live.ts';
import { isFresh } from '../engine/preview.ts';
import { duration, estimate } from '../engine/result.ts';
import { type Codes, coatOf, shapesOf } from '../paint/coat.ts';
import { FORMAT, type Grid, type PlateView, packMesh, packPath, snap } from '../plate/pack.ts';
import { inTurn } from '../project/events.ts';
import { bedFor, isOutside } from '../project/import.ts';
import { getMesh, itemBox, meshBox, newId, partOnPlate, sizeOf } from '../project/meshes.ts';
import { itemsOn } from '../project/store.ts';
import type { Item, Part } from '../project/types.ts';
import { configOf } from '../settings/edit.ts';
import { contrast, inkOn, shortFilament, visibleOn } from '../ui/use.ts';
import { bandsOf, colorOf, inksOf } from '../viewer/model.ts';

/** More triangles than that take too long on their way into the chat. */
const MANY = 400_000;
/** Corners are that exact, in mm on the plate. */
const FINE = 0.01;
/** So many points of the layers are enough, unless even coarse lines need more. */
const POINTS = 800_000;
/** Of so many objects the agent gets to know more than their number. */
const NAMED = 20;

/** Corners of triangles, and what is left of them on the grid. */
interface Surface {
  corners: Float32Array;
  snapped: Mesh;
}

const NOTHING: Mesh = { positions: new Float32Array(), indices: new Uint32Array() };

function joined(pieces: Float32Array[]): Float32Array {
  const all = new Float32Array(pieces.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of pieces) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/** A mesh with the paint that is on it. Both lie on the same grid, so that they fit each other. */
class Shape {
  readonly surface: Surface;
  readonly coats = new Map<Codes, Array<Surface & { state: number }>>();
  readonly size: number;
  private readonly id: string;
  grid: Grid;

  constructor(id: string) {
    const { positions, indices } = getMesh(id);
    const corners = new Float32Array(indices.length * 3);
    for (let i = 0; i < corners.length; i++)
      corners[i] = positions[indices[Math.floor(i / 3)] * 3 + (i % 3)];
    this.id = id;
    this.size = Math.max(...sizeOf(meshBox(id)));
    this.grid = { min: meshBox(id).min, step: this.size };
    this.surface = { corners, snapped: NOTHING };
  }

  paint(codes: Codes) {
    if (this.coats.has(codes)) return;
    const pieces = new Map<number, Float32Array[]>();
    for (const block of coatOf(codes))
      for (const [state, corners] of block ? shapesOf(getMesh(this.id), block) : [])
        pieces.set(state, [...(pieces.get(state) ?? []), corners]);
    this.coats.set(
      codes,
      [...pieces].map(([state, of]) => ({ state, corners: joined(of), snapped: NOTHING })),
    );
  }

  private get surfaces(): Surface[] {
    return [this.surface, ...[...this.coats.values()].flat()];
  }

  get triangles(): number {
    return this.surfaces.reduce((n, s) => n + s.snapped.indices.length / 3, 0);
  }

  fit(step: number) {
    this.grid = { ...this.grid, step: Math.max(step, this.size / 65535) };
    for (const s of this.surfaces) s.snapped = snap(s.corners, this.grid);
  }
}

/** Makes the largest ones coarser until all of them together aren't too many. */
function thinOut(shapes: Shape[]) {
  const all = () => shapes.reduce((n, s) => n + s.triangles, 0);
  while (all() > MANY) {
    const largest = shapes.reduce((a, b) => (b.triangles > a.triangles ? b : a));
    // Nobody would know it any more.
    if (largest.grid.step > largest.size / 40) return;
    largest.fit(Math.max(largest.grid.step * 1.5, largest.size / 1500));
  }
}

const solid = (part: Part) => part.type === 'part';

/** By how much a placement makes things larger. */
const growth = (m: number[]) =>
  Math.max(...[0, 4, 8].map((c) => Math.hypot(m[c], m[c + 1], m[c + 2])));

/** What stands on the plate. Holes and areas inside of objects don't show from the outside. */
function bodiesOn(s: Loaded, items: Item[], plate: string): Pick<PlateView, 'meshes' | 'bodies'> {
  const { project, schema, catalog } = s;
  const config = configOf(schema, catalog, project);
  const bed = bedFor(catalog, project.printer);
  const bands = bandsOf(project, plate, schema, catalog);
  const inks = inksOf(project, 'color');
  const shapes = new Map<string, Shape>();
  /** How exact each one has to be, by the largest of its copies. */
  const steps = new Map<Shape, number>();
  const parts = items.flatMap((item) => item.parts.filter(solid).map((part) => ({ item, part })));
  for (const { item, part } of parts) {
    const shape = shapes.get(part.mesh) ?? new Shape(part.mesh);
    shapes.set(part.mesh, shape);
    if (part.paint.color) shape.paint(part.paint.color);
    const step = FINE / growth(partOnPlate(item, part));
    steps.set(shape, Math.min(step, steps.get(shape) ?? Infinity));
  }
  for (const [shape, step] of steps) shape.fit(step);
  thinOut([...shapes.values()]);

  const meshes: PlateView['meshes'] = [];
  const known = new Map<Surface, number>();
  const pack = (surface: Surface, grid: Grid) => {
    const number = known.get(surface) ?? meshes.push(packMesh(surface.snapped, grid)) - 1;
    known.set(surface, number);
    return number;
  };
  const bodies = parts.map(({ item, part }): PlateView['bodies'][number] => {
    const { surface, coats, grid } = shapes.get(part.mesh)!;
    const { first, even } = limitsFor({ ...config, ...item.settings });
    const paint = part.paint.color && coats.get(part.paint.color);
    return {
      mesh: pack(surface, grid),
      matrix: partOnPlate(item, part).map((v) => round(v, 6)),
      color: colorOf(project, item, part) + bands,
      ...(!item.printable ? { look: 'skipped' } : isOutside(item, bed) ? { look: 'outside' } : {}),
      ...(project.adaptive === undefined && !item.layerHeights ? { layers: [first, even] } : {}),
      ...(paint?.length
        ? { paint: paint.map((c) => ({ mesh: pack(c, grid), color: inks(c.state) })) }
        : {}),
    };
  });
  return { meshes, bodies };
}

/** As the app does it, which takes its colours from the first filament. */
function accentOf(color: string): PlateView['accent'] {
  const [light, dark] = [
    ['#e6e4f0', '#1f1a38'],
    ['#1b1730', '#f1eefb'],
  ].map(([back, ink]) => {
    const button = contrast(color, back) < 1.9 ? ink : color;
    return { thread: visibleOn(color, back, ink), button, onButton: inkOn(button) };
  });
  const both = (key: keyof typeof light) => `light-dark(${light[key]}, ${dark[key]})`;
  return { thread: both('thread'), button: both('button'), onButton: both('onButton') };
}

/** The exact layers, a little coarser when there are very many. */
function layersOf({ results }: Loaded, plate: string): PlateView['path'] {
  const { toolpath } = results[plate].exact!;
  const [fine, coarse] = [0.02, 0.06];
  const path = packPath(toolpath, fine);
  return path.count > POINTS ? packPath(toolpath, coarse) : path;
}

function numbersOf(s: Loaded, plate: string): Pick<PlateView, 'result' | 'estimate'> {
  const key = jobKey(s.project, plate);
  const result = s.results[plate];
  if (result?.key === key) return { result: describeResult(result) };
  const live = s.live[plate];
  if (live?.counted !== key) return {};
  const config = configOf(s.schema, s.catalog, s.project);
  const guess = estimate(live, config, s.project.printer.preset, plate);
  if (!guess) return {};
  const { seconds, grams, without } = guess;
  return { estimate: { time: duration(seconds), grams: round(grams), without } };
}

/** What the agent gets to know of it, in a few words. */
function inWords(items: Item[], view: PlateView) {
  const { plate, plates, name, result, estimate: guess } = view;
  return {
    plate,
    ...(plates > 1 ? { of_plates: plates } : {}),
    project: name,
    objects: items.slice(0, NAMED).map((item) => ({
      name: item.name,
      size_mm: sizeOf(itemBox(item)).map((v) => round(v)),
      ...(item.printable ? {} : { printable: false }),
    })),
    ...(items.length > NAMED ? { more_objects: items.length - NAMED } : {}),
    sliced: !!result?.ok,
    ...(result?.ok
      ? {
          print_time: result.print_time,
          filament_g: result.filament_g,
          layers: result.layers,
          ...('warnings' in result ? { warnings: result.warnings } : {}),
          ...('hanging' in result ? { hanging: result.hanging } : {}),
        }
      : result
        ? { error: result.error }
        : guess
          ? { estimate: { print_time: guess.time, filament_g: guess.grams } }
          : {}),
  };
}

export const viewPlate: Command = {
  name: 'view_plate',
  title: 'Show the plate in the chat',
  description: 'Packs what is on a plate, and its layers, for a view of its own.',
  input: z.object({ plate: plateNumber }).strict(),
  effect: 'none',
  untrusted: true,
  async run({ plate: wanted }) {
    await liveSettled();
    const s = loaded();
    const { project, schema, catalog } = s;
    const { plate, number } = plateBy(wanted);
    const items = itemsOn(project, plate.id).filter((i) => i.parts.some(solid));
    if (!items.length)
      throw new Error(`There is nothing on plate ${number} yet. Open a model first.`);
    const { width, depth, height } = bedFor(catalog, project.printer);
    const config = configOf(schema, catalog, project);
    const view: PlateView = {
      version: FORMAT,
      plate: number,
      plates: project.plates.length,
      name: project.name,
      accent: accentOf(project.filaments[0]?.color ?? '#ff6a3d'),
      bed: { width, depth, height, type: project.bedType },
      filaments: project.filaments.map((f) => ({ color: f.color, name: shortFilament(f.preset) })),
      ...bodiesOn(s, items, plate.id),
      ...(isFresh(plate.id) ? { path: layersOf(s, plate.id) } : {}),
      ...numbersOf(s, plate.id),
      ...(catalog.isBambu(project.printer.preset) ? {} : { studio: false }),
      pauses: inTurn(config)
        ? []
        : describeEvents(plate.id)
            .filter((e) => e.action === 'pause')
            .map((e) => `${e.height_mm} mm`),
    };
    return { data: JSON.stringify(view), said: inWords(items, view), state: stateOf(plate.id) };
  },
};

/** Two pages may count their meshes alike. */
const page = newId('page');
const stateOf = (plate: string) => page + jobKey(loaded().project, plate);

export const plateState: Command = {
  name: 'plate_state',
  title: 'Look whether a plate has changed',
  description: 'Returns the same as long as the plate gives the same print.',
  input: z.object({ plate: plateNumber }).strict(),
  effect: 'none',
  run: ({ plate }) => ({ state: stateOf(plateBy(plate).plate.id) }),
};
