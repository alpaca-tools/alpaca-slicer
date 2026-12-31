import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import {
  cube,
  difference,
  house,
  open,
  plate,
  run,
  sliced,
  start,
  still,
  table,
  test,
} from './helpers.ts';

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

test('slices for a printer of another maker, and keeps it for the next visit', async ({ page }) => {
  await start(page);
  await open(page, cube());
  await sliced(page);
  await page.getByRole('button', { name: 'A1', exact: true }).click();
  await page.keyboard.type('prusa mk4s');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Prusa MK4S' })).toBeVisible();
  await page.keyboard.press('Escape');
  await sliced(page);

  const saved = async () => {
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save for printer' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('cube.gcode');
    return readFileSync(await file.path(), 'utf8');
  };
  const gcode = await saved();
  expect(gcode).toContain('M862.3 P "MK4S"');
  expect(gcode).not.toContain('BambuStudio');

  await page.reload();
  await expect(page.getByRole('button', { name: 'Prusa MK4S' })).toBeVisible();
  await sliced(page);
  expect(await saved()).toContain('M862.3 P "MK4S"');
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

test('opens a menu at the choice, ready to type', async ({ page }) => {
  await start(page);
  await open(page, table());
  await page.getByRole('button', { name: 'PLA Basic' }).click();
  await expect(page.getByRole('radio', { name: /^Bambu PLA Basic PLA$/ })).toBeInViewport();
  await expect(page.getByPlaceholder('Find a filament')).toBeFocused();
  await page.keyboard.type('petg basic');
  await page.keyboard.press('Enter');
  const word = page.getByRole('button', { name: 'PETG Basic' });
  await expect(word).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(word).toBeFocused();
});

test('opens all settings and folds them away again', async ({ page }) => {
  await start(page);
  const source = page.getByRole('link', { name: 'Source code on GitHub' });
  await expect(source).toHaveAttribute('href', 'https://github.com/alpaca-tools/alpaca-slicer');
  await open(page, cube());
  const all = page.getByRole('button', { name: 'All settings' });
  const panel = page.locator('.settings');
  const fold = page.getByRole('button', { name: 'Fold the settings away' });
  await all.click();
  await expect(panel).toBeVisible();
  await expect(all).toBeHidden();
  await fold.click();
  await expect(panel).toBeHidden();
  // Whoever uses the keyboard comes back to where they were.
  await all.press('Enter');
  await fold.press('Enter');
  await expect(panel).toBeHidden();
  await expect(all).toBeFocused();
});

test('has an example for those without a file', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: 'Try it with an alpaca' }).click();
  await expect(page.locator('.sentence')).toContainText('no supports');
  const { plates } = await run(page, 'get_project');
  expect(plates[0].objects).toHaveLength(1);
  const [alpaca] = plates[0].objects;
  expect(alpaca).toMatchObject({ name: 'Alpaca', bottom_mm: 0 });
  // Large enough to show something, and with its brim it still fits on the smallest plate.
  expect(Math.max(...alpaca.size_mm)).toBeGreaterThan(120);
  for (const side of alpaca.size_mm) expect(side).toBeLessThanOrEqual(162);
});

/** Makes the page believe that it runs on another computer. */
const pretend = (page: Page, cores: number, memory?: number) =>
  page.addInitScript(
    ([hardwareConcurrency, deviceMemory]) => {
      // What isn't known arrives here as null.
      for (const [name, value] of Object.entries({ hardwareConcurrency, deviceMemory }))
        Object.defineProperty(Navigator.prototype, name, { get: () => value ?? undefined });
    },
    [cores, memory] as const,
  );

test('offers the detailed example to a strong computer', async ({ page }) => {
  // Not every browser tells how much memory there is.
  await pretend(page, 8);
  await start(page);
  await page.getByRole('button', { name: 'Or with a very detailed one' }).click();
  await expect(page.locator('.sentence')).toContainText('no supports');
  const { plates } = await run(page, 'get_project');
  expect(plates[0].objects).toHaveLength(1);
  const [alpaca] = plates[0].objects;
  expect(alpaca).toMatchObject({ name: 'Alpaca', bottom_mm: 0 });
  // It fills a plate of 180 × 180 mm and leaves room for the brim.
  for (const side of alpaca.size_mm) expect(side).toBeGreaterThan(140);
  for (const side of alpaca.size_mm) expect(side).toBeLessThanOrEqual(162);
});

for (const [what, cores, memory] of [
  ['few cores', 4, 16],
  ['little memory', 8, 4],
] as const)
  test(`keeps the detailed example from a computer with ${what}`, async ({ page }) => {
    await pretend(page, cores, memory);
    await start(page);
    await expect(page.getByRole('button', { name: 'Try it with an alpaca' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Or with a very detailed one' })).toBeHidden();
    await expect(run(page, 'open_detailed_example')).rejects.toThrow(/needs a stronger computer/);
  });

test('lets the layers follow the shape', async ({ page }) => {
  await start(page);
  await open(page, house());
  const plain = await run(page, 'slice');
  const word = page.getByTitle('Choose layer height and quality');
  await expect(word).toHaveText('0.20 mm');
  await word.click();
  await page.getByRole('switch', { name: 'Variable layer height' }).click();
  await expect(word).toHaveText(/^0\.1\d–0\.28 mm$/);
  const layers = async () => (await run(page, 'get_project')).plates[0].objects[0].layers.count;
  const middle = await layers();
  // Pulled to the fine end, step by step.
  await page.getByRole('slider', { name: 'Finer or faster' }).focus();
  await page.keyboard.press('Home');
  await expect.poll(layers).toBeGreaterThan(middle);
  const fine = await run(page, 'slice');
  expect(fine.layers).toBe(await layers());
  expect(fine.layers).not.toBe(plain.layers);
  expect(Math.abs(fine.filament_g / plain.filament_g - 1)).toBeLessThan(0.1);
  await page.getByRole('switch', { name: 'Variable layer height' }).click();
  await expect(word).toHaveText('0.20 mm');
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

test('gives an object, and an area in it, settings of their own', async ({ page }) => {
  await start(page);
  await open(page, cube());
  const plain = await run(page, 'slice');
  await still(page);
  await page.mouse.click(700, 380);
  const bar = page.getByRole('toolbar', { name: 'Selected object' });
  await bar.getByRole('button', { name: '…' }).click();
  await page.getByText('Own settings for this object').click();
  await page.getByLabel('Sparse infill density').fill('50');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Reset Sparse infill density' })).toBeVisible();
  const dense = await run(page, 'slice');
  expect(dense.filament_g).toBeGreaterThan(plain.filament_g * 1.3);

  await page.getByRole('button', { name: 'Other settings' }).click();
  const area = page.getByRole('toolbar', { name: 'Selected part' });
  await expect(area.getByText('22 × 22 × 7.0 mm')).toBeVisible();
  // Its top side up to where the cube ends: it stays there although the pointer goes on a little.
  const grip = page.getByRole('button', { name: 'Top', exact: true });
  await grip.waitFor();
  const top = (await grip.boundingBox())!;
  const [x, y] = [top.x + top.width / 2, top.y + top.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  const parts = async () => (await run(page, 'get_project')).plates[0].objects[0].parts;
  let dy = 0;
  await expect
    .poll(
      async () => {
        // Steps that are too small to jump over the place where it is held.
        dy += 5;
        await page.mouse.move(x, y - dy);
        const { center_mm, size_mm } = (await parts())[1];
        return center_mm[2] + size_mm[2] / 2;
      },
      { intervals: [10], timeout: 30_000 },
    )
    .toBe(20);
  await page.mouse.move(x, y - dy - 1);
  await page.mouse.up();
  expect((await parts())[1]).toMatchObject({ type: 'modifier', center_mm: [128, 128, 13.25] });

  await area.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel('Wall loops').fill('6');
  await page.keyboard.press('Enter');
  await expect(area.getByRole('button', { name: '1 own setting' })).toBeVisible();
  await page.keyboard.press('Escape');
  const walls = await run(page, 'slice');
  expect(walls.filament_g).toBeGreaterThan(dense.filament_g);

  await area.getByRole('button', { name: 'Area' }).click();
  await page.getByRole('radio', { name: /^Hole/ }).click();
  await page.keyboard.press('Escape');
  // A hole as wide as the cube leaves only what is under it.
  await expect.poll(async () => (await run(page, 'slice')).height_mm).toBeLessThan(7);
  await page.keyboard.press('Backspace');
  await expect(bar).toBeVisible();
  expect((await run(page, 'slice')).filament_g).toBeCloseTo(dense.filament_g, 1);
});

test('makes a spot stronger with a click', async ({ page }) => {
  await start(page);
  await open(page, cube());
  const plain = await run(page, 'slice');
  await still(page);
  await page.mouse.click(700, 380);
  await page.getByRole('button', { name: 'Strengthen' }).click();
  const bar = page.getByRole('toolbar', { name: 'Strengthen' });
  await expect(bar.getByText('Click where it has to be stronger.')).toBeVisible();

  const spots = async () =>
    (await run(page, 'get_project')).plates[0].objects[0].parts.slice(1) as Array<{
      name: string;
      size_mm: number[];
      center_mm: number[];
      settings: Record<string, string>;
    }>;
  await page.mouse.click(640, 375);
  await expect(bar.getByText('9 mm')).toBeVisible();
  await page.mouse.click(740, 360);
  await expect(page.getByRole('button', { name: 'Strong spot 2' })).toBeVisible();
  const before = await spots();
  expect(before.map((s) => s.name)).toEqual(['Strong spot 1', 'Strong spot 2']);
  for (const { size_mm, settings } of before) {
    expect(size_mm).toEqual([9, 9, 9]);
    expect(settings).toEqual({ sparse_infill_density: '100%' });
  }

  // Each one is changed by itself.
  await page.getByRole('button', { name: 'Strong spot 1' }).click();
  await bar.getByRole('slider', { name: 'Size' }).fill('70');
  await bar.getByText('50 %').click();
  await expect.poll(async () => (await spots())[0].settings.sparse_infill_density).toBe('50%');
  expect((await spots())[0].size_mm[0]).toBeGreaterThan(12);
  expect((await spots())[1]).toEqual(before[1]);

  const number = (await page.getByRole('button', { name: 'Strong spot 2' }).boundingBox())!;
  const [x, y] = [number.x + number.width / 2, number.y + number.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 5, y + 30, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => (await spots())[1].center_mm[2])
    .toBeLessThan(before[1].center_mm[2] - 1);

  await bar.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: '2 strong spots' })).toBeVisible();
  const strong = await run(page, 'slice');
  expect(strong.filament_g).toBeGreaterThan(plain.filament_g * 1.03);
});

test('makes what is around a hole stronger with a click into it', async ({ page }) => {
  await start(page);
  await open(page, plate());
  const plain = await run(page, 'slice');
  await still(page);
  await page.keyboard.press('s');
  const spot = async () => {
    const [, ...spots] = (await run(page, 'get_project')).plates[0].objects[0].parts;
    return spots.map((s: { center_mm: number[]; size_mm: number[] }) => [
      s.center_mm,
      s.size_mm[0],
    ]);
  };

  // The wall of the bore is seen from here, and the bed from above.
  await page.mouse.click(640, 262);
  await expect.poll(spot).toEqual([[[128, 128, 4], 20]]);
  expect((await run(page, 'slice')).filament_g).toBeGreaterThan(plain.filament_g * 1.1);
  await run(page, 'undo');
  await page.keyboard.press('1');
  await still(page);
  await page.mouse.click(640, 300);
  await expect.poll(spot).toEqual([[[128, 128, 4], 20]]);

  // It can be moved away from there and back.
  const number = page.getByRole('button', { name: 'Strong spot 1' });
  const drag = async (x: number, y: number) => {
    const { x: left, y: top, width, height } = (await number.boundingBox())!;
    const [from, to] = [left + width / 2, top + height / 2];
    await page.mouse.move(from, to);
    await page.mouse.down();
    await page.mouse.move(from + x, to + y, { steps: 5 });
    await page.mouse.up();
  };
  await drag(120, 60);
  await expect.poll(async () => (await spot())[0][0][0]).toBeGreaterThan(136);
  await drag(-110, -70);
  await expect.poll(spot).toEqual([[[128, 128, 4], 20]]);
});

test('puts objects on one plate, or on several', async ({ page }) => {
  await start(page);
  const plates = page.getByRole('group', { name: 'Plates' });
  const tab = (number: number) =>
    plates.getByRole('button', { name: `Plate ${number}`, exact: true });
  const moveTo = async (name: string) => {
    await page.getByRole('button', { name: '…' }).click();
    await page.getByRole('dialog').getByRole('button', { name, exact: true }).click();
  };
  const onThem = async (): Promise<string[][]> =>
    (await run(page, 'get_project')).plates.map((p: { objects: { name: string }[] }) =>
      p.objects.map((o) => o.name),
    );
  await expect(plates).toBeHidden();
  await open(page, cube());
  await open(page, table(), 'Add file');
  await expect.poll(onThem).toEqual([['cube', 'table']]);

  // One of them goes to a plate of its own, which is sliced and saved by itself.
  await moveTo('New plate');
  await expect.poll(onThem).toEqual([['cube'], ['table']]);
  await expect(tab(2)).toHaveAttribute('aria-pressed', 'true');
  await sliced(page);
  const save = page.getByRole('button', { name: 'Save for printer' });
  for (const number of [2, 1]) {
    await tab(number).click();
    const download = page.waitForEvent('download');
    await save.click();
    expect((await download).suggestedFilename()).toBe(`cube-plate-${number}.gcode.3mf`);
  }

  // An empty one takes the next file.
  await plates.getByRole('button', { name: 'Add a plate' }).click();
  await open(page, house());
  await expect.poll(onThem).toEqual([['cube'], ['table'], ['house']]);
  await plates.getByRole('button', { name: 'Remove Plate 3' }).click();
  await expect.poll(onThem).toEqual([['cube'], ['table']]);
  await expect(tab(2)).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(onThem).toEqual([['cube'], ['table'], ['house']]);

  // Back together, without one on top of the other.
  await tab(2).click();
  await page.keyboard.press('ControlOrMeta+a');
  await moveTo('Plate 1');
  await expect.poll(onThem).toEqual([['cube', 'table'], [], ['house']]);
  await plates.getByRole('button', { name: 'Arrange' }).click();
  await sliced(page);
  await expect(page.getByRole('alert')).toBeHidden();
});

test('takes along what is in an object when it moves or grows', async ({ page }) => {
  await start(page);
  await open(page, cube());
  await run(page, 'strengthen', { center_mm: [124, 119, 14], size_mm: 10 });
  await run(page, 'add_part', { type: 'negative', size_mm: [4, 4, 30], center_mm: [133, 128, 10] });
  type Part = { name: string; center_mm: number[]; size_mm: number[] };
  const parts = async (): Promise<Part[]> =>
    (await run(page, 'get_project')).plates[0].objects[0].parts;
  /** How far the areas are from the middle of the cube, in cubes. */
  const inside = async () => {
    const [body, ...areas] = await parts();
    return areas.map((a) =>
      a.center_mm.map((v, i) => Number(((v - body.center_mm[i]) / body.size_mm[i]).toFixed(2))),
    );
  };
  const before = await inside();
  await run(page, 'select_objects', { objects: ['cube'] });
  await still(page);

  // What shows while it is dragged is what is there afterwards.
  const picture = () => page.screenshot({ clip: { x: 240, y: 80, width: 800, height: 500 } });
  const at = await picture();
  await page.mouse.move(700, 380);
  await page.mouse.down();
  await page.mouse.move(760, 400, { steps: 6 });
  await still(page);
  const dragged = await picture();
  await page.mouse.up();
  await still(page);
  expect(await difference(page, at, dragged)).toBeGreaterThan(0.02);
  expect(await difference(page, dragged, await picture())).toBeLessThan(0.002);
  expect(await inside()).toEqual(before);

  // The same for the cube as a part of the object, with the dots on its sides.
  await page.getByRole('button', { name: '…' }).click();
  await page.locator('.options').getByRole('button', { name: 'cube' }).click();
  await expect(page.getByRole('toolbar', { name: 'Selected part' })).toBeVisible();
  const dot = (await page.getByRole('button', { name: 'Top', exact: true }).boundingBox())!;
  const [x, y] = [dot.x + dot.width / 2, dot.y + dot.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 40, { steps: 5 });
  await still(page);
  const grown = await picture();
  await page.mouse.up();
  await still(page);
  expect(await difference(page, grown, await picture())).toBeLessThan(0.002);
  const [body, spot] = await parts();
  expect(body.size_mm[2]).toBeGreaterThan(21);
  expect(spot.size_mm[2]).toBeCloseTo(body.size_mm[2] / 2, 1);
  expect(await inside()).toEqual(before);
});

test('cuts an object in two with the mouse', async ({ page }) => {
  await start(page);
  await open(page, cube());
  await still(page);
  await page.mouse.click(700, 380);
  await page.keyboard.press('c');
  const bar = page.getByRole('toolbar', { name: 'Cut' });
  const place = bar.getByLabel('Place of the cut');
  await expect(place).toHaveValue('10');

  const grip = (await page.getByRole('button', { name: 'Move the cut' }).boundingBox())!;
  const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 60, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Number(await place.inputValue())).toBeGreaterThan(12);
  await place.fill('6');
  await page.keyboard.press('Enter');

  await bar.getByRole('button', { name: 'No connectors' }).click();
  await page.getByRole('radio', { name: /^Loose pins/ }).click();
  await page.keyboard.press('Escape');
  await bar.getByRole('button', { name: /^\d pins$/ }).waitFor();
  await bar.getByRole('button', { name: 'Cut', exact: true }).click();

  const names = async () =>
    (await run(page, 'get_project')).plates[0].objects.map((o: { name: string }) => o.name).sort();
  await expect.poll(names).toEqual(['cube bottom', 'cube pins', 'cube top']);
  const result = await run(page, 'slice');
  expect(result.height_mm).toBe(14);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(names).toEqual(['cube']);
});

test('says why a plate can’t be printed, and helps', async ({ page }) => {
  await start(page);
  const problem = page.locator('.result.problem');
  const helped = () => expect(page.locator('.result')).toContainText('Takes', { timeout: 30_000 });

  await run(page, 'add_shape', { shape: 'cone', size_mm: [20, 20, 20] });
  await run(page, 'rotate_objects', { axis: 'x', degrees: 180 });
  await expect(problem).toContainText('Cone hardly touches the plate', { timeout: 30_000 });
  await problem.getByRole('button', { name: 'Turn on supports' }).click();
  await helped();

  await run(page, 'new_project');
  await run(page, 'add_shape', { shape: 'box', size_mm: [300, 40, 10] });
  await expect(problem).toContainText('Box is too large');
  await problem.getByRole('button', { name: 'Cut it in two' }).click();
  await page.getByRole('button', { name: 'Cut', exact: true }).click();
  await helped();
  expect((await run(page, 'get_project')).plates[0].objects).toHaveLength(2);

  await run(page, 'choose_plate_type', { plate_type: 'Engineering Plate' });
  await expect(problem).toContainText('PLA Basic can’t be printed on the Engineering Plate');
  await problem.getByRole('button', { name: 'Use the Textured PEI Plate' }).click();
  await helped();
});

test('prints supports only where they are painted', async ({ page }) => {
  await start(page);
  await open(page, table());
  await page.getByRole('button', { name: 'no supports' }).click();
  await page.getByRole('radio', { name: /^Only where marked/ }).click();
  await expect(page.getByRole('toolbar', { name: 'Paint' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'No support' })).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  await run(page, 'change_settings', { settings: { support_type: 'normal(manual)' } });
  expect(await run(page, 'slice')).toMatchObject({ has_supports: false });
  const left = { min: [100, 100, 9], max: [120, 160, 11] };
  await run(page, 'paint_supports', { mark: 'support', facing: 'down', box: left });
  const some = await run(page, 'slice');
  expect(some.has_supports).toBe(true);
  await run(page, 'change_settings', { settings: { support_type: 'normal(auto)' } });
  expect((await run(page, 'slice')).filament_g).toBeGreaterThan(some.filament_g + 0.1);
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

test('works where the browser may not keep anything', async ({ page }) => {
  await page.addInitScript(() => {
    const no = () => {
      throw new DOMException('Access is denied for this document.', 'SecurityError');
    };
    for (const kind of ['localStorage', 'sessionStorage', 'indexedDB', 'caches'])
      Object.defineProperty(window, kind, { get: no });
    navigator.serviceWorker.register = async () => no();
  });
  await start(page);
  await open(page, cube());
  await run(page, 'change_settings', { settings: { wall_loops: 4 } });
  await sliced(page);
  await expect(page.getByRole('button', { name: '4 walls' })).toBeVisible();
});

test('offers its commands to agents', async ({ page }) => {
  await start(page);
  const names: string[] = await page.evaluate(async () =>
    (await (document as any).modelContext.getTools()).map((t: any) => t.name),
  );
  expect(names).toEqual(
    expect.arrayContaining(['slicer_open_model', 'slicer_change_settings', 'slicer_slice']),
  );
  // Those need the server that runs on the user's own computer.
  expect(names.filter((n) => /printers$|_to_printer|_print$|studio/.test(n))).toEqual([]);
  const call = (name: string, input: unknown = {}) =>
    page.evaluate(
      async ([n, i]) => {
        const context = (document as any).modelContext;
        const tool = (await context.getTools()).find((t: any) => t.name === n);
        return JSON.parse(await context.executeTool(tool, i));
      },
      [name, input] as const,
    );
  await call('slicer_add_shape', { shape: 'box', size_mm: [20, 20, 20] });
  const wrong = await call('slicer_change_settings', { settings: { wall_loop: 3 } });
  expect(wrong.error).toContain('wall_loops');
  await call('slicer_change_settings', { settings: { wall_loops: 3 } });
  expect(await call('slicer_slice')).toMatchObject({ ok: true, layers: 100 });
});
