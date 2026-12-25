/** Compares the G-code inside a .gcode.3mf with another G-code file, by kind of line. */
import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { FEATURES, parseGcode, type Toolpath, wasteOf } from '../packages/formats/src/index.ts';

function load(path: string): Uint8Array {
  const bytes = new Uint8Array(readFileSync(path));
  if (bytes[0] !== 80) return bytes;
  const files = unzipSync(bytes, { filter: (f) => /plate_\d+\.gcode$/.test(f.name) });
  return Object.values(files)[0];
}

function sum(path: Toolpath, gcode: Uint8Array) {
  const by = new Map<string, number>();
  const p = path.positions;
  for (let i = 1; i < path.count; i++) {
    const name = FEATURES[path.feature[i]];
    if (name === 'Travel') continue;
    const a = i * 3;
    const length = Math.hypot(p[a] - p[a - 3], p[a + 1] - p[a - 2], p[a + 2] - p[a - 1]);
    by.set(name, (by.get(name) ?? 0) + length * path.width[i] * path.height[i]);
  }
  by.set('(purged)', wasteOf(gcode, path).purged);
  return by;
}

const [a, b] = process.argv.slice(2, 4).map((p) => {
  const gcode = load(p);
  const path = parseGcode(gcode);
  console.log(p, '\n ', path.layerZ.length, 'layers,', path.count, 'moves');
  const head = strFromU8(gcode.subarray(0, 3000));
  for (const m of head.matchAll(/^; (total (?:filament|layer).*|model printing.*)$/gm))
    console.log('  ', m[1]);
  return sum(path, gcode);
});
console.log('\ncm³'.padEnd(26), 'first'.padStart(9), 'second'.padStart(9));
for (const name of new Set([...a.keys(), ...b.keys()])) {
  const [x, y] = [a.get(name) ?? 0, b.get(name) ?? 0].map((v) => v / 1000);
  console.log(name.padEnd(25), x.toFixed(2).padStart(9), y.toFixed(2).padStart(9));
}
