/** The app as `npm start` serves it, with a Bambu Studio and printers that only exist here. */
import { readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import type { Printer } from '../packages/local/src/printers.ts';
import { createApp, type World } from '../packages/local/src/server.ts';
import type { Spool, Start } from '../packages/local/src/types.ts';
import { testDoors } from '../packages/local/test/doors.ts';
import { test as base, cube, open, run, sliced, start } from './helpers.ts';

const printer = (name: string, model: string, more = {}): Printer => ({
  name,
  model: `Bambu Lab ${model}`,
  host: 'secret',
  serial: 'secret',
  access_code: 'secret',
  ...more,
});
const spool = (slot: number, color: string): Spool => ({
  slot,
  place: `slot ${slot + 1}`,
  type: 'PLA',
  name: 'PLA Basic',
  id: 'GFA00',
  color,
});

interface Bench {
  /** Files that Bambu Studio was asked to open. */
  opened: string[];
  cards: Map<string, Uint8Array>;
  jobs: Array<Start & { on: string }>;
  /** Files stay on their way until it is called. */
  arrive?: () => void;
  slow: boolean;
}

const test = base.extend<{ bench: Bench }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the pattern
  bench: async ({}, use) => use({ opened: [], cards: new Map(), jobs: [], slow: false }),
  baseURL: async ({ bench }, use) => {
    const world: World = {
      dist: join(import.meta.dirname, '../apps/web/dist'),
      studio: {
        open: async (file) => {
          bench.opened.push(file);
        },
      },
      printers: () => [
        printer('a1', 'A1'),
        printer('mini', 'A1 mini'),
        printer('lan', 'A1', { developer_mode: true }),
      ],
      status: async () => ({
        state: 'ready',
        nozzle_mm: 0.4,
        spools: [spool(0, '#FEC600'), spool(1, '#000000')],
      }),
      save: async (p, name, bytes, { progress, signal }) => {
        progress(40);
        if (bench.slow)
          await new Promise<void>((resolve, reject) => {
            bench.arrive = resolve;
            signal.addEventListener('abort', () => reject(new Error('Cancelled')));
          });
        const key = `${p.name}: ${name}`;
        const replaced = bench.cards.has(key);
        bench.cards.set(key, bytes);
        return { replaced };
      },
      start: async (p, job) => {
        bench.jobs.push({ on: p.name, ...job });
      },
    };
    const server = createApp(world, testDoors());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    await use(`http://localhost:${(server.address() as AddressInfo).port}/`);
    server.closeAllConnections();
    server.close();
    for (const file of bench.opened) rmSync(resolve(file, '../..'), { recursive: true });
  },
});

const gcodeIn = (file: Uint8Array) => strFromU8(unzipSync(file)['Metadata/plate_1.gcode']);
const ways = (page: Page) => page.locator('.primary.more').click();

test('opens the plate in Bambu Studio', async ({ page, bench }) => {
  await start(page);
  await open(page, cube());
  await sliced(page);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await page.getByRole('button', { name: 'Open in Bambu Studio' }).click();
  await expect(page.getByText('Send it to the printer from there')).toBeVisible();
  expect(bench.opened).toHaveLength(1);
  expect(bench.opened[0]).toMatch(/[\\/]cube\.gcode\.3mf$/);
  expect(gcodeIn(readFileSync(bench.opened[0]))).toContain('; total layer number: 100');
});

test('saves the plate on a printer, or stops halfway', async ({ page, bench }) => {
  await start(page);
  await open(page, cube());
  await sliced(page);
  await ways(page);
  await expect(
    page.getByRole('button', { name: /mini’s SD card sliced for the A1/ }),
  ).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Print on a1' })).toHaveCount(0);
  bench.slow = true;
  await page.getByRole('button', { name: /^Save on a1’s SD card start it there/ }).click();
  await expect(page.getByText('Saving on a1, 40 %')).toBeVisible();
  await page.getByRole('button', { name: '×' }).click();
  await expect(page.getByRole('button', { name: 'Open in Bambu Studio' })).toBeVisible();
  expect(bench.cards.size).toBe(0);
  bench.slow = false;
  expect(await run(page, 'save_to_printer', { printer: 'a1' })).toEqual({
    saved: 'cube.gcode.3mf',
    printer: 'a1',
  });
  await expect(page.getByText('Saved on a1. Start it on the printer’s display.')).toBeVisible();
  expect([...bench.cards.keys()]).toEqual(['a1: cube.gcode.3mf']);
  expect(gcodeIn(bench.cards.get('a1: cube.gcode.3mf')!)).toContain('; total layer number: 100');
  // Once more, over the first. It says so.
  await run(page, 'save_to_printer', { printer: 'a1' });
  await expect(page.getByText('Saved on a1, over the file with that name.')).toBeVisible();
  expect(bench.jobs).toEqual([]);
});

test('starts a print only when a person has looked and clicked', async ({ page, bench }) => {
  await start(page);
  await open(page, cube());
  await run(page, 'set_filament', { number: 1, color: '#101010' });
  await run(page, 'set_filament', { number: 2, color: '#FFD000' });
  await run(page, 'add_shape', { shape: 'box' });
  await run(page, 'assign_filament', { filament: 2 });
  await sliced(page);
  await ways(page);
  await page.getByRole('button', { name: /^Print on lan/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Print on lan?' });
  // The black spool for the black cube, although it is the second one.
  await expect(dialog.getByLabel('Filament 1, PLA')).toHaveValue('1');
  await expect(dialog.getByLabel('Filament 2, PLA')).toHaveValue('0');
  const go = dialog.getByRole('button', { name: 'Start printing' });
  await go.evaluate((button: HTMLButtonElement) => button.click());
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(bench.cards.size).toBe(0);

  await ways(page);
  await page.getByRole('button', { name: /^Print on lan/ }).click();
  await dialog.getByRole('switch', { name: 'Record a timelapse' }).click();
  await go.click();
  await expect(page.getByText('lan has started to print')).toBeVisible();
  const [file] = bench.cards.keys();
  expect(bench.jobs).toEqual([
    { on: 'lan', file: file.replace('lan: ', ''), slots: [1, 0], levelling: true, timelapse: true },
  ]);
  // Where the owner hasn't allowed it, not even an agent gets that far.
  await expect(run(page, 'start_print', { printer: 'a1' })).rejects.toThrow(/isn’t set up/);
});

test('asks about one print at a time', async ({ page, bench }) => {
  await start(page);
  await open(page, cube());
  const first = run(page, 'start_print', { printer: 'lan' });
  const second = run(page, 'start_print', { printer: 'lan' });
  await expect(second).rejects.toThrow('Another print still waits');
  await page.getByRole('button', { name: 'Start printing' }).click();
  expect(await first).toMatchObject({ started: true, printer: 'lan' });
  expect(bench.jobs).toHaveLength(1);
  // And the next one after it.
  const third = run(page, 'start_print', { printer: 'lan' });
  await page.getByRole('dialog', { name: 'Print on lan?' }).waitFor();
  await page.keyboard.press('Escape');
  expect(await third).toMatchObject({ started: false });
  expect(bench.jobs).toHaveLength(1);
});

test('saves two plates that are wanted at once', async ({ page, bench }) => {
  await start(page);
  await open(page, cube());
  await run(page, 'add_shape', { shape: 'box', size_mm: [30, 30, 5] });
  await run(page, 'move_to_plate', { number: 2 });
  const saved = await Promise.all(
    [2, 1, 2].map((plate) => run(page, 'save_to_printer', { printer: 'a1', plate })),
  );
  expect(saved.map((s) => s.saved)).toEqual([
    'cube-plate-2.gcode.3mf',
    'cube-plate-1.gcode.3mf',
    'cube-plate-2.gcode.3mf',
  ]);
  const layers = [1, 2].map((n) => {
    const gcode = gcodeIn(bench.cards.get(`a1: cube-plate-${n}.gcode.3mf`)!);
    return /; total layer number: (\d+)/.exec(gcode)?.[1];
  });
  expect(layers).toEqual(['100', '25']);
});

test('stops the files that wait as well', async ({ page, bench }) => {
  await start(page);
  await open(page, cube());
  await sliced(page);
  bench.slow = true;
  const save = () =>
    run(page, 'save_to_printer', { printer: 'a1' }).then(
      () => 'saved',
      (e: Error) => e.message,
    );
  const all = [save(), save(), save()];
  await expect(page.getByText('Saving on a1, 40 %, 2 more waiting')).toBeVisible();
  await page.getByTitle('Stop all').click();
  for (const how of await Promise.all(all)) expect(how).toContain('Cancelled');
  await expect(page.getByRole('button', { name: 'Open in Bambu Studio' })).toBeVisible();
  expect(bench.cards.size).toBe(0);
  // The next one goes as if nothing had been.
  bench.slow = false;
  expect(await save()).toBe('saved');
  expect(bench.cards.size).toBe(1);
});

test('calls off one that waits at once, and leaves the others alone', async ({ page, bench }) => {
  await start(page);
  await open(page, cube());
  await sliced(page);
  bench.slow = true;
  const first = run(page, 'save_to_printer', { printer: 'a1' });
  await expect(page.getByText('Saving on a1, 40 %')).toBeVisible();
  // As when an agent doesn't want it any more, which only a signal can say.
  const second = page.evaluate(async () => {
    const stop = new AbortController();
    const { alpaca } = window as any;
    (window as any).callOff = () => stop.abort();
    const work = alpaca.run('save_to_printer', { printer: 'a1' }, { signal: stop.signal });
    return work.catch((e: Error) => e.message);
  });
  await expect(page.getByText('1 more waiting')).toBeVisible();
  await page.evaluate(() => (window as any).callOff());
  expect(await second).toBe('Cancelled');
  await expect(page.getByText('Saving on a1, 40 %')).toBeVisible();
  await expect(page.getByText('more waiting')).toHaveCount(0);
  bench.arrive!();
  expect(await first).toMatchObject({ saved: 'cube.gcode.3mf' });
  expect(bench.cards.size).toBe(1);
});

test('knows what is loaded', async ({ page }) => {
  await start(page);
  await open(page, cube());
  await page.getByRole('button', { name: 'PLA Basic' }).click();
  await page.getByRole('group', { name: 'Loaded in a1' }).getByTitle('PLA Basic, slot 1').click();
  const { filaments } = await run(page, 'get_project');
  expect(filaments[0].color).toBe('#FEC600');
  const { printers } = await run(page, 'list_printers');
  expect(printers.map((p: any) => [p.name, p.takes_this_plate, p.why_not])).toEqual([
    ['a1', true, undefined],
    ['mini', false, 'sliced for the A1'],
    ['lan', true, undefined],
  ]);
  expect(printers[0].filaments[0]).toMatchObject({
    preset: 'Bambu PLA Basic @BBL A1',
    color: '#FEC600',
  });
  expect(JSON.stringify(printers)).not.toContain('secret');
});
