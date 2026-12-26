import { describe, expect, it } from 'vitest';
import type { Values } from '../src/plan.ts';
import { limitsOf, Moves } from '../src/time.ts';

/** A closed way around a regular polygon, as an outer wall. */
function around(corners: number, radius: number, speed = 200): Moves {
  const moves = new Moves();
  const at = (i: number) => (i / corners) * 2 * Math.PI;
  for (let i = 0; i < corners; i++)
    moves.add(
      radius * Math.cos(at(i)),
      radius * Math.sin(at(i)),
      radius * Math.cos(at(i + 1)),
      radius * Math.sin(at(i + 1)),
      speed,
      5000,
      0.03,
      0,
    );
  return moves;
}

const seconds = (moves: Moves, config: Values = {}) => moves.time(limitsOf(config));
const ARCS: Values = { enable_arc_fitting: 'enabled' };

describe('the time that moves take', () => {
  it('has no corners within what becomes an arc', () => {
    const way = 2 * Math.PI * 10;
    const smooth = seconds(around(90, 10), ARCS);
    expect(smooth).toBeGreaterThan(way / 200);
    expect(smooth).toBeLessThan((way / 200) * 1.2);
    expect(seconds(around(90, 10))).toBeGreaterThan(smooth * 1.2);
  });

  it('is slowed down by tight curves and by real corners', () => {
    // 5000 mm/s² hold 50 mm/s in a curve of half a millimetre.
    const way = 2 * Math.PI * 0.5;
    expect(seconds(around(30, 0.5), ARCS)).toBeGreaterThan(way / 55);
    expect(seconds(around(8, 10), ARCS)).toBeCloseTo(seconds(around(8, 10)), 9);
  });

  it('counts the picture that some printers take next to the plate after each layer', () => {
    const picture: Values = {
      time_lapse_gcode: 'M400\nG1 X0 Y128 F18000 ; safe\nG1 X-48.2 F3000 ; safe\nM400',
      printable_area: ['0x0', '256x0', '256x256', '0x256'],
    };
    expect(limitsOf(picture).aside).toBeGreaterThan(1.5);
    expect(limitsOf(picture).aside).toBeLessThan(2.5);
    expect(limitsOf({ ...picture, print_sequence: 'by object' }).aside).toBe(0);
    expect(limitsOf({ time_lapse_gcode: 'M971 S11 C10 O0' }).aside).toBe(0);
  });

  it('slows a layer down no more than cooling needs', () => {
    const lasts = (spent: number) => {
      const moves = around(90, 10);
      moves.cool(3, 10, spent);
      let t = spent;
      for (let i = 0; i < moves.count; i++) t += moves.length[i] / moves.speed[i];
      return t;
    };
    expect(lasts(0)).toBeCloseTo(3, 3);
    expect(lasts(1)).toBeCloseTo(3, 3);
    expect(lasts(4)).toBeCloseTo(4 + (2 * Math.PI * 10) / 200, 1);
  });
});
