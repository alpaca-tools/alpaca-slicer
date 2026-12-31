/** The plate in the chat, as it is packed, in a page that does what programs with a chat do. */
import { feature, type Toolpath, TRAVEL } from '@alpaca/formats';
import { expect, test as loud, type Page } from '@playwright/test';
import { type PlateView, packMesh, packPath, snap } from '../apps/web/src/plate/pack.ts';
import { shapeMesh } from '../apps/web/src/project/shapes.ts';
import { buildPlate } from '../scripts/build-plate.ts';
import { buildChat, openChat } from './chat.ts';
import { difference, test } from './helpers.ts';

// Small, because drawing takes long without a graphics card.
test.use({ viewport: { width: 480, height: 640 } });

let pages: { chat: string; view: string };
test.beforeAll(async () => {
  const [chat, view] = await Promise.all([buildChat(), buildPlate()]);
  pages = { chat, view: view.html };
});

// ---- a plate ----

const LAYERS = 20;
const [OUTER, INFILL] = [feature('Outer wall'), feature('Sparse infill')];

/** A square of 20 mm, the upper half of it in the second filament. */
function pathOf(): Toolpath {
  const layers = Array.from({ length: LAYERS }, (_, i) => {
    const z = (i + 1) * 0.5;
    const tool = i < LAYERS / 2 ? 0 : 1;
    const at = (x: number, y: number, kind: number) => ({ x: 118 + x, y: 118 + y, z, kind, tool });
    return [
      at(0, 0, TRAVEL),
      ...[at(20, 0, OUTER), at(20, 20, OUTER), at(0, 20, OUTER), at(0, 0, OUTER)],
      at(1, 1, TRAVEL),
      ...[at(19, 19, INFILL), at(19, 1, TRAVEL), at(1, 19, INFILL)],
    ];
  });
  const moves = [{ x: 0, y: 0, z: 0.5, kind: TRAVEL, tool: 0 }, ...layers.flat()];
  const fill = (v: number) => new Float32Array(moves.length).fill(v);
  return {
    count: moves.length,
    positions: Float32Array.from(moves.flatMap(({ x, y, z }) => [x, y, z])),
    feature: Uint8Array.from(moves, (m) => m.kind),
    tool: Uint8Array.from(moves, (m) => m.tool),
    ...{ width: fill(0.8), height: fill(0.5), speed: fill(100) },
    layerStart: Uint32Array.from({ length: LAYERS + 1 }, (_, i) => 1 + i * layers[0].length),
    layerZ: Float32Array.from(layers, ([m]) => m.z),
    layerSeconds: new Float32Array(LAYERS),
  };
}

function plateOf(more: Partial<PlateView> = {}): PlateView {
  const { positions, indices } = shapeMesh('box', [20, 20, 10]);
  const corners = Float32Array.from(
    [...indices].flatMap((v) => [...positions.subarray(v * 3, v * 3 + 3)]),
  );
  const grid = { min: [-10, -10, -10] as [number, number, number], step: 0.01 };
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 128, 128, 5, 1];
  const orange = 'light-dark(#ff6a3d, #ff6a3d)';
  return {
    ...{ version: 1, plate: 1, plates: 1, name: 'Box' },
    accent: { thread: orange, button: orange, onButton: 'light-dark(#1f1a38, #1f1a38)' },
    bed: { width: 256, depth: 256, height: 256, type: 'Textured PEI Plate' },
    filaments: [
      { color: '#ff6a3d', name: 'PLA Basic' },
      { color: '#2850e0', name: 'PLA Matte' },
    ],
    meshes: [packMesh(snap(corners, grid), grid)],
    bodies: [{ mesh: 0, matrix, color: '#ff6a3d' }],
    pauses: [],
    ...more,
  };
}

const slicedPlate = () =>
  plateOf({
    path: packPath(pathOf()),
    result: { ok: true, print_time: '47 min', filament_g: 11.33 } as PlateView['result'],
  });

// ---- the program ----

const PIECE = 300;
const text = (said: unknown, isError = false) => ({
  content: [{ type: 'text', text: typeof said === 'string' ? said : JSON.stringify(said) }],
  isError,
});
type Answer = ReturnType<typeof text>;

/** The tools as the program has them, with one plate after the other. */
class Program {
  readonly calls: Array<{ tool: string; input: any }> = [];
  /** Answers instead, when it says something. */
  instead: (tool: string, input: any) => Answer | undefined = () => undefined;
  plate: PlateView;
  private kept = new Map<string, string>();

  constructor(plate: PlateView) {
    this.plate = plate;
  }

  use = (tool: string, input: any): Answer => {
    this.calls.push({ tool, input });
    const other = this.instead(tool, input);
    if (other) return other;
    if (tool === 'show_plate') {
      const [view, data] = [`view${this.kept.size + 1}`, JSON.stringify(this.plate)];
      this.kept.set(view, data);
      const buttons = ['save_file', 'open_in_bambu_studio'];
      return text({ view, parts: Math.ceil(data.length / PIECE), buttons, plate: 1 });
    }
    if (tool === 'plate_data') {
      const data = this.kept.get(input.view);
      if (!data) return text('unknown view: it is from an earlier session.', true);
      return text(data.slice(input.part * PIECE, (input.part + 1) * PIECE));
    }
    if (tool === 'save_file')
      return text({ saved: 'Box.gcode.3mf', path: '/home/a/Box.gcode.3mf' });
    if (tool === 'open_in_bambu_studio') return text({ opened: 'Box.gcode.3mf' });
    return text(`There is no tool ${tool}.`, true);
  };

  named = (tool: string) => this.calls.filter((c) => c.tool === tool).map((c) => c.input);
}

/** Opens the chat, where the agent has just used show_plate. */
const chatWith = (page: Page, program: Program, how: Record<string, unknown> = {}) =>
  openChat(page, pages, program.use, how);
type View = Awaited<ReturnType<typeof chatWith>>;

const canvasOf = (view: View) => view.getByRole('application');
/** Once nothing moves any more. */
async function pictureOf(view: View): Promise<Buffer> {
  let last: Buffer = Buffer.alloc(0);
  await expect(async () => {
    const now = await canvasOf(view).screenshot();
    const same = now.equals(last);
    last = now;
    expect(same).toBe(true);
  }).toPass({ intervals: [100] });
  return last;
}
const showLayers = (view: View) => view.getByText('Layers', { exact: true }).click();

for (const theme of ['light', 'dark'])
  test(`the chat shows the plate in 3D, ${theme}`, async ({ page }) => {
    const program = new Program(slicedPlate());
    const view = await chatWith(page, program, { theme });
    await expect(view.getByText('Takes 47 min and 11 g.')).toBeVisible();
    await expect(view.getByRole('heading')).toHaveText('Box');
    await expect(view.getByText('Loading')).toBeHidden();
    // A large plate comes in many pieces, each of them once.
    const parts = program.named('plate_data').map((input) => input.part);
    expect(parts.length).toBeGreaterThan(1);
    expect(new Set(parts).size).toBe(parts.length);

    const drawn = await pictureOf(view);
    await canvasOf(view).evaluate((canvas) => {
      canvas.style.opacity = '0';
    });
    expect(await difference(page, drawn, await canvasOf(view).screenshot())).toBeGreaterThan(0.4);
    const scheme = await view.locator('html').evaluate((e) => getComputedStyle(e).colorScheme);
    expect(scheme).toBe(theme);
    // All of it fits into its frame, and the frame has no more than that.
    const [inside, frame] = await Promise.all([
      view.locator('main').evaluate((e) => e.getBoundingClientRect().height),
      page.locator('iframe').evaluate((e) => e.clientHeight),
    ]);
    expect(Math.abs(inside - frame)).toBeLessThan(2);
  });

test('its layers can be gone through', async ({ page }) => {
  const view = await chatWith(page, new Program(slicedPlate()));
  await showLayers(view);
  const slider = view.getByRole('slider', { name: 'Highest shown layer' });
  await expect(slider).toHaveAttribute('aria-valuetext', 'Layer 20 of 20, 10.00 mm');
  const all = await pictureOf(view);
  await slider.fill('4');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Layer 5 of 20, 2.50 mm');
  await expect(view.getByText('5 of 20')).toBeVisible();
  expect(await difference(page, all, await pictureOf(view))).toBeGreaterThan(0.005);
  await slider.fill('19');

  // With several filaments the colours are theirs, and each can be left out.
  const second = view.getByRole('button', { name: '2 PLA Matte' });
  await second.click();
  await expect(second).toHaveAttribute('aria-pressed', 'false');
  expect(await difference(page, all, await pictureOf(view))).toBeGreaterThan(0.005);
  await second.click();
  expect(await difference(page, all, await pictureOf(view))).toBeLessThan(0.001);

  await view.getByText('Line type').click();
  await view.getByRole('button', { name: 'Outer wall' }).click();
  await expect(view.getByRole('button', { name: 'Sparse infill' })).toBeVisible();
  expect(await difference(page, all, await pictureOf(view))).toBeGreaterThan(0.005);
});

test('it turns by mouse and by keys, and lets the chat scroll', async ({ page }) => {
  const view = await chatWith(page, new Program(slicedPlate()));
  const first = await pictureOf(view);
  const { x, y, width, height } = (await canvasOf(view).boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.wheel(0, 300);
  expect(await difference(page, first, await pictureOf(view))).toBeLessThan(0.001);

  await page.mouse.down();
  await page.mouse.move(x + width / 2 + 120, y + height / 2, { steps: 4 });
  await page.mouse.up();
  expect(await difference(page, first, await pictureOf(view))).toBeGreaterThan(0.01);
  await canvasOf(view).press('Home');
  expect(await difference(page, first, await pictureOf(view))).toBeLessThan(0.001);
  let before = first;
  for (const key of ['ArrowLeft', 'ArrowUp', '+']) {
    await canvasOf(view).press(key);
    const now = await pictureOf(view);
    expect(await difference(page, before, now)).toBeGreaterThan(0.002);
    before = now;
  }
});

test('it slices, saves and opens Bambu Studio', async ({ page }) => {
  const program = new Program(plateOf());
  const view = await chatWith(page, program);
  await expect(view.getByText('Not sliced yet.')).toBeVisible();
  await expect(view.getByText('Layers', { exact: true })).toBeHidden();
  await expect(view.getByRole('button', { name: 'Save' })).toBeHidden();

  // First it goes wrong, then it takes long.
  const failed = { command: 'slice', error: 'Box is too tall.' };
  program.instead = (tool) =>
    tool === 'run_commands' ? text({ results: [], failed }, true) : undefined;
  await view.getByRole('button', { name: 'Slice' }).click();
  await expect(view.getByText('Box is too tall.')).toBeVisible();
  program.calls.length = 0;
  program.instead = (tool) => {
    if (tool !== 'run_commands') return;
    if (program.named(tool).length === 1)
      return text({
        results: [],
        goes_on: { command: 'slice', message: 'Slicing goes on, 40 %.' },
      });
    program.plate = slicedPlate();
    return text({ results: [{ command: 'slice', result: { ok: true } }] });
  };
  await view.getByRole('button', { name: 'Slice' }).click();
  await expect(view.getByText('Takes 47 min and 11 g.')).toBeVisible();
  const asked = { steps: [{ command: 'slice', input: { plate: 1 } }] };
  expect(program.named('run_commands')).toEqual([asked, asked]);
  expect(program.named('show_plate')).toEqual([{ plate: 1 }]);
  await expect(view.getByText('Layers', { exact: true })).toBeVisible();

  await view.getByRole('button', { name: 'Save' }).click();
  await expect(view.getByText('Saved as /home/a/Box.gcode.3mf')).toBeVisible();
  expect(program.named('save_file')).toEqual([{ plate: 1, view: 'view2' }]);
  await view.getByRole('button', { name: 'Open in Bambu Studio' }).click();
  await expect(view.getByText('Opened Box.gcode.3mf in Bambu Studio.')).toBeVisible();
});

test('it leaves Bambu Studio out for printers of other makers', async ({ page }) => {
  const view = await chatWith(page, new Program({ ...slicedPlate(), studio: false }));
  await expect(view.getByRole('button', { name: 'Save' })).toBeVisible();
  await expect(view.getByRole('button', { name: 'Open in Bambu Studio' })).toBeHidden();
});

test('its buttons stay with what it shows, and the keys with the button', async ({ page }) => {
  const program = new Program(slicedPlate());
  const view = await chatWith(page, program);
  const save = view.getByRole('button', { name: 'Save' });
  await save.focus();
  await page.keyboard.press('Enter');
  await expect(view.getByText('Saved as /home/a/Box.gcode.3mf')).toBeVisible();
  await expect(save).toBeFocused();

  program.instead = (tool) =>
    tool === 'save_file' ? text('The plate has changed since.', true) : undefined;
  await page.keyboard.press('Enter');
  await expect(view.getByText('The plate has changed since.')).toBeVisible();
  expect(program.named('open_in_bambu_studio')).toEqual([]);
  program.plate = plateOf({ name: 'Another' });
  await view.getByRole('button', { name: 'Show the plate as it is now' }).click();
  await expect(view.getByRole('heading')).toHaveText('Another');
  await expect(view.getByText('has changed since')).toBeHidden();
});

test('it says what is wrong, and goes on from there', async ({ page }) => {
  const program = new Program(slicedPlate());
  // The program was started anew since then.
  let old = true;
  program.instead = (tool) =>
    old && tool === 'plate_data' ? text('unknown view', true) : undefined;
  const view = await chatWith(page, program);
  await expect(view.getByText('The slicer doesn’t have this plate from earlier')).toBeVisible();
  old = false;
  await view.getByRole('button', { name: 'Show the plate as it is now' }).click();
  await expect(view.getByText('Takes 47 min and 11 g.')).toBeVisible();
  await expect(canvasOf(view)).toBeVisible();

  // Graphics cards sometimes drop what they had.
  await canvasOf(view).evaluate((canvas: HTMLCanvasElement) =>
    canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext(),
  );
  await view.getByRole('button', { name: 'Draw it again' }).click();
  await expect(view.getByText('The picture got lost.')).toBeHidden();
  await pictureOf(view);
});

test('it tries again when the program doesn’t answer', async ({ page }) => {
  const program = new Program(slicedPlate());
  program.instead = (tool, { part }) => {
    if (tool === 'plate_data' && part === 1) throw new Error('Gone.');
    return undefined;
  };
  const view = await chatWith(page, program);
  await expect(view.getByText('The slicer didn’t answer.')).toBeVisible();
  program.instead = () => undefined;
  await view.getByRole('button', { name: 'Try again' }).click();
  await expect(view.getByText('Takes 47 min and 11 g.')).toBeVisible();
});

test('it shows what the slicer says instead of a plate', async ({ page }) => {
  const program = new Program(slicedPlate());
  program.instead = () => text('There is nothing on plate 1 yet. Open a model first.', true);
  const view = await chatWith(page, program);
  await expect(view.getByText('There is nothing on plate 1 yet.')).toBeVisible();
  await expect(view.getByRole('button', { name: 'Try again' })).toBeVisible();
  // Nobody is stuck in there.
  await view.getByRole('button', { name: 'Full screen' }).click();
  await view.getByRole('button', { name: 'Back to the chat' }).click();
  await expect(view.getByRole('button', { name: 'Full screen' })).toBeVisible();
});

test('it says so when nothing comes', async ({ page }) => {
  await page.clock.install();
  const view = await chatWith(page, new Program(slicedPlate()), { mute: true });
  await expect(view.getByText('Loading the plate…')).toBeVisible();
  await page.clock.runFor(21_000);
  await expect(view.getByText('This takes longer than usual.')).toBeVisible();
  await view.getByRole('button', { name: 'Ask again' }).click();
  await expect(view.getByText('Takes 47 min and 11 g.')).toBeVisible();
});

test('it fits a phone and a whole screen, and takes names as text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const name = '<img src=x onerror=alert(1)> with_a_long_name_that_never_ends_anywhere_at_all';
  const program = new Program({ ...slicedPlate(), name });
  const view = await chatWith(page, program, { theme: 'dark' });
  await expect(view.getByRole('heading')).toHaveText(name);
  await showLayers(view);
  const html = view.locator('html');
  const spare = () => html.evaluate((e) => e.scrollWidth - e.clientWidth);
  expect(await spare()).toBe(0);

  await view.getByRole('button', { name: 'Full screen' }).click();
  await expect(view.getByRole('button', { name: 'Back to the chat' })).toBeVisible();
  await page.setViewportSize({ width: 1000, height: 700 });
  expect(await spare()).toBe(0);
  await expect.poll(async () => (await canvasOf(view).boundingBox())!.width).toBe(1000);
  await expect(view.getByRole('button', { name: 'Save' })).toBeInViewport();
  await view.getByRole('button', { name: 'Back to the chat' }).click();
  await expect(view.getByRole('button', { name: 'Full screen' })).toBeVisible();

  await page.evaluate(() => (window as any).endView());
});

loud('without 3D there are still the numbers and the buttons', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  const view = await chatWith(page, new Program(slicedPlate()));
  await expect(view.getByText('The plate can’t be drawn here.')).toBeVisible();
  await expect(view.getByText('Takes 47 min and 11 g.')).toBeVisible();
  await expect(view.getByRole('button', { name: 'Save' })).toBeEnabled();
});
