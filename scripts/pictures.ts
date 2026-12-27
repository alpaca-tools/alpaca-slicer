/**
 * Makes the pictures in docs/ from the running app, so that they can keep up with it: `npm run build`,
 * `npm run preview`, then `node scripts/pictures.ts [film] [stills] [social]`.
 * Needs img2webp and cwebp from https://developers.google.com/speed/webp.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Locator, type Page } from '@playwright/test';
import { readThreeMf } from '../packages/formats/src/index.ts';

const APP = process.env.URL ?? 'http://localhost:5298/';
const DOCS = join(import.meta.dirname, '../docs');
const wanted = process.argv.slice(2);
const wants = (what: string) => !wanted.length || wanted.includes(what);
const temp = mkdtempSync(join(tmpdir(), 'alpaca-pictures-'));

const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
});

type Run = (name: string, input?: unknown) => Promise<any>;

async function openApp(width: number, height: number, scale: number) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    colorScheme: 'dark',
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('[page error]', e.message));
  await page.addInitScript(() => {
    // A clock that only goes on when it is told to, so that no picture of a movement gets lost.
    const w = window as any;
    const now = performance.now.bind(performance);
    const next = requestAnimationFrame.bind(window);
    let time: number | null = null;
    let waiting: FrameRequestCallback[] = [];
    performance.now = () => time ?? now();
    w.requestAnimationFrame = (f: FrameRequestCallback) =>
      time === null ? next(f) : waiting.push(f);
    w.stopClock = () => {
      time = now();
    };
    w.tick = async (ms: number) => {
      if (time === null) return;
      time += ms;
      const all = waiting;
      waiting = [];
      for (const f of all) f(time);
      await new Promise((r) => next(() => next(r)));
    };
  });
  await page.goto(APP);
  await page.waitForFunction(() => crossOriginIsolated && (window as any).alpaca);
  await page.getByRole('button', { name: 'Open file' }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  const run: Run = (name, input = {}) =>
    page.evaluate(([n, i]) => (window as any).alpaca.run(n, i), [name, input] as const);
  return { page, run, close: () => context.close() };
}

const webp = (from: string, to: string, quality = 86) =>
  execFileSync('cwebp', ['-quiet', '-q', `${quality}`, '-m', '6', from, '-o', join(DOCS, to)]);

const example = (page: Page) => page.getByRole('button', { name: 'Try it with an alpaca' });
const word = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

// ---- the film ----

async function film() {
  const { page, run, close } = await openApp(960, 620, 1.5);
  const frames: Array<{ file: string; ms: number }> = [];
  const STEP = 50;

  await page.evaluate(() => {
    const hand = document.createElement('div');
    hand.id = 'hand';
    hand.popover = 'manual';
    hand.style.cssText =
      'position:fixed;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none;inset:auto;left:0;top:0';
    hand.innerHTML =
      '<svg width="26" height="30" viewBox="0 0 26 30" style="display:block"><path d="M3 2v21l5.4-4.8 3.6 8.6 4.2-1.8-3.6-8.4 7.4-.6z" fill="#fff" stroke="#1f1a38" stroke-width="1.8" stroke-linejoin="round"/></svg>';
    document.body.append(hand);
    hand.showPopover();
  });
  let at = { x: 560, y: 660 };
  const show = () =>
    page.evaluate(({ x, y }) => {
      const hand = document.getElementById('hand')!;
      hand.style.translate = `${x - 3}px ${y - 2}px`;
      // On top of a menu that has opened since.
      hand.hidePopover();
      hand.showPopover();
    }, at);
  const shoot = async (ms = STEP) => {
    await show();
    await page.evaluate((t) => (window as any).tick(t), STEP);
    const file = join(temp, `${String(frames.length).padStart(4, '0')}.png`);
    await page.screenshot({ path: file });
    frames.push({ file, ms });
  };
  /** Moves the pointer, slowly at both ends, and takes a picture at every step. */
  const move = async (x: number, y: number, steps: number) => {
    const from = at;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const k = t * t * (3 - 2 * t);
      at = { x: from.x + (x - from.x) * k, y: from.y + (y - from.y) * k };
      await page.mouse.move(at.x, at.y);
      // Until what follows from it is there.
      await page.waitForTimeout(30);
      await shoot();
    }
  };
  const middle = async (what: Locator, dx = 0.5, dy = 0.5) => {
    const b = (await what.boundingBox())!;
    return [b.x + b.width * dx, b.y + b.height * dy] as const;
  };
  const click = async () => {
    await page.mouse.down();
    await shoot(80);
    await page.mouse.up();
    await page.waitForTimeout(250);
    await shoot(120);
  };

  await page.evaluate(() => (window as any).stopClock());
  await shoot(600);
  await move(...(await middle(example(page))), 12);
  await click();
  await page.getByText('Print on').waitFor();
  await page.waitForTimeout(400);
  for (let i = 0; i < 16; i++) await shoot();
  await page.getByText(/^Takes (?!about)/).waitFor();
  await shoot(400);

  // Down through the layers, and closer.
  await move(...(await middle(page.getByRole('radio', { name: 'Layers' }))), 11);
  await click();
  const { layers } = await run('slice');
  const slider = page.getByRole('slider', { name: 'Highest shown layer' });
  await move(...(await middle(slider)), 7);
  await page.mouse.down();
  await move(at.x, at.y + 118, 20);
  await page.mouse.up();
  await move(600, 330, 7);
  await page.mouse.down();
  await move(585, 400, 8);
  await page.mouse.up();
  await move(480, 235, 6);
  for (let i = 0; i < 9; i++) {
    await page.mouse.wheel(0, -150);
    await page.waitForTimeout(30);
    await shoot();
  }

  // Another infill: the layers follow while the slider moves.
  await move(...(await middle(word(page, '15 % grid'))), 11);
  await click();
  const density = page.getByLabel('Infill density');
  await move(...(await middle(density, 0.17)), 7);
  await page.mouse.down();
  await move(...(await middle(density, 0.42)), 16);
  await shoot(400);
  // For those who don't want pictures to move.
  webp(frames.at(-1)!.file, 'layers.webp');
  await move(...(await middle(density, 0.12)), 18);
  await page.mouse.up();
  await shoot(500);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  await page.keyboard.press('0');
  await move(...(await middle(slider)), 14);
  await page.mouse.down();
  await move(at.x, 90, 18);
  await page.mouse.up();
  await page.getByText(/^Takes (?!about)/).waitFor();
  await move(...(await middle(page.getByRole('radio', { name: 'Model' }))), 9);
  await click();
  await shoot(1500);
  console.log(`${frames.length} pictures of ${layers} layers`);
  await close();

  const out = join(DOCS, 'film.webp');
  const each = frames.flatMap((f) => ['-d', `${f.ms}`, '-lossy', '-q', '72', '-m', '4', f.file]);
  execFileSync('img2webp', ['-loop', '0', '-kmax', '200', ...each, '-o', out]);
  const seconds = frames.reduce((a, f) => a + f.ms, 0) / 1000;
  console.log(`film: ${seconds} s, ${Math.round(readFileSync(out).length / 1024)} kB`);
}

// ---- the alpaca in three colours ----

type V = [x: number, y: number, z: number];

/** Paints the glasses and the eyes. The places are those in scripts/alpaca.ts. */
async function paint(run: Run) {
  const { positions } = readThreeMf(
    new Uint8Array(readFileSync(join(DOCS, '../apps/web/public/alpaca.3mf'))),
  ).objects[0].parts[0].mesh;
  const middle = [0, 1].map((axis) => {
    const all = positions.filter((_, i) => i % 3 === axis);
    return (all.reduce((a, b) => Math.min(a, b)) + all.reduce((a, b) => Math.max(a, b))) / 2;
  });
  const turn = (-128 * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const place = ([x, y, z]: V): V => [
    128 - middle[0] + 0.8 * (x * cos - y * sin),
    128 - middle[1] + 0.8 * (x * sin + y * cos),
    0.8 * z,
  ];
  const stroke = (filament: number, width: number, ...points: V[]) =>
    run('paint_object', { filament, line: { points: points.map(place), width: width * 0.8 } });

  for (const [i, color] of ['#ff6a3d', '#f6efe2', '#241c3d'].entries())
    await run('set_filament', { number: i + 1, color });
  await run('assign_filament', { filament: 2 });
  for (const side of [1, -1]) {
    const rim = (y: number, z: number): V => [16.8, side * (6 + y), 45.4 + z];
    await stroke(
      1,
      3.4,
      rim(-4.6, 1.4),
      rim(-4.6, 3),
      rim(-4, 3.7),
      rim(4, 3.7),
      rim(4.7, 3),
      rim(4.7, -3),
      rim(4, -3.7),
      rim(-1.9, -3.7),
    );
    await stroke(1, 3.9, rim(4.8, 2.4), rim(4.8, -2.4));
    await stroke(1, 3.7, [16.5, side * 10.1, 47.4], [2.5, side * 10.1, 47.4]);
    await stroke(3, 3.7, [17.6, side * 5.7, 45.2]);
  }
  await stroke(1, 3.1, [16.9, -1.8, 46.8], [16.9, 1.8, 46.8]);
  // No tower on the plate, for the look.
  await run('change_settings', { settings: { enable_prime_tower: false } });
}

/** Turns the wheel over a place on the screen. */
async function zoom(page: Page, x: number, y: number, steps: number) {
  await page.mouse.move(x, y);
  for (let i = 0; i < Math.abs(steps); i++) {
    await page.mouse.wheel(0, steps > 0 ? -100 : 100);
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(700);
}

async function stills() {
  const { page, run, close } = await openApp(1500, 1000, 1);
  await run('set_auto_slice', { on: false });
  await example(page).click();
  await page.getByText('Print on').waitFor();
  await page.waitForTimeout(1200);
  const file = join(temp, 'still.png');
  const shot = async (name: string, x: number, y: number) => {
    await page.screenshot({ path: file, clip: { x, y, width: 720, height: 540 } });
    webp(file, name);
  };

  // So wide that the menu is not in the way.
  await page.setViewportSize({ width: 2100, height: 1000 });
  await run('vary_layer_height', { on: true });
  await page.getByRole('button', { name: /^0\.\d+–0\.\d+ mm$/ }).click();
  await page.waitForTimeout(500);
  await shot('heights.webp', 740, 110);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1500, height: 1000 });
  await run('undo');

  await page.mouse.click(750, 400);
  await page.keyboard.press('s');
  for (const [x, y] of [
    [735, 530],
    [837, 262],
  ]) {
    await page.mouse.click(x, y);
    await page.waitForTimeout(200);
  }
  await page.mouse.move(1300, 300);
  await page.waitForTimeout(500);
  await shot('strong.webp', 390, 130);
  await page.keyboard.press('Escape');
  await run('undo');
  await run('undo');

  await paint(run);
  await page.mouse.click(750, 400);
  await page.keyboard.press('c');
  await page.waitForTimeout(900);
  await shot('cut.webp', 430, 100);
  await page.keyboard.press('Escape');
  await page.keyboard.press('p');
  await zoom(page, 730, 330, 9);
  await shot('paint.webp', 390, 110);
  await close();
}

/** The picture for shared links: 1280 × 640, the words on the left. */
async function social() {
  const { page, run, close } = await openApp(1840, 640, 1);
  await run('set_auto_slice', { on: false });
  await example(page).click();
  await page.getByText('Print on').waitFor();
  await page.waitForTimeout(1200);
  await paint(run);
  await zoom(page, 920, 200, 6);
  await zoom(page, 920, 400, 8);
  await page.evaluate(() => {
    for (const e of document.querySelectorAll<HTMLElement>('main > *:not(canvas)'))
      e.style.display = 'none';
    const words = document.createElement('div');
    words.style.cssText =
      'position:fixed;left:72px;top:0;height:640px;width:600px;display:grid;align-content:center;gap:26px';
    words.innerHTML = `<h1 style="margin:0;font-size:92px;line-height:0.98;font-weight:750;font-variation-settings:'CASL' 1;letter-spacing:-0.02em">Alpaca<br>Slicer</h1><p style="margin:0;font-size:31px;line-height:1.4;color:var(--soft)">The slicer that is made <b style="color:var(--ink);font-weight:650;border-bottom:3px solid var(--thread)">for agents</b>,<br>and light enough for your browser.</p>`;
    document.querySelector('main')!.append(words);
  });
  await page.waitForTimeout(300);
  await page.screenshot({
    path: join(DOCS, 'social.png'),
    clip: { x: 0, y: 0, width: 1280, height: 640 },
  });
  await close();
}

if (wants('film')) await film();
if (wants('stills')) await stills();
if (wants('social')) await social();
await browser.close();
if (!process.env.KEEP) rmSync(temp, { recursive: true });
else console.log(temp);
