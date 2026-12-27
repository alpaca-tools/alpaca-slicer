import { describe, expect, it } from 'vitest';
import { holeAt } from '../src/project/holes.ts';
import { firstOf, isIn, middleBelow } from '../src/project/spots.ts';
import type { Item, Vec3 } from '../src/project/types.ts';
import { bored, itemOf, joined, round, square } from './bodies.ts';

/** The hole at a point, for someone who looks there from a side and from a height, in degrees. */
function look(
  item: Item,
  at: Vec3,
  [side, height]: readonly [number, number],
  widest = 14,
  widestBore = widest,
) {
  const [a, b] = [side, height].map((v) => (v * Math.PI) / 180);
  const way: Vec3 = [-Math.cos(a) * Math.cos(b), -Math.sin(a) * Math.cos(b), -Math.sin(b)];
  const from = at.map((v, i) => v - way[i] * 300) as Vec3;
  const far = firstOf(item, from, way)?.far ?? Infinity;
  return holeAt(item, { from, way, far }, widest, widestBore);
}

/** From above, and slanted from several sides. */
const VIEWS = [
  [0, 90],
  [-60, 89],
  [-60, 60],
  [200, 45],
  [-30, 30],
  [90, 15],
] as const;

const near = (found: ArrayLike<number>, wanted: number[], digits = 1) =>
  wanted.forEach((v, i) => {
    expect(found[i]).toBeCloseTo(v, digits);
  });

const plate = bored(square(40), 8, [
  [8, round(10)],
  [0, round(10)],
]);

describe('holes', () => {
  it.each(VIEWS)('are found by who looks into a bore from %i° and %i° up', (...view) => {
    for (const at of [
      [0, 0, 8],
      [3, 2, 8],
      [-2, -3.5, 8],
    ] as Vec3[]) {
      const hole = look(itemOf(plate), at, view)!;
      near(hole.point, [0, 0, 8]);
      near(hole.out, [0, 0, 1], 3);
      near([hole.hole!, hole.thick], [10, 8]);
      // As with any other spot: in the middle of what is thin.
      near(middleBelow(hole, 20), [0, 0, 4]);
    }
    // Whoever points beside it means the surface, or nothing.
    for (const at of [
      [8, 1, 8],
      [-12, 12, 8],
      [60, 0, 0],
    ] as Vec3[])
      expect(look(itemOf(plate), at, view)).toBeNull();
  });

  it.each(VIEWS)('may have a floor, from %i° and %i° up', (...view) => {
    const block = itemOf(
      bored(square(30), 20, [
        [20, round(6)],
        [8, round(6)],
      ]),
    );
    const hole = look(block, [1, -1, 20], view, 12)!;
    near(hole.point, [0, 0, 20]);
    near(middleBelow(hole, 12), [0, 0, 17]);
  });

  it('are looked for along the way that a bore goes', () => {
    // Turned in the file, so that no axis tells.
    const [s, c] = [Math.sin(Math.PI / 6), Math.cos(Math.PI / 6)];
    const slanted = itemOf(joined({ mesh: plate, turn: 30 }));
    for (const view of [VIEWS[0], VIEWS[1], VIEWS[2], VIEWS[4]]) {
      const hole = look(slanted, [8 * s, 0, 8 * c], view)!;
      near(hole.out, [s, 0, c], 2);
      near(middleBelow(hole, 20), [4 * s, 0, 4 * c]);
    }
  });

  it('can be in a thin sheet, square, or widen at the top', () => {
    const sheet = bored(square(40), 0.6, [
      [0.6, round(10)],
      [0, round(10)],
    ]);
    const window = bored(square(40), 10, [
      [10, square(8)],
      [0, square(8)],
    ]);
    const sunk = bored(square(40), 10, [
      [10, round(9)],
      [7.5, round(4)],
      [0, round(4)],
    ]);
    for (const view of VIEWS.slice(0, 5)) {
      near(middleBelow(look(itemOf(sheet), [1, 1, 0.6], view)!, 20), [0, 0, 0.3]);
      near(middleBelow(look(itemOf(window), [2, 1, 10], view)!, 16), [0, 0, 6]);
      near(middleBelow(look(itemOf(sunk), [0.5, 0.5, 10], view)!, 14).slice(0, 2), [0, 0]);
    }
  });

  it('are taken where someone points in a long one', () => {
    const slot = itemOf(
      bored(square(60, 30), 6, [
        [6, square(40, 5)],
        [0, square(40, 5)],
      ]),
    );
    for (const view of VIEWS.slice(0, 5)) {
      const hole = look(slot, [9, 1, 6], view)!;
      expect(hole.hole).toBeCloseTo(5, 0);
      expect(hole.point[1]).toBeCloseTo(0, 1);
      expect(Math.abs(hole.point[0] - 9)).toBeLessThan(6);
    }
  });

  it('are taken from the front one of a hinge', () => {
    const wing = bored(square(30), 4, [
      [4, round(8)],
      [0, round(8)],
    ]);
    for (const gap of [1, 15]) {
      const hinge = itemOf(joined({ mesh: wing }, { mesh: wing, up: 4 + gap }));
      for (const view of VIEWS.slice(0, 5))
        near(middleBelow(look(hinge, [0, 0, 8 + gap], view)!, 16), [0, 0, 6 + gap]);
      // From below it is the other one.
      near(middleBelow(look(hinge, [0, 0, 0], [30, -60])!, 16), [0, 0, 2]);
    }
  });

  it('are no recesses and no boxes, where someone may mean the floor', () => {
    const recess = bored(square(40), 8, [
      [8, round(10)],
      [6, round(10)],
    ]);
    const box = bored(square(32), 40, [
      [40, square(30)],
      [2, square(30)],
    ]);
    for (const view of VIEWS.slice(0, 5)) {
      expect(look(itemOf(recess), [0, 0, 8], view)).toBeNull();
      // Not even where a spot would be larger than all of it.
      expect(look(itemOf(box), [0, 0, 40], view, 60)).toBeNull();
    }
  });

  it('are not wider than asked for', () => {
    expect(look(itemOf(plate), [0, 0, 8], VIEWS[0], 9)).toBeNull();
    expect(look(itemOf(plate), [0, 0, 8], VIEWS[4], 9)).toBeNull();
    // A ring that someone looks through: all of it is around the hole.
    const ring = itemOf(
      bored(round(30), 5, [
        [5, round(24)],
        [0, round(24)],
      ]),
    );
    const hole = look(ring, [2, 0, 5], VIEWS[0], 40)!;
    near(middleBelow(hole, 48), [0, 0, 2.5]);
    near([hole.hole!, hole.wall!.thick], [24, 3]);
    expect(isIn(ring, [13.5, 0, 2.5])).toBe(true);
  });

  it('may be wider if they are clearly bores', () => {
    const holed = (outline: ReturnType<typeof round>, floor: number) =>
      itemOf(
        bored(square(40), 24, [
          [24, outline],
          [floor, outline],
        ]),
      );
    const rim: Vec3 = [1, 6, 24];
    for (const view of VIEWS.slice(2)) {
      for (const floor of [0, 6])
        near(look(holed(round(16), floor), rim, view, 14, 40)!.point, [0, 0, 24]);
      // Someone may mean the floor of a wide one, or the side of one that is square.
      expect(look(holed(round(16), 12), rim, view, 14, 40)).toBeNull();
      expect(look(holed(square(16), 0), rim, view, 14, 40)).toBeNull();
      expect(look(holed(round(16), 0), rim, view, 14, 15)).toBeNull();
    }
  });

  it('are more than a gap', () => {
    for (const [across, found] of [
      [0.8, false],
      [1.6, true],
    ] as const) {
      const thin = bored(square(20), 4, [
        [4, round(across)],
        [0, round(across)],
      ]);
      expect(!!look(itemOf(thin), [0, 0, 4], VIEWS[0])).toBe(found);
      expect(!!look(itemOf(thin), [0, 0, 4], VIEWS[3])).toBe(found);
    }
  });

  it('turn along with their object', () => {
    // On its side: the bore goes from the front to the back.
    const upright = itemOf(plate, {
      rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2],
      position: [100, 50, 20],
    });
    for (const view of [
      [-90, 0],
      [-90, 40],
      [-50, 20],
    ] as const) {
      const hole = look(upright, [100, 42, 20], view)!;
      near(hole.out, [0, -1, 0], 3);
      near(middleBelow(hole, 20), [100, 46, 20]);
    }
  });
});
