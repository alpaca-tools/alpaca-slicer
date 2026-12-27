/** Bodies with holes to try things with. */
import { IDENTITY, joinMeshes, type Mesh, weld } from '@alpaca/formats';
import { addMesh } from '../src/project/meshes.ts';
import type { Item, Vec3 } from '../src/project/types.ts';

/** How far it is from the middle to the edge at an angle. */
type Outline = (angle: number) => number;

export const round =
  (across: number): Outline =>
  () =>
    across / 2;

export const square =
  (w: number, d = w): Outline =>
  (a) =>
    Math.min(w / Math.abs(Math.cos(a)), d / Math.abs(Math.sin(a))) / 2;

/** A hole from the top down: how it is at which heights. The last one is its floor, unless that is 0. */
export type Hole = Array<[number, Outline]>;

/** A body that stands on z = 0, with a hole in its middle. */
export function bored(outer: Outline, height: number, hole: Hole): Mesh {
  const positions: number[] = [];
  const at = (outline: Outline, a: number, z: number): Vec3 => [
    Math.cos(a) * outline(a),
    Math.sin(a) * outline(a),
    z,
  ];
  // Every fourth and every eighth of a turn is a corner, so that squares have theirs.
  const steps = 64;
  for (let i = 0; i < steps; i++) {
    // The last corner is the first one again, exactly: an open seam would be no hole for the engine.
    const [a, b] = [i, (i + 1) % steps].map((k) => (k / steps) * 2 * Math.PI);
    const strip = (one: Outline, z1: number, two: Outline, z2: number) => {
      const [p, q, r, s] = [at(one, a, z1), at(one, b, z1), at(two, b, z2), at(two, a, z2)];
      positions.push(...p, ...q, ...r, ...p, ...r, ...s);
    };
    strip(outer, 0, outer, height);
    strip(outer, height, hole[0][1], height);
    hole.forEach(([z, outline], k) => {
      if (k) strip(hole[k - 1][1], hole[k - 1][0], outline, z);
    });
    const [floor, last] = hole[hole.length - 1];
    if (floor) strip(last, floor, round(0), floor);
    strip(floor ? round(0) : last, 0, outer, 0);
  }
  return weld(new Float32Array(positions));
}

/** Several bodies in one, each one lifted and then turned around the y axis. */
export const joined = (...bodies: Array<{ mesh: Mesh; up?: number; turn?: number }>): Mesh =>
  joinMeshes(
    bodies.map(({ mesh, up = 0, turn = 0 }) => {
      const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
      return { mesh, matrix: [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, up * s, 0, up * c, 1] };
    }),
  );

/** An object that stands where its mesh does. */
export const itemOf = (mesh: Mesh, more: Partial<Item> = {}): Item => ({
  id: 'body',
  name: 'body',
  plate: 'p1',
  parts: [
    {
      id: 'body1',
      name: 'body1',
      type: 'part',
      mesh: addMesh(mesh),
      matrix: IDENTITY,
      settings: {},
      paint: {},
    },
  ],
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  settings: {},
  printable: true,
  ...more,
});
