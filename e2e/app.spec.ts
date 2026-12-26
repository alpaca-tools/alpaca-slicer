import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { cube, open, run, sliced, start, still, table, test } from './helpers.ts';

test('opens a file, slices it with threads and saves it for the printer', async ({ page }) => {
  await start(page);
  await open(page, cube());
  await sliced(page);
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
  await sliced(page);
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

test('paints with the mouse and prints in both colours', async ({ page }) => {
  await start(page);
  await open(page, cube());
  await page.keyboard.press('p');
  await expect(page.getByRole('toolbar', { name: 'Paint' })).toBeVisible();
  const filaments = async () => (await run(page, 'get_project')).plates[0].objects[0].filaments;
  // The cube stands in the middle of the view once it is still.
  await still(page);
  await page.mouse.move(600, 380);
  await page.mouse.down();
  await page.mouse.move(690, 370, { steps: 8 });
  expect(await filaments()).toEqual([1]);
  await page.mouse.up();
  await expect.poll(filaments).toEqual([1, 2]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(filaments).toEqual([1]);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  const result = await run(page, 'slice');
  expect(result.per_filament).toHaveLength(2);
  expect(result.filament_changes.count).toBeGreaterThan(1);
  await expect(page.getByText(/filament changes/)).toBeVisible();
});

test('goes on in another colour from a layer up, and pauses', async ({ page }) => {
  await start(page);
  await open(page, cube());
  await page.getByRole('radio', { name: 'Layers' }).click();
  await expect(page.getByText('100 of 100')).toBeVisible();
  await run(page, 'show_layers', { layer: 51 });
  await page.getByRole('button', { name: '10.20 mm' }).click();
  await page.getByRole('button', { name: 'Another colour' }).click();
  await expect(page.getByRole('button', { name: /filament 2/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await run(page, 'show_layers', { layer: 76 });
  await page.getByRole('button', { name: '15.20 mm' }).click();
  await page.getByRole('switch', { name: /Pause here/ }).click();
  await sliced(page);
  await expect(page.getByText(/Pauses at 15 mm/)).toBeVisible();
  expect((await run(page, 'get_project')).plates[0].layer_events).toEqual([
    { layer: 51, height_mm: 10, action: 'filament', filament: 2 },
    { layer: 76, height_mm: 15, action: 'pause' },
  ]);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save for printer' }).click();
  const parts = unzipSync(new Uint8Array(readFileSync(await (await download).path())));
  const layers = strFromU8(parts['Metadata/plate_1.gcode']).split('; CHANGE_LAYER\n');
  const having = (what: RegExp) => layers.flatMap((l, i) => (what.test(l) ? [i] : []));
  expect(having(/^T1$/m)).toEqual([51]);
  expect(having(/^M400 U1/m)).toEqual([76]);
});

test('starts and slices offline on the second visit', async ({ page, context }) => {
  await start(page);
  await open(page, cube());
  await sliced(page);
  await page.waitForTimeout(1500); // The project is kept a moment after each change.
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('button', { name: 'cube' }).waitFor();
  await sliced(page);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
});

test.describe('without a service worker', () => {
  test.use({ serviceWorkers: 'block' });
  test('slices with one thread', async ({ page }) => {
    await start(page);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(false);
    await open(page, cube());
    const result = await run(page, 'slice');
    expect(result).toMatchObject({ ok: true, layers: 100 });
  });

  test('shows a change at once and the exact result afterwards', async ({ page }) => {
    // Holds the exact engine back, so that only the quick one can answer. A service worker would fetch
    // it past the route.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/engine\/.*\.wasm/, async (route) => {
      await held;
      await route.continue();
    });
    await start(page);
    await open(page, table());
    await expect(page.getByText(/^Takes about .* min and .* g\.$/)).toBeVisible();
    await page.getByRole('radio', { name: 'Layers' }).click();
    await expect(page.getByText('70 of 70')).toBeVisible();
    await expect(page.getByText('Quick preview. The exact one follows.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Support', exact: true })).toBeHidden();

    await page.getByRole('button', { name: 'no supports' }).click();
    await page.getByRole('radio', { name: /^Tree/ }).click();
    await expect(page.getByText(/not counting supports\.$/)).toBeVisible();
    await expect(page.getByText('Only the exact one shows supports.')).toBeVisible();
    await run(page, 'change_settings', { settings: { support_type: 'normal(auto)' } });
    await expect(page.getByRole('button', { name: 'Support', exact: true })).toBeVisible();
    await expect(page.getByText('Quick preview. The exact one follows.')).toBeVisible();

    release();
    await sliced(page);
    await expect(page.getByText(/Quick preview/)).toBeHidden();
    // The exact one also knows how long it takes.
    await expect(page.getByRole('button', { name: /^Support .* min$/ })).toBeVisible();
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
  const result = JSON.parse((await call('slicer_slice')).text);
  expect(result).toMatchObject({ ok: true, layers: 100 });
});
