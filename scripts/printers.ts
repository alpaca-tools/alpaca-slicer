/**
 * Slices a cube for every printer with the presets that it starts with, and looks for what would go wrong
 * on it. Worth a run after another engine or other presets.
 *
 *   node scripts/printers.ts [--colours] [--out dir] [--part 1/4] [word from the printers' names …]
 *
 * --part takes every fourth printer, so that four of these can share the work.
 * --colours prints the cube's upper half in a second filament. --out keeps the G-code.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tool } from '../apps/web/src/engine/core.ts';
import { jobFor } from '../apps/web/src/engine/job.ts';
import { shiftByNozzle } from '../apps/web/src/engine/others.ts';
import { placeTower } from '../apps/web/src/engine/tower.ts';
import { bedOf } from '../apps/web/src/project/import.ts';
import { addMesh } from '../apps/web/src/project/meshes.ts';
import { shapeMesh } from '../apps/web/src/project/shapes.ts';
import { emptyProject } from '../apps/web/src/project/store.ts';
import type { Project } from '../apps/web/src/project/types.ts';
import { PLATE_TEMPERATURE } from '../apps/web/src/settings/names.ts';
import { at, num } from '../apps/web/src/settings/values.ts';
import { FEATURES, parseGcode } from '../packages/formats/src/index.ts';
import { bring, defaultSetup, loadCatalog, loadEngine, runSlice } from './node-engine.ts';

const args = process.argv.slice(2);
const colours = args.includes('--colours');
const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;
const [part, parts] = (args.includes('--part') ? args[args.indexOf('--part') + 1] : '1/1')
  .split('/')
  .map(Number);
const words = args.filter((a, i) => !a.startsWith('--') && !/^--(out|part)$/.test(args[i - 1]));
const SIZE = 20;

const { schema, catalog } = loadCatalog();
const wanted = catalog
  .printers()
  .filter((p) => words.every((w) => p.id.toLowerCase().includes(w.toLowerCase())))
  .filter((_, i) => i % parts === part - 1);
const mod = await loadEngine();
let bad = 0;

function check(printer: string, gcode: Uint8Array, project: Project): string[] {
  const text = new TextDecoder().decode(gcode);
  const { config } = jobFor(project, project.plates[0].id, schema, catalog);
  const wrong: string[] = [];
  const code = text
    .split('\n')
    .map((l) => l.replace(/;.*/, '').trim())
    .filter(Boolean);
  const all = code.join('\n');
  // Many start with a macro of the printer's own, which gets the temperatures.
  const says = (t: number) => t > 0 && new RegExp(`[A-Z_=\\s]${t}(\\.0+)?\\b`).test(all);
  const nozzle = num(config.nozzle_temperature_initial_layer);
  const plate = num(config[`${PLATE_TEMPERATURE[project.bedType]}_initial_layer`]);
  if (!says(nozzle)) wrong.push(`nozzle isn’t heated to ${nozzle}`);
  if (plate && !says(plate)) wrong.push(`plate isn’t heated to ${plate}`);
  if (!plate) wrong.push('plate stays cold');
  // Qidi's newer ones have a box for filaments that takes some of the same commands.
  if (
    !/^(Bambu|Qidi)/.test(printer) &&
    /^M(62[0-3]|1006|1002 (gcode_claim|judge|set))\b/m.test(all)
  )
    wrong.push('has commands of Bambu Lab’s');
  if (/[{[](?!#)[a-z]+_[a-z_]+[\]}]/.test(all))
    wrong.push('has a placeholder that isn’t filled in');
  const path = parseGcode(gcode);
  const bed = bedOf(config);
  const box = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] };
  shiftByNozzle(path, config);
  for (let i = 1; i < path.count; i++) {
    if (!/wall|infill|surface/i.test(FEATURES[path.feature[i]])) continue;
    for (const k of [0, 1]) {
      box.min[k] = Math.min(box.min[k], path.positions[i * 3 + k]);
      box.max[k] = Math.max(box.max[k], path.positions[i * 3 + k]);
    }
  }
  const line = num(config.outer_wall_line_width) || num(config.nozzle_diameter);
  // Bambu Lab's are up to 2 mm off here, which their printers know about.
  const near = catalog.isBambu(printer) ? 2.1 : 0.5;
  [bed.width, bed.depth].forEach((size, k) => {
    const middle = (box.min[k] + box.max[k]) / 2;
    const wide = box.max[k] - box.min[k];
    if (!(Math.abs(middle - size / 2) < near && Math.abs(wide + line - SIZE) < line + 1))
      wrong.push(`${'XY'[k]} goes from ${box.min[k]} to ${box.max[k]} on ${size} mm`);
  });
  const top = path.layerZ.at(-1) ?? 0;
  if (Math.abs(top - SIZE) > 1) wrong.push(`${top} mm high`);
  return wrong;
}

for (const { id } of wanted) {
  bring(catalog, id);
  const setup = defaultSetup(schema, catalog, id);
  const bed = bedOf(catalog.values('machine', id));
  const start = emptyProject();
  const project: Project = {
    ...start,
    ...setup,
    ...(colours
      ? {
          filaments: [setup.filaments[0], { ...setup.filaments[0], color: '#FF0000' }],
          plates: [
            { ...start.plates[0], events: [{ type: 'tool_change', z: SIZE / 2, extruder: 2 }] },
          ],
        }
      : {}),
    items: [
      {
        id: 'cube',
        name: 'Cube',
        plate: start.plates[0].id,
        parts: [
          {
            id: 'part',
            name: 'Cube',
            type: 'part',
            mesh: addMesh(shapeMesh('box', [SIZE, SIZE, SIZE])),
            matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
            settings: {},
            paint: {},
          },
        ],
        position: [bed.width / 2, bed.depth / 2, SIZE / 2],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        settings: {},
        printable: true,
      },
    ],
  };
  const used = `${setup.process.preset} | ${setup.filaments[0].preset} | ${setup.bedType}`;
  const plate = project.plates[0].id;
  const job = jobFor(project, plate, schema, catalog);
  // As the app does it before it slices.
  const tower = colours
    ? await placeTower(project, plate, schema, catalog, async (op, a) => tool(mod, op, a, []))
    : null;
  if (tower) {
    job.config.wipe_tower_x = [String(tower.position[0])];
    job.config.wipe_tower_y = [String(tower.position[1])];
  }
  const { gcode, report } = await runSlice(mod, job);
  const wrong = report.ok && gcode ? check(id, gcode, project) : [`FAILED ${report.error}`];
  if (out && gcode) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, `${id.replace(/[/\\]/g, '-')}.gcode`), gcode);
  }
  if (wrong.length) {
    bad++;
    console.log(`${id}: ${wrong.join('; ')}\n    ${used}`);
  } else if (words.length)
    console.log(`${id}: ${at(String(Math.round(report.stats!.printTimeSec / 60)))} min | ${used}`);
}
console.log(`${wanted.length - bad} of ${wanted.length} printers are fine.`);
process.exit(bad ? 1 : 0);
