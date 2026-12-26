/** The ways to a printer that only the app on this computer has. The user always starts the print. */
import { printerType } from '@alpaca/formats';
import type { PrinterInfo, Status } from '@alpaca/local/types';
import { z } from 'zod';
import { duration, summarize } from '../engine/result.ts';
import { openInStudio, saveOnCard, startOn } from '../local/client.ts';
import { type Need, obstacle, presetFor, shortModel, spoolsFor } from '../local/fit.ts';
import { look } from '../local/printers.ts';
import { type Asking, app, itemsOn, notify, set } from '../project/store.ts';
import type { Printer } from '../settings/catalog.ts';
import { configOf } from '../settings/edit.ts';
import { at } from '../settings/values.ts';
import { fileName, type PlateFile, plateBy, plateFile, plateNumber } from './print.ts';
import { command } from './registry.ts';
import { loaded } from './shared.ts';

const printerName = z
  .string()
  .optional()
  .describe('Name of the printer, from list_printers. Leave out when only one fits the plate.');

/** The printer that the project is sliced for, with the nozzle that its settings say. */
export function slicedFor(): Pick<Printer, 'model' | 'nozzle'> {
  const { schema, catalog, project } = loaded();
  return {
    model: String(catalog.values('machine', project.printer.preset).printer_model),
    nozzle: at(configOf(schema, catalog, project).nozzle_diameter) ?? '',
  };
}

/** The printer that is meant, once it has said that it can take the plate. `now` asks it in any case. */
async function taker(name?: string, now = true): Promise<{ printer: PrinterInfo; status: Status }> {
  const printers = app().local?.printers ?? [];
  if (!printers.length)
    throw new Error('No printers are set up on this computer yet. The README says how.');
  const plate = slicedFor();
  const list = (some: PrinterInfo[]) => some.map((p) => p.name).join(', ');
  const fitting = printers.filter((p) => !p.model || p.model === plate.model);
  const printer = name
    ? printers.find((p) => p.name.toLowerCase() === name.trim().toLowerCase())
    : fitting.length === 1
      ? fitting[0]
      : null;
  if (name && !printer)
    throw new Error(`There is no printer “${name}”. Printers: ${list(printers)}.`);
  if (!printer)
    throw new Error(
      fitting.length
        ? `Say which printer: ${list(fitting)}.`
        : `The plate is sliced for the ${shortModel(plate.model)}, and none of the printers is one: ${list(printers)}.`,
    );
  const status = await look(printer.name, now);
  const why = obstacle(printer, status, plate);
  if (why) throw new Error(`${printer.name} can’t take this plate: ${why}.`);
  return { printer, status };
}

/** The filaments that a sliced plate prints with. */
function needsOf({ result, project }: PlateFile): Need[] {
  const { schema, catalog } = loaded();
  const config = configOf(schema, catalog, project);
  return result.report.stats!.filamentMm.flatMap((mm, slot) => {
    if (!(mm > 0)) return [];
    const { preset, color } = project.filaments[slot];
    const type = printerType(
      at(config.filament_type, slot) ?? '',
      at(config.filament_is_support, slot) === '1',
    );
    return [{ slot, type, id: catalog.filamentId(preset), color }];
  });
}

/** Materials that the plate needs and the printer doesn't have loaded. */
const missing = (needs: Need[], status: Status) => {
  const found = spoolsFor(needs, status.spools);
  return [...new Set(needs.filter((_, i) => !found[i]).map((n) => n.type))];
};

let sending: AbortController | null = null;
export const stopSending = () => sending?.abort();

async function send(printer: string, file: string, bytes: Uint8Array, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (sending) throw new Error(`Another file is still on its way to ${app().sending?.to}.`);
  sending = new AbortController();
  signal?.addEventListener('abort', stopSending, { once: true });
  const progress = (percent: number) => set({ sending: { to: printer, percent } });
  progress(0);
  try {
    return await saveOnCard(printer, file, bytes, progress, sending.signal);
  } finally {
    sending = null;
    set({ sending: null });
  }
}

export const openStudio = command({
  name: 'open_in_bambu_studio',
  title: 'Open in Bambu Studio',
  description:
    'Opens the sliced plate in Bambu Studio on this computer, where the user looks at it and sends it to the printer. The usual way to print. Slices first when needed.',
  input: z.object({ plate: plateNumber }),
  effect: 'consequential',
  local: true,
  menu: {
    label: 'Open in Bambu Studio',
    keys: 'mod+p',
    when: () => !!app().local?.studio && itemsOn(app().project, app().plate).length > 0,
  },
  async run({ plate }, { signal }) {
    const target = plateBy(plate);
    const file = fileName('gcode.3mf', target.number);
    const { bytes } = await plateFile(target.plate.id, signal);
    signal?.throwIfAborted();
    await openInStudio(file, bytes);
    notify('Opened in Bambu Studio. Send it to the printer from there.');
    return { opened: file };
  },
});

export const listPrinters = command({
  name: 'list_printers',
  title: 'Look at the printers',
  description:
    'Lists the user’s printers: what each is doing, its nozzle, which filaments are loaded, and whether it can take the plate as it is sliced now. A loaded filament comes with the preset and colour that set_filament takes.',
  input: z.object({}),
  effect: 'none',
  untrusted: true,
  local: true,
  async run() {
    const { catalog } = loaded();
    const plate = slicedFor();
    const describe = async (p: PrinterInfo) => {
      const own = {
        name: p.name,
        ...(p.model ? { model: p.model } : {}),
        ...(p.plate ? { usual_plate: p.plate } : {}),
      };
      let status: Status;
      try {
        status = await look(p.name, true);
      } catch (e) {
        return { ...own, state: 'no answer', problem: (e as Error).message };
      }
      const { spools, locked: _, ...rest } = status;
      const nozzle = String(status.nozzle_mm ?? p.nozzle_mm ?? '');
      const preset = catalog.printers().find((q) => q.model === p.model && q.nozzle === nozzle);
      const why = obstacle(p, status, plate);
      return {
        ...own,
        ...rest,
        ...(preset ? { preset: preset.id } : {}),
        filaments: spools.map((spool) => {
          const { slot: _, id: __, ...said } = spool;
          return { ...said, ...(preset && { preset: presetFor(catalog, preset.id, spool) }) };
        }),
        takes_this_plate: !why,
        ...(why ? { why_not: why } : {}),
        can_start_prints_from_here: p.takes_jobs,
      };
    };
    return { printers: await Promise.all((app().local?.printers ?? []).map(describe)) };
  },
});

export const saveToPrinter = command({
  name: 'save_to_printer',
  title: 'Save on the printer’s SD card',
  description:
    'Puts the sliced plate on a printer’s SD card. It doesn’t start: the user does that on the printer’s display. Only when the user asked for it and it is clear which printer they mean. Slices first when needed; a large file takes a minute or more.',
  input: z.object({ printer: printerName, plate: plateNumber }),
  effect: 'consequential',
  local: true,
  async run({ printer: name, plate }, { signal }) {
    const { printer } = await taker(name);
    const target = plateBy(plate);
    const file = fileName('gcode.3mf', target.number);
    const made = await plateFile(target.plate.id, signal);
    // Slicing may have taken a while.
    const { status } = await taker(printer.name, false);
    const not = missing(needsOf(made), status);
    const { replaced } = await send(printer.name, file, made.bytes, signal);
    notify(
      `Saved on ${printer.name}${replaced ? ', over the file with that name' : ''}. Start it on the printer’s display.${not.length ? ` There is no ${not.join(' or ')} loaded yet.` : ''}`,
    );
    return {
      saved: file,
      printer: printer.name,
      ...(replaced ? { replaced_a_file_with_that_name: true } : {}),
      ...(not.length ? { not_loaded: not } : {}),
    };
  },
});

/** Someone is being asked, or what they said yes to is on its way. */
let starting = false;

export const startPrint = command({
  name: 'start_print',
  title: 'Print now',
  description:
    'Asks the user to confirm, then puts the sliced plate on the printer and starts it. Works only for printers that can_start_prints_from_here; for others use open_in_bambu_studio. Nothing happens until the user has looked at the filaments and clicked “Start printing”. Never click that for them.',
  input: z.object({ printer: printerName, plate: plateNumber }),
  effect: 'consequential',
  local: true,
  async run({ printer: name, plate }, { signal }) {
    // Otherwise someone could say yes to one and get another.
    if (starting)
      throw new Error('Another print still waits for a yes, or is on its way to the printer.');
    starting = true;
    try {
      return await askAndStart(name, plate, signal);
    } finally {
      starting = false;
    }
  },
});

async function askAndStart(name?: string, number?: number, signal?: AbortSignal) {
  const { printer } = await taker(name);
  if (!printer.takes_jobs)
    throw new Error(
      `${printer.name} isn’t set up for starting prints from here. Open the plate in Bambu Studio, or save it on the SD card and start it on the display.`,
    );
  const target = plateBy(number);
  const file = fileName('gcode.3mf', target.number);
  const made = await plateFile(target.plate.id, signal);
  // Slicing may have taken a while, and someone may have changed a spool meanwhile.
  const { status } = await taker(printer.name, false);
  const { schema, catalog } = loaded();
  const { seconds, grams } = summarize(made.result, configOf(schema, catalog, made.project));
  const needs = needsOf(made);
  signal?.throwIfAborted();
  const yes = await new Promise<Parameters<Asking['answer']>[0]>((resolve) => {
    signal?.addEventListener('abort', () => resolve(null), { once: true });
    set({
      asking: {
        printer: printer.name,
        title: `${file.replace(/\.gcode\.3mf$/, '')}, ${duration(seconds)}, ${Math.round(grams)} g`,
        plate: made.project.bedType,
        needs,
        spools: status.spools,
        slots: spoolsFor(needs, status.spools).map((s) => s?.slot ?? null),
        answer: resolve,
      },
    });
  });
  set({ asking: null });
  if (!yes) return { started: false, reason: 'The user decided against it.' };
  // The printer wants a place for every filament of the project, up to the last one it prints.
  const slots: number[] = Array(needs.at(-1)!.slot + 1).fill(-1);
  needs.forEach((need, i) => {
    slots[need.slot] = yes.slots[i];
  });
  await send(printer.name, file, made.bytes, signal);
  signal?.throwIfAborted();
  const { levelling, timelapse } = yes;
  await startOn(printer.name, { file, slots, levelling, timelapse });
  notify(`${printer.name} has started to print.`);
  return { started: true, printer: printer.name, file };
}

/** So that ⌘K finds each printer by its name. */
export function offerPrinters() {
  for (const [i, { name }] of (app().local?.printers ?? []).entries()) {
    const label = `Save on ${name}’s SD card`;
    command({
      name: `save_to_printer_${i + 1}`,
      title: label,
      description: label,
      input: z.object({}),
      effect: 'consequential',
      agent: false,
      menu: { label, when: () => itemsOn(app().project, app().plate).length > 0 },
      run: () => saveToPrinter({ printer: name }),
    });
  }
}
