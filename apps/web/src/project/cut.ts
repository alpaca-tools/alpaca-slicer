/** Cutting an object in two: what the engine is asked, and what becomes of its answer. */
import {
  type Box,
  boxOf,
  emptyBox,
  growBox,
  invert,
  type Mat4,
  type Mesh,
  multiply,
} from '@alpaca/formats';
import {
  addMesh,
  dropped,
  getMesh,
  matrixOf,
  newId,
  partOnPlate,
  recentre,
  rotationBetween,
} from './meshes.ts';
import {
  type ConnectorType,
  type Fit,
  type Plane,
  partAt,
  planeMatrix,
  type Section,
} from './section.ts';
import { ringMesh } from './shapes.ts';
import type { Item, Part, Quat, Vec3 } from './types.ts';

export const CONNECTOR_SHAPES = ['round', 'square', 'hexagon', 'triangle'] as const;
export type ConnectorShape = (typeof CONNECTOR_SHAPES)[number];
const CORNERS = { round: 48, square: 4, hexagon: 6, triangle: 3 };

export interface Connectors extends Fit {
  type: ConnectorType;
  shape: ConnectorShape;
  /** Air on each side of a connector. */
  gap: number;
}

export interface CutPlan {
  plane: Plane;
  keep: 'both' | 'above' | 'below';
  /** The halves stay together, as parts of one object. */
  together: boolean;
  /** Turns each half so that the cut lies on the bed, or is on top when something sticks out of it. */
  lay: boolean;
  connectors: Connectors | null;
}

interface Volume {
  name: string;
  type: Part['type'];
  transform: Mat4;
  connector: boolean;
  paint?: Part['paint'];
  mesh: number;
}

/** What the engine gives back. */
export interface CutAnswer {
  result: { objects: Array<{ instance: Mat4; volumes: Volume[] }> };
  meshes: Mesh[];
}

export interface Halves {
  /** One object, or both halves: first the upper one. */
  halves: Item[];
  /** All pins, standing side by side. */
  pins: Item | null;
}

const STILL: Quat = [0, 0, 0, 1];
const at = (x: number, y: number, z: number, scale: Vec3 = [1, 1, 1]): Mat4 =>
  matrixOf([x, y, z], STILL, scale);
/** Half a turn around x. */
const OVER: Mat4 = matrixOf([0, 0, 0], [1, 0, 0, 0], [1, 1, 1]);

/** From the bed's coordinates to those of the halves: around the middle of the old object. */
const homeOf = ({ position: [x, y, z] }: Item): Mat4 => at(-x, -y, -z);

/** The question for the engine's `cut`. Parts go by their number, so that they are known again. */
export function cutRequest(item: Item, { plane, together, connectors }: CutPlan) {
  const home = homeOf(item);
  const matrix = multiply(home, planeMatrix(plane));
  const snaps = connectors?.type === 'snap' ? connectors : null;
  const args = {
    name: item.name,
    offset: item.position,
    volumes: item.parts.map((p, i) => ({
      name: `${i}`,
      type: p.type,
      transform: multiply(home, partOnPlate(item, p)),
      paint: p.paint,
    })),
    cut: {
      mode: 'plane',
      matrix,
      keepAsParts: together,
      connectors: (snaps?.places ?? []).map(([x, y]) => ({
        pos: multiply(matrix, at(x, y, 0)).slice(12, 15),
        radius: snaps!.radius,
        height: snaps!.depth,
        type: 'snap',
        radiusTolerance: snaps!.gap,
        heightTolerance: snaps!.gap,
      })),
    },
  };
  return { args, meshes: item.parts.map((p) => getMesh(p.mesh)) };
}

/** From rings around a connector's axis: radius and height. Flat sides run along the plane's axes. */
function turned(shape: ConnectorShape, rings: Array<[number, number]>): Mesh {
  const n = CORNERS[shape];
  return ringMesh(rings, n, { first: shape === 'round' ? 0 : Math.PI / n });
}

/** Narrower at its ends, so that it finds its hole. Its middle is on the cut. */
function pinMesh({ shape, radius, depth }: Connectors): Mesh {
  const tip = radius / 5;
  return turned(shape, [
    [radius - tip, -depth],
    [radius, tip - depth],
    [radius, depth - tip],
    [radius - tip, depth],
  ]);
}

/** Begins inside the lower half, so that both are one body. */
function pegMesh({ shape, radius, depth }: Connectors): Mesh {
  const tip = radius / 5;
  return turned(shape, [
    [radius, -1],
    [radius, depth - tip],
    [radius - tip, depth],
  ]);
}

/** What a connector looks like where it sticks out of the cut, for the view. */
export const connectorMesh = (own: Connectors): Mesh =>
  own.type === 'pin' ? pinMesh(own) : pegMesh(own);

/** Wider at its mouth, where the first layers are squeezed a little when it lies on the bed. */
function holeMesh({ shape, radius, depth, gap }: Connectors): Mesh {
  // The air counts from side to side, not from corner to corner.
  const wide = radius + (shape === 'round' ? gap : gap / Math.cos(Math.PI / CORNERS[shape]));
  const lip = Math.min(0.4, radius / 5);
  return turned(shape, [
    [wide + lip, -1],
    [wide + lip, 0],
    [wide, lip],
    [wide, depth + gap + 0.2],
  ]);
}

/** What the halves are called, by the way that the plane looks. */
export function sidesOf({ normal }: Plane): { above: string; below: string } {
  const [x, y, z] = normal.map((v) => Math.abs(v) + 1e-6);
  const [way, high, low] =
    z >= x && z >= y
      ? [normal[2], 'top', 'bottom']
      : x >= y
        ? [normal[0], 'right', 'left']
        : [normal[1], 'back', 'front'];
  return way >= 0 ? { above: high, below: low } : { above: low, below: high };
}

/** The space that solid parts take up, seen from the plane. */
export function boxOn(plane: Plane, item: Item, parts = item.parts): Box {
  const back = invert(planeMatrix(plane));
  const box = emptyBox();
  for (const p of parts)
    if (p.type === 'part')
      growBox(box, getMesh(p.mesh).positions, multiply(back, partOnPlate(item, p)));
  return box;
}

/** On its middle and on the bed. Heights of layers are for the shape as it was. */
function settled({ layerHeights: _, ...item }: Item): Item {
  return dropped(recentre({ ...item, id: newId(), scale: [1, 1, 1] }));
}

export function halvesOf(
  item: Item,
  plan: CutPlan,
  section: Section,
  { result, meshes }: CutAnswer,
): Halves {
  const { plane, keep, together, lay, connectors } = plan;
  const home = homeOf(item);
  const onPlane = multiply(home, planeMatrix(plane));
  const fromPlane = invert(onPlane);
  const sides = sidesOf(plane);
  const own = connectors && connectors.type !== 'snap' ? connectors : null;

  const partOf = (instance: Mat4, v: Volume): Part => {
    const id = newId('t');
    const matrix = multiply(home, multiply(instance, v.transform));
    if (v.connector) {
      const name = v.type === 'negative' ? 'Hole' : 'Snap';
      const mesh = addMesh(meshes[v.mesh]);
      return { id, name, type: v.type, mesh, matrix, settings: {}, paint: {} };
    }
    const source = item.parts[Number.parseInt(v.name, 10)];
    const { min, max } = boxOn(plane, item, [source]);
    // What isn't cut stays as it was.
    if (source.type !== 'part' || min[2] > -1e-4 || max[2] < 1e-4)
      return { ...source, id, matrix: multiply(home, partOnPlate(item, source)) };
    const mesh = addMesh(meshes[v.mesh]);
    const above = boxOf(meshes[v.mesh], multiply(fromPlane, matrix)).min[2] > -1e-3;
    const name = together ? `${source.name} ${above ? sides.above : sides.below}` : source.name;
    // Where parts touch, the engine puts the paint of one on the other as well.
    const paint = Object.fromEntries(
      Object.entries(v.paint ?? {}).filter(([layer]) => source.paint[layer as keyof Part['paint']]),
    );
    return { ...source, id, name, matrix, mesh, paint };
  };
  const objects = result.objects.map((o) => o.volumes.map((v) => partOf(o.instance, v)));
  if (together) {
    const parts = objects.flat();
    const { layerHeights } = item;
    const whole = { ...settled({ ...item, parts, rotation: STILL }), id: item.id };
    return { halves: [layerHeights ? { ...whole, layerHeights } : whole], pins: null };
  }

  const extras = (above: boolean): Part[] => {
    if (!own) return [];
    const isHole = own.type === 'pin' || above;
    const mesh = addMesh(isHole ? holeMesh(own) : pegMesh(own));
    return own.places.map(([x, y], i): Part => {
      const spot = multiply(onPlane, at(x, y, 0));
      return {
        id: newId('t'),
        name: `${isHole ? 'Hole' : 'Peg'} ${i + 1}`,
        type: isHole ? 'negative' : 'part',
        mesh,
        matrix: isHole && !above ? multiply(spot, OVER) : spot,
        // A peg is printed like what it stands on.
        settings: isHole ? {} : (partAt(section, [x, y])?.settings ?? {}),
        paint: {},
      };
    });
  };
  const halves: Item[] = [];
  for (const parts of objects) {
    const solid = parts.filter((p) => p.type === 'part');
    // Only what belongs to the lower half reaches under the plane.
    const above = solid.every(
      (p) => boxOf(getMesh(p.mesh), multiply(fromPlane, p.matrix)).min[2] > -1e-3,
    );
    if (!solid.length || (keep !== 'both' && keep !== (above ? 'above' : 'below'))) continue;
    // The cut looks down in the upper half and up in the lower one.
    const face = plane.normal.map((v) => (above ? -v : v)) as Vec3;
    const free = above || !connectors || connectors.type === 'pin';
    halves.push(
      settled({
        ...item,
        name: `${item.name} ${above ? sides.above : sides.below}`,
        parts: [...parts, ...extras(above)],
        rotation: lay ? rotationBetween(face, [0, 0, free ? -1 : 1]) : STILL,
      }),
    );
  }
  return { halves, pins: own?.type === 'pin' ? pinsFor(item, own, section) : null };
}

/** In a row, in the filament of what the first one goes into. */
function pinsFor(item: Item, own: Connectors, section: Section): Item {
  const mesh = addMesh(pinMesh(own));
  const { extruder } = { ...item.settings, ...partAt(section, own.places[0])?.settings };
  return settled({
    ...item,
    name: `${item.name} ${own.places.length > 1 ? 'pins' : 'pin'}`,
    parts: own.places.map((_, i) => ({
      id: newId('t'),
      name: `Pin ${i + 1}`,
      type: 'part',
      mesh,
      matrix: at(i * (own.radius * 2 + 4), 0, 0),
      settings: {},
      paint: {},
    })),
    rotation: STILL,
    settings: extruder ? { extruder } : {},
  });
}
