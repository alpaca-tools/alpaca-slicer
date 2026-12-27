/**
 * Makes the example models: `node scripts/alpaca.ts [light] [detailed]`. The light one is a low poly alpaca with
 * glasses, quick to show and to slice on any computer. In the detailed one it lies on a cutting mat that fills a
 * plate of 180 × 180 mm, and watches a small printer make a tiny alpaca. That one is described by functions that
 * say how far away the surface is, in mm. Both print without supports.
 */
import { writeFileSync } from 'node:fs';
import { isMainThread } from 'node:worker_threads';
import { alpaca } from './alpaca/animal.ts';
import { lowPoly } from './alpaca/lowpoly.ts';
import { mat, T } from './alpaca/mat.ts';
import { printer } from './alpaca/printer.ts';
import { join, min, minus, near, turnZ, type V } from './alpaca/shapes.ts';
import { type Mesh, meshOf, type Solid, threeMf } from './alpaca/solid.ts';
import { calipers, cube, key, nut, screwdriver, spool, strand } from './alpaca/tools.ts';

/** Middles of the things around it, on the mat. */
const PRINTER: V = [49.5, -49.5, T],
  SPOOL: V = [49, 52.5, T],
  CALIPER: V = [-27, 59, T],
  DRIVER: V = [-33, -57, T],
  CUBE: V = [13, -59, T];

function things(p: V): number {
  const at = (c: V, turn: number): V => turnZ(minus(p, c), -turn);
  const flip = (q: V): V => [q[0], -q[1], q[2]];
  return min(
    near(p, [PRINTER[0], PRINTER[1], 34], 48, () => printer(at(PRINTER, 0))),
    near(p, [SPOOL[0], SPOOL[1], 10], 27, () => spool(at(SPOOL, -0.12))),
    near(p, [CALIPER[0], CALIPER[1], 5], 52, () => calipers(flip(at(CALIPER, 0)))),
    near(p, [DRIVER[0], DRIVER[1], 7], 46, () => screwdriver(at(DRIVER, -0.12))),
    near(p, [15, 47, T], 24, () => strand(flip(p))),
    near(p, [CUBE[0], CUBE[1], 10], 17, () => cube(at(CUBE, -0.45))),
    near(p, [-14, -42, 5], 9, () => nut(at([-14, -42, T], 0.3), 3.8, 3.6)),
    near(p, [-4, -47, 5], 9, () => nut(at([-4, -47, T], 0.8), 3, 2.8)),
    near(p, [-42, -43, 5], 20, () => key(flip(at([-40, -42, T], -0.2)))),
  );
}

/** In the file it looks to the front, towards whoever opens it. */
export const detailed: Solid = {
  low: [-83, -83, 0],
  high: [83, 83, 152],
  distance([x, y, z]) {
    const p: V = [-y, x, z],
      ground = mat(p);
    return min(join(3, ground, alpaca(p)), join(1, ground, things(p)));
  },
};

/** The files in apps/web/public. */
const EXAMPLES: Record<
  string,
  { file: string; make: (say: (text: string) => void) => Mesh | Promise<Mesh> }
> = {
  light: { file: 'alpaca.3mf', make: lowPoly },
  detailed: {
    file: 'alpaca-detailed.3mf',
    make: (say) =>
      meshOf(import.meta.url, 'detailed', detailed, { step: 0.45, wanted: 220_000 }, say),
  },
};

if (isMainThread) {
  const only = process.argv.slice(2);
  for (const [name, { file, make }] of Object.entries(EXAMPLES)) {
    if (only.length && !only.includes(name)) continue;
    const t0 = performance.now();
    const say = (text: string) =>
      console.log(`${name}: ${((performance.now() - t0) / 1000).toFixed(1)} s  ${text}`);
    const mesh = await make(say);
    const bytes = threeMf('Alpaca', mesh);
    writeFileSync(new URL(`../apps/web/public/${file}`, import.meta.url), bytes);
    say(`${mesh.faces.length / 3} triangles, ${Math.round(bytes.length / 1024)} kB`);
  }
}
