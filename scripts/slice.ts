/**
 * Slices files in Node and prints what came out.
 *
 *   node scripts/slice.ts [--mt] [--defaults] [--mixed] [--set key=value] [--out dir] file.3mf …
 *
 * --mixed allows filaments with different nozzle temperatures on one plate.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tool } from '../apps/web/src/engine/core.ts';
import { jobFor, printed } from '../apps/web/src/engine/job.ts';
import { placeTower } from '../apps/web/src/engine/tower.ts';
import { addModelFile, bedOf, projectFrom } from '../apps/web/src/project/import.ts';
import { readModel } from '../apps/web/src/project/read.ts';
import { parseGcode, wasteOf } from '../packages/formats/src/index.ts';
import { defaultSetup, loadCatalog, loadEngine, runSlice } from './node-engine.ts';

const args = process.argv.slice(2);
const mt = args.includes('--mt');
const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;
const paths = args.filter((a, i) => !a.startsWith('--') && !/^--(out|set)$/.test(args[i - 1]));
const settings = args.flatMap((a, i) => (a === '--set' ? [args[i + 1].split('=')] : []));
const ms = (t: number) => `${Math.round(performance.now() - t)} ms`;

const { schema, catalog } = loadCatalog();
let t = performance.now();
let mod = await loadEngine(mt);
console.log(`engine ${mt ? 'mt' : 'st'} started in ${ms(t)}`);
const heap = () => {
  mod.csSyncHeap?.();
  return `${Math.round(mod.HEAPU8.byteLength / 2 ** 20)} MB`;
};
process.on('uncaughtException', (e) => {
  console.log(`  CRASHED with ${heap()} of memory: ${e.message}`);
  process.exit(1);
});
for (const path of paths) {
  t = performance.now();
  const file = readModel(basename(path), new Uint8Array(readFileSync(path)));
  if (args.includes('--defaults')) file.settings = null;
  const setup = defaultSetup(schema, catalog);
  const { project, otherPrinter } = projectFrom(file, basename(path), schema, catalog, setup);
  if (!file.settings) {
    const bed = bedOf(catalog.values('machine', setup.printer.preset));
    project.items = [];
    project.items = addModelFile(project, file, project.plates[0].id, bed).added;
  }
  console.log(`\n${basename(path)}: read in ${ms(t)}`);
  if (otherPrinter) console.log(`  made for ${otherPrinter}`);
  console.log(`  ${project.printer.preset} | ${project.process.preset}`);
  console.log(`  ${project.filaments.map((f) => `${f.preset} ${f.color}`).join(' | ')}`);
  console.log(
    '  changes',
    JSON.stringify({
      process: project.process.changes,
      filaments: project.filaments.map((f) => f.changes),
      printer: project.printer.changes,
    }),
  );
  console.log(
    '  from file',
    JSON.stringify({
      process: project.process.base,
      filaments: project.filaments.map((f) => f.base),
    }),
  );
  for (const [n, plate] of project.plates.entries()) {
    if (!printed(project, plate.id).length) continue;
    const job = jobFor(project, plate.id, schema, catalog);
    if (!mt) mod = await loadEngine(false);
    for (const [key, value] of settings) job.config[key] = value;
    job.mixedTemperatures = args.includes('--mixed');
    const tower = await placeTower(project, plate.id, schema, catalog, async (op, a) =>
      tool(mod, op, a, []),
    );
    if (tower) {
      job.config.wipe_tower_x = [String(tower.position[0])];
      job.config.wipe_tower_y = [String(tower.position[1])];
      console.log(`    tower at ${tower.position}, fits: ${tower.fits}`);
    }
    t = performance.now();
    const { gcode, report } = await runSlice(mod, job, mt);
    const took = ms(t);
    const s = report.stats;
    if (!report.ok || !gcode || !s) {
      console.log(`  plate ${n + 1}: ${took} FAILED ${report.error}`);
      continue;
    }
    const toolpath = parseGcode(gcode);
    const waste = wasteOf(gcode, toolpath);
    const min = s.printTimeSec / 60;
    console.log(
      `  plate ${n + 1}: ${took} | ${s.layers} layers | ${s.filamentG.map((g) => g.toFixed(2)).join(' + ')} g | ${Math.floor(min / 60)}h${Math.floor(min % 60)}m${Math.round(s.printTimeSec % 60)}s | ${toolpath.count} moves | threads ${report.threads} | ${heap()}`,
    );
    if (waste.purged || waste.tower)
      console.log(
        `    purged ${(waste.purged / 1000).toFixed(1)} cm³, tower ${(waste.tower / 1000).toFixed(1)} cm³`,
      );
    for (const w of report.warnings)
      console.log(`    ${w.code}: ${w.message.trim().slice(0, 300)}`);
    if (out) {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, `${basename(path)}-${n + 1}.gcode`), gcode);
      writeFileSync(
        join(out, `${basename(path)}-${n + 1}.json`),
        JSON.stringify({ report, config: job.config }, null, 1),
      );
    }
  }
}
process.exit(0);
