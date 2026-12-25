import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { cube, open, run, start, table, test } from './helpers.ts';

test('opens a file, slices it with threads and saves it for the printer', async ({ page }) => {
  await start(page);
  await open(page, cube());
  const takes = page.getByText(/^Takes/);
  await takes.waitFor({ timeout: 60_000 });
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);

  await page.getByRole('radio', { name: 'Layers' }).click();
  await expect(page.getByText('100 of 100')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Outer wall' })).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save for printer' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('cube.gcode.3mf');
  const parts = unzipSync(new Uint8Array(readFileSync(await file.path())));
  const gcode = strFromU8(parts['Metadata/plate_1.gcode']);
  expect(gcode).toContain('; total layer number: 100');
  expect(strFromU8(parts['Metadata/slice_info.config'])).toContain('printer_model_id');
  expect(parts['Metadata/plate_1.png'].length).toBeGreaterThan(1000);
});

test('a changed word changes the print', async ({ page }) => {
  await start(page);
  await open(page, table());
  await page.getByText(/^Takes/).waitFor({ timeout: 60_000 });
  const before = await run(page, 'slice');
  await page.getByRole('button', { name: 'no supports' }).click();
  await page.getByRole('radio', { name: /^Tree/ }).click();
  await expect(page.getByRole('button', { name: /tree supports/ })).toBeVisible();
  const after = await run(page, 'slice');
  expect(before.has_supports).toBe(false);
  expect(after.has_supports).toBe(true);
  expect(after.filament_g).toBeGreaterThan(before.filament_g);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByRole('button', { name: 'no supports' })).toBeVisible();
});

test('starts and slices offline on the second visit', async ({ page, context }) => {
  await start(page);
  await open(page, cube());
  await page.getByText(/^Takes/).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500); // The project is kept a moment after each change.
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('button', { name: 'cube' }).waitFor();
  await page.getByText(/^Takes/).waitFor({ timeout: 60_000 });
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
});

test.describe('without a service worker', () => {
  test.use({ serviceWorkers: 'block' });
  test('slices with one thread', async ({ page }) => {
    await start(page);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(false);
    await open(page, cube());
    const sliced = await run(page, 'slice');
    expect(sliced).toMatchObject({ ok: true, layers: 100 });
  });
});

test('offers its commands to agents', async ({ page }) => {
  await page.addInitScript(() => {
    const tools: any[] = [];
    (window as any).tools = tools;
    Object.defineProperty(document, 'modelContext', {
      value: { registerTool: (t: any) => tools.push(t) },
    });
  });
  await start(page);
  const names: string[] = await page.evaluate(() => (window as any).tools.map((t: any) => t.name));
  expect(names).toEqual(
    expect.arrayContaining(['slicer_open_model', 'slicer_change_settings', 'slicer_slice']),
  );
  const call = (name: string, input: unknown = {}) =>
    page.evaluate(
      async ([n, i]) => {
        const tool = (window as any).tools.find((t: any) => t.name === n);
        const r = await tool.execute(i);
        return { error: !!r.isError, text: r.content[0].text as string };
      },
      [name, input] as const,
    );
  await call('slicer_add_shape', { shape: 'box', size_mm: [20, 20, 20] });
  const wrong = await call('slicer_change_settings', { settings: { wall_loop: 3 } });
  expect(wrong).toMatchObject({ error: true });
  expect(wrong.text).toContain('wall_loops');
  await call('slicer_change_settings', { settings: { wall_loops: 3 } });
  const sliced = JSON.parse((await call('slicer_slice')).text);
  expect(sliced).toMatchObject({ ok: true, layers: 100 });
});
