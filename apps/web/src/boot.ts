/** Loads the settings catalog, puts the last setup in place and starts the engine. */

import { startParser } from './commands/objects.ts';
import { pictures } from './commands/print.ts';
import { offerPrinters } from './commands/send.ts';
import { lastSetup } from './commands/settings.ts';
import { startLive } from './engine/live.ts';
import { startSlicing } from './engine/slicing.ts';
import type { Schema } from './engine/types.ts';
import { isHeadless } from './local/client.ts';
import { connect } from './local/printers.ts';
import { restore, startAutosave } from './project/autosave.ts';
import { app, set } from './project/store.ts';
import { Catalog, type MakerIndex, type PresetBundle } from './settings/catalog.ts';
import { bring, fetchJson } from './settings/makers.ts';
import { firstBedType, type Setup } from './settings/resolve.ts';

const DEFAULT_PRINTER = 'Bambu Lab A1 0.4 nozzle';
/** What is only needed later loads when the page has settled. */
const LATER_MS = 1000;

/** The first printer that is set up on this computer. The website doesn't know any. */
function ownPrinter(catalog: Catalog) {
  const own = app().local?.printers.find((p) => p.model);
  const nozzle = String(own?.nozzle_mm ?? 0.4);
  const same = catalog.printers().find((p) => p.model === own?.model && p.nozzle === nozzle);
  return { printer: same?.id, bedType: own?.plate };
}

export function startSetup(schema: Schema, catalog: Catalog): Setup {
  const last = { ...ownPrinter(catalog), ...lastSetup() };
  const printer = catalog.find('machine', last.printer) ?? DEFAULT_PRINTER;
  const fits = (kind: 'process' | 'filament', id: string | undefined) => {
    const known = catalog.find(kind, id);
    return known ? catalog.counterpart(kind, known, printer) : null;
  };
  const filaments = (last.filaments ?? []).flatMap((f) => {
    const preset = fits('filament', f.preset);
    return preset ? [{ preset, color: f.color, changes: {} }] : [];
  });
  const beds = schema.options.curr_bed_type?.enumValues ?? [];
  const bed = [last.bedType, catalog.bedType(printer)].find((b) => b && beds.includes(b));
  return {
    printer: { preset: printer, changes: {} },
    process: {
      preset: fits('process', last.process) ?? catalog.defaultProcess(printer),
      changes: {},
    },
    filaments: filaments.length
      ? filaments
      : [{ preset: catalog.defaultFilament(printer), color: '#FF6A3D', changes: {} }],
    bedType: bed ?? firstBedType(schema),
  };
}

/** With this, a page that is open goes on working when the website gets a new version. */
function loadRest() {
  startParser();
  pictures().catch(() => {});
}

export async function boot() {
  try {
    const saved = isHeadless ? null : restore().catch(() => null);
    const [schema, bundle, index] = await Promise.all([
      fetchJson<Schema>('engine/schema.json'),
      fetchJson<PresetBundle>('presets/bambu.json'),
      fetchJson<MakerIndex>('presets/index.json'),
      connect().then(offerPrinters),
    ]);
    const catalog = new Catalog(bundle, schema, index);
    const old = await saved;
    // Without its presets, the last printer can't be used, but the app can.
    await bring(catalog, lastSetup().printer, old?.printer.preset).catch(console.warn);
    const fresh = { ...app().project, ...startSetup(schema, catalog) };
    // A project that was saved with a preset this version doesn't have would not resolve.
    const usable =
      old &&
      catalog.find('machine', old.printer.preset) &&
      catalog.find('process', old.process.preset) &&
      old.filaments.every((f) => catalog.find('filament', f.preset));
    const project = usable ? old : fresh;
    set({ schema, catalog, project, plate: project.plates[0].id, ready: true });
    if (!isHeadless) startAutosave();
    startLive();
    startSlicing();
    setTimeout(loadRest, LATER_MS);
  } catch (e) {
    console.error(e);
    set({
      failure: 'The app could not load its settings. Check your connection and reload the page.',
    });
  }
}
