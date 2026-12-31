/** The engine in Node, for tests and measurements: the same core, catalog and job code as in the browser. */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkVersion, type EngineModule, slice, type Wait } from '../apps/web/src/engine/core.ts';
import type { Schema, SliceJob } from '../apps/web/src/engine/types.ts';
import { addModelFile, bedOf, printersIn, projectFrom } from '../apps/web/src/project/import.ts';
import { readModel } from '../apps/web/src/project/read.ts';
import { Catalog } from '../apps/web/src/settings/catalog.ts';
import { firstBedType, type Setup } from '../apps/web/src/settings/resolve.ts';

const PUBLIC = resolve(import.meta.dirname, '../apps/web/public');
/** Another build of the engine: ENGINE_DIR has `st` and `mt` folders. */
const ENGINES = process.env.ENGINE_DIR ?? join(PUBLIC, 'engine');
export const hasEngine = (threads = false) =>
  existsSync(join(PUBLIC, `engine/${threads ? 'mt' : 'st'}/slicer.wasm`));

const json = (path: string) => JSON.parse(readFileSync(join(PUBLIC, path), 'utf8'));

export function loadCatalog(): { schema: Schema; catalog: Catalog } {
  const schema: Schema = json('engine/schema.json');
  return {
    schema,
    catalog: new Catalog(json('presets/bambu.json'), schema, json('presets/index.json')),
  };
}

/** All about a printer that isn't Bambu Lab's. */
export function bring(catalog: Catalog, printer: string) {
  for (const file of catalog.lacks(printer)) catalog.add(file, json(`presets/${file}.json`));
}

export function defaultSetup(
  schema: Schema,
  catalog: Catalog,
  printer = 'Bambu Lab A1 0.4 nozzle',
): Setup {
  return {
    printer: { preset: printer, changes: {} },
    process: { preset: catalog.defaultProcess(printer), changes: {} },
    filaments: [{ preset: catalog.defaultFilament(printer), changes: {}, color: '#00AE42' }],
    bedType: catalog.hasPlates(printer)
      ? firstBedType(schema)
      : (catalog.bedType(printer) ?? firstBedType(schema)),
  };
}

/** Opens a file as the app does. With `defaults` its own settings are ignored. */
export function openProject(path: string, schema: Schema, catalog: Catalog, defaults = false) {
  const file = readModel(basename(path), new Uint8Array(readFileSync(path)));
  for (const printer of printersIn(file)) bring(catalog, printer);
  if (defaults) file.settings = null;
  const setup = defaultSetup(schema, catalog);
  const { project, otherPrinter } = projectFrom(file, basename(path), schema, catalog, setup);
  if (!file.settings) {
    const bed = bedOf(catalog.values('machine', setup.printer.preset));
    project.items = [];
    project.items = addModelFile(project, file, project.plates[0].id, bed).added;
  }
  return { project, otherPrinter };
}

export async function loadEngine(threads = false): Promise<EngineModule> {
  const dir = join(ENGINES, threads ? 'mt' : 'st');
  const { default: factory } = await import(pathToFileURL(join(dir, 'slicer.mjs')).href);
  const mod: EngineModule = await factory({
    wasmBinary: readFileSync(join(dir, 'slicer.wasm')),
    locateFile: (f: string) => join(dir, f),
    print: () => {},
    printErr: (m: string) => process.env.DEBUG && console.error(m),
    csProgress: (p: number, m: string) => (globalThis as any).csLast?.(p, m),
    ...(process.env.THREADS ? { csThreads: Number(process.env.THREADS) } : {}),
  });
  checkVersion(mod);
  return mod;
}

const wait: Wait = async (mod, state) => {
  for (;;) {
    mod.csSyncHeap?.();
    if (Atomics.load(mod.HEAP32, state >>> 2)) return Atomics.load(mod.HEAP32, (state >>> 2) + 1);
    await new Promise((r) => setTimeout(r, 5));
  }
};

export const runSlice = (mod: EngineModule, job: SliceJob, threads = false) =>
  slice(mod, job, threads ? wait : undefined);
