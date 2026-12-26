/**
 * Runs the live engine in Node and compares it with G-code from OrcaSlicer.
 *
 *   node scripts/slice.ts --out dir file.3mf …
 *   node scripts/live.ts [--defaults] [--set key=value] [--layers] [--against dir] file.3mf …
 *
 * --layers also prints the layers that differ the most.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import factory from 'clipper2-wasm/dist/es/clipper2z.js';
import { printed } from '../apps/web/src/engine/job.ts';
import { liveJobFor } from '../apps/web/src/engine/live-job.ts';
import { usual } from '../apps/web/src/engine/result.ts';
import { getMesh } from '../apps/web/src/project/meshes.ts';
import {
  FEATURES,
  modelSeconds,
  parseGcode,
  type Toolpath,
} from '../packages/formats/src/index.ts';
import { BLOCK, type Piece, Slicer } from '../packages/live/src/index.ts';
import { loadCatalog, openProject } from './node-engine.ts';

const args = process.argv.slice(2);
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const against = option('--against');
const paths = args.filter((a, i) => !a.startsWith('--') && !/^--(against|set)$/.test(args[i - 1]));
const settings = args.flatMap((a, i) => (a === '--set' ? [args[i + 1].split('=')] : []));

const { schema, catalog } = loadCatalog();
const wasm = new URL(import.meta.resolve('clipper2-wasm/dist/es/clipper2z.wasm'));
const clipper = await factory({ wasmBinary: readFileSync(wasm) });

type Table = Map<string, number>;
/** mm³ by kind of line, for each layer. */
function volumes(path: Toolpath): Table[] {
  const p = path.positions;
  return Array.from(path.layerZ, (_, l) => {
    const by: Table = new Map();
    for (let i = path.layerStart[l]; i < path.layerStart[l + 1]; i++) {
      const kind = path.feature[i];
      if (!kind || !i) continue;
      const a = i * 3;
      const length = Math.hypot(p[a] - p[a - 3], p[a + 1] - p[a - 2], p[a + 2] - p[a - 1]);
      const w = path.width[i];
      const h = path.height[i];
      const area = Math.abs(w - h) < 1e-3 ? (Math.PI / 4) * w * w : h * (w - h * (1 - Math.PI / 4));
      by.set(FEATURES[kind], (by.get(FEATURES[kind]) ?? 0) + length * area);
    }
    return by;
  });
}

type Wall = [x0: number, y0: number, x1: number, y1: number];
const CELL = 2;

/** What shows on the outside, for each layer. Overhanging outer walls have a name of their own. */
function outside(path: Toolpath, names: string[]): Wall[][] {
  const kinds = new Set(names.map((n) => FEATURES.indexOf(n as (typeof FEATURES)[number])));
  const p = path.positions;
  return Array.from(path.layerZ, (_, l) => {
    const walls: Wall[] = [];
    for (let i = Math.max(1, path.layerStart[l]); i < path.layerStart[l + 1]; i++)
      if (kinds.has(path.feature[i]))
        walls.push([p[i * 3 - 3], p[i * 3 - 2], p[i * 3], p[i * 3 + 1]]);
    return walls;
  });
}

/** How far points along some walls are from the nearest of the others, every half millimetre. */
function apart(walls: Wall[], others: Wall[]): number[] {
  const cells = new Map<string, Wall[]>();
  for (const w of others) {
    const steps = Math.ceil(Math.hypot(w[2] - w[0], w[3] - w[1]) / CELL) + 1;
    const seen = new Set<string>();
    for (let i = 0; i <= steps; i++) {
      const x = Math.floor((w[0] + ((w[2] - w[0]) * i) / steps) / CELL);
      const y = Math.floor((w[1] + ((w[3] - w[1]) * i) / steps) / CELL);
      seen.add(`${x} ${y}`);
    }
    for (const key of seen) {
      const list = cells.get(key);
      if (list) list.push(w);
      else cells.set(key, [w]);
    }
  }
  const out: number[] = [];
  for (const [x0, y0, x1, y1] of walls) {
    const steps = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / 0.5));
    for (let i = 0; i < steps; i++) {
      const x = x0 + ((x1 - x0) * (i + 0.5)) / steps;
      const y = y0 + ((y1 - y0) * (i + 0.5)) / steps;
      let least = CELL;
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (const w of cells.get(`${Math.floor(x / CELL) + a} ${Math.floor(y / CELL) + b}`) ??
            []) {
            const dx = w[2] - w[0];
            const dy = w[3] - w[1];
            const long = dx * dx + dy * dy;
            const at = long ? ((x - w[0]) * dx + (y - w[1]) * dy) / long : 0;
            const t = Math.max(0, Math.min(1, at));
            least = Math.min(least, Math.hypot(x - w[0] - dx * t, y - w[1] - dy * t));
          }
      out.push(least);
    }
  }
  return out;
}

const total = (tables: Table[]) => {
  const sum: Table = new Map();
  for (const t of tables) for (const [k, v] of t) sum.set(k, (sum.get(k) ?? 0) + v);
  return sum;
};
const all = (t: Table) => [...t.values()].reduce((a, b) => a + b, 0);
const seconds = (p: Toolpath) => p.layerSeconds.reduce((a, b) => a + b, 0);

for (const path of paths) {
  const { project } = openProject(path, schema, catalog, args.includes('--defaults'));
  for (const [n, plate] of project.plates.entries()) {
    if (!printed(project, plate.id).length) continue;
    const job = liveJobFor(project, plate.id, schema, catalog);
    for (const [key, value] of settings) job.config[key] = value;
    const slicer = new Slicer(clipper);
    for (const o of job.objects) for (const p of o.parts) slicer.setMesh(p.mesh, getMesh(p.mesh));
    const run = () => {
      const t = performance.now();
      slicer.setJob(job);
      const pieces: Piece[] = [];
      const { z, supports } = slicer.stack;
      for (const support of supports ? [false, true] : [false])
        for (let l = 0; l < z.length; l += BLOCK)
          pieces.push(slicer.slice(l, Math.min(l + BLOCK, z.length), { support }) as Piece);
      return { pieces, ms: performance.now() - t };
    };
    const { pieces, ms } = run();
    const again = run().ms;
    const live: Table[] = [];
    for (const p of pieces)
      volumes(p.path).forEach((t, i) => {
        const before = live[p.first + i];
        live[p.first + i] = before ? total([before, t]) : t;
      });
    const moves = pieces.reduce((sum, p) => sum + p.path.count, 0);
    const time = pieces.reduce((sum, p) => sum + seconds(p.path), 0);
    console.log(
      `\n${basename(path)} plate ${n + 1}: ${live.length} layers, ${moves} moves, ${time.toFixed(0)} s, sliced in ${ms.toFixed(0)} ms, again ${again.toFixed(0)} ms`,
    );
    const file = against && join(against, `${basename(path)}-${n + 1}.gcode`);
    if (!file || !existsSync(file)) {
      console.log(Object.fromEntries(total(live)));
      continue;
    }
    const gcode = new Uint8Array(readFileSync(file));
    const orca = parseGcode(gcode);
    const exact = volumes(orca);
    const a = total(live);
    const b = total(exact);
    console.log(`  ${'mm³'.padEnd(24)}${'live'.padStart(9)}${'Orca'.padStart(9)}`);
    for (const name of FEATURES)
      if (a.has(name) || b.has(name))
        console.log(
          `  ${name.padEnd(24)}${(a.get(name) ?? 0).toFixed(0).padStart(9)}${(b.get(name) ?? 0).toFixed(0).padStart(9)}`,
        );
    const [x, y] = [all(a), all(b)];
    console.log(
      `  ${'All'.padEnd(24)}${x.toFixed(0).padStart(9)}${y.toFixed(0).padStart(9)}  ${((x / y - 1) * 100).toFixed(1)} %`,
    );
    // What the app shows; supports are counted as if they had the thicker layers that Orca gives them.
    const used = pieces.reduce((sum, p) => sum + p.volume.reduce((a, b) => a + b, 0), 0);
    console.log(
      `  ${'Shown'.padEnd(24)}${used.toFixed(0).padStart(9)}${y.toFixed(0).padStart(9)}  ${((used / y - 1) * 100).toFixed(1)} %`,
    );
    const told = usual({ seconds: time, layers: live.length });
    const real = modelSeconds(gcode) ?? 0;
    console.log(
      `  ${'Seconds'.padEnd(24)}${told.toFixed(0).padStart(9)}${real.toFixed(0).padStart(9)}  ${((told / real - 1) * 100).toFixed(1)} %`,
    );
    // Orca's supports have layers of their own, so layers are matched by height and compared without them.
    const twins = new Map(Array.from(orca.layerZ, (z, l) => [z.toFixed(2), l]));
    const twin = Array.from(slicer.stack.z, (z) => twins.get(z.toFixed(2)) ?? -1);
    const model = (t: Table = new Map()) =>
      all(new Map([...t].filter(([k]) => !k.startsWith('Support'))));
    const off = live.map((t, l) => Math.abs(model(t) - model(exact[twin[l]])));
    const either = ['Outer wall', 'Overhang wall'];
    const shapes = pieces.filter((p) => !p.support).map((p) => p.path);
    const [ours, oursAll] = [['Outer wall'], either].map((n) =>
      shapes.flatMap((p) => outside(p, n)),
    );
    const [theirs, theirsAll] = [['Outer wall'], either].map((n) => outside(orca, n));
    const gaps = live
      .flatMap((_, l) => [
        ...apart(theirs[twin[l]] ?? [], oursAll[l]),
        ...apart(ours[l], theirsAll[twin[l]] ?? []),
      ])
      .sort((p, q) => p - q);
    const at = (share: number) => gaps[Math.floor((gaps.length - 1) * share)].toFixed(3);
    const missed = twin.filter((t) => t < 0).length;
    console.log(
      `  layer by layer: filament off by ${((off.reduce((p, q) => p + q, 0) / model(b)) * 100).toFixed(1)} % on average; ` +
        `outer walls apart by ${at(0.5)} mm (half of them), ${at(0.95)} (95 %), ${at(0.99)} (99 %)` +
        `${missed ? `; ${missed} layers without a twin` : ''}`,
    );
    if (args.includes('--layers')) {
      const worst = live
        .map((t, l) => ({ l, d: all(t) - all(exact[l] ?? new Map()) }))
        .sort((p, q) => Math.abs(q.d) - Math.abs(p.d))
        .slice(0, 12);
      for (const { l, d } of worst) {
        const names = new Set([...live[l].keys(), ...(exact[l]?.keys() ?? [])]);
        const parts = [...names].map(
          (k) => `${k} ${(live[l].get(k) ?? 0).toFixed(0)}/${(exact[l]?.get(k) ?? 0).toFixed(0)}`,
        );
        console.log(`  layer ${l + 1}: ${d.toFixed(0)} mm³ | ${parts.join(', ')}`);
      }
    }
  }
}
