/**
 * Measures the production build in Chrome (start it with `npm run preview` first):
 * `node scripts/measure.ts [file.3mf …]` prints one line per value in docs/performance.md.
 * Without files it uses a generated body only.
 */
import { readFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { basename } from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';

const URL_ = 'http://localhost:5298/';

/** A wavy ball of exactly 2·n·(n−1) triangles. */
function ball(n: number): Uint8Array {
  const v: string[] = [];
  const t: string[] = [];
  const at = (x: number, y: number, z: number) =>
    v.push(`<vertex x="${x.toFixed(4)}" y="${y.toFixed(4)}" z="${z.toFixed(4)}"/>`) - 1;
  const top = at(0, 0, 30);
  for (let i = 1; i < n; i++)
    for (let j = 0; j < n; j++) {
      const a = (Math.PI * i) / n;
      const b = (2 * Math.PI * j) / n;
      const r = 30 + 1.5 * Math.sin(9 * b) * Math.sin(a) ** 2 * Math.sin(7 * a);
      at(r * Math.sin(a) * Math.cos(b), r * Math.sin(a) * Math.sin(b), r * Math.cos(a));
    }
  const bottom = at(0, 0, -30);
  const id = (i: number, j: number) => 1 + (i - 1) * n + (j % n);
  const face = (a: number, b: number, c: number) =>
    t.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
  for (let j = 0; j < n; j++) {
    face(top, id(1, j), id(1, j + 1));
    face(bottom, id(n - 1, j + 1), id(n - 1, j));
    for (let i = 1; i < n - 1; i++) {
      face(id(i, j), id(i + 1, j), id(i + 1, j + 1));
      face(id(i, j), id(i + 1, j + 1), id(i, j + 1));
    }
  }
  const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model"><mesh><vertices>${v.join('')}</vertices><triangles>${t.join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="r0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
    ),
    '3D/3dmodel.model': strToU8(model),
  });
}

const say = (what: string, value: string) => console.log(`${what.padEnd(58)} ${value}`);
const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const run = (page: Page, name: string, input: unknown = {}): Promise<any> =>
  page.evaluate(([n, i]) => (window as any).alpaca.run(n, i), [name, input] as const);

/** Milliseconds from dropping the file until the frame with its model is on the screen. */
async function drop(page: Page, name: string, bytes: Uint8Array): Promise<number> {
  await run(page, 'new_project').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.sentence'));
  const input = await page.evaluateHandle(() => {
    const el = document.createElement('input');
    el.type = 'file';
    el.id = 'measure';
    document.body.append(el);
    return el;
  });
  await input
    .asElement()!
    .setInputFiles({ name, mimeType: 'model/3mf', buffer: Buffer.from(bytes) });
  return page.evaluate(async () => {
    const el = document.querySelector<HTMLInputElement>('#measure')!;
    const data = new DataTransfer();
    data.items.add(el.files![0]);
    el.remove();
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const t = performance.now();
    document.body.dispatchEvent(
      new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }),
    );
    while (!document.querySelector('.sentence')) await frame();
    await frame();
    await frame();
    return performance.now() - t;
  });
}

console.log(`${cpus()[0].model}, ${cpus().length} cores, load ${loadavg()[0].toFixed(1)}\n`);
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await context.newPage();
page.on('pageerror', (e) => console.log('[page error]', e.message));
const ready = async () => {
  await page.getByRole('button', { name: 'Open file' }).waitFor();
  return page.evaluate(() => performance.now());
};
await page.goto(URL_);
await page.waitForFunction(() => crossOriginIsolated && (window as any).alpaca);
await ready();

const visits: number[] = [];
for (let i = 0; i < 5; i++) {
  await page.reload();
  visits.push(await ready());
}
say('Second visit until files can be opened', `${Math.round(median(visits))} ms`);

const file = ball(354);
const opened: number[] = [];
for (let i = 0; i < 3; i++) opened.push(await drop(page, 'ball.3mf', file));
say('3MF with 249,924 triangles until visible', `${Math.round(median(opened))} ms`);

for (const path of process.argv.slice(2)) {
  const bytes = readFileSync(path);
  say(
    `${basename(path)} until visible`,
    `${Math.round(await drop(page, basename(path), bytes))} ms`,
  );
  await run(page, 'allow_mixed_temperatures', { allow: true }).catch(() => {});
  const times: number[] = [];
  let result: any;
  for (let i = 0; i < 3; i++) {
    // A changed value, so that nothing comes from the results before.
    await run(page, 'change_settings', { settings: { skirt_loops: i % 2 } }).catch(() => {});
    const t = performance.now();
    result = await run(page, 'slice');
    times.push(performance.now() - t);
    if (times[0] > 8000) break;
  }
  say(
    `  sliced (${result.layers} layers, ${result.filament_g} g, ${result.print_time})`,
    `${times.map((x) => (x / 1000).toFixed(1)).join(' / ')} s`,
  );
  await run(page, 'show_layers', { layer: result.layers });
  const frames: number[] = await page.evaluate(async (layers) => {
    const alpaca = (window as any).alpaca;
    const out: number[] = [];
    let last = await new Promise<number>((r) => requestAnimationFrame(r));
    for (let i = 0; i < 180; i++) {
      alpaca.run('show_layers', { layer: 1 + Math.round(((layers - 1) * (i % 90)) / 89) });
      const now = await new Promise<number>((r) => requestAnimationFrame(r));
      out.push(now - last);
      last = now;
    }
    return out;
  }, result.layers);
  const slow = frames.filter((f) => f > 20).length;
  const mean = frames.reduce((a, b) => a + b) / frames.length;
  say('  dragging the layer slider', `${(1000 / mean).toFixed(0)} fps, ${slow} of 180 frames late`);
}
await browser.close();
