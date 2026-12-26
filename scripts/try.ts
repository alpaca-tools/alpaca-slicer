/**
 * Drives the running app in an invisible browser, for looking at it and measuring it:
 * `node scripts/try.ts script.js [--url http://localhost:5297] [--size 1400x900] [--light] [--bundled]`
 * The script is the body of an async function with `page`, `run(command, input)`, `shot(name)`, `log`.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: 'string', default: 'http://localhost:5297/' },
    size: { type: 'string', default: '1400x900' },
    out: { type: 'string', default: 'test-results/try' },
    light: { type: 'boolean', default: false },
    bundled: { type: 'boolean', default: false },
  },
});
mkdirSync(values.out, { recursive: true });
const [width, height] = values.size.split('x').map(Number);
const browser = await chromium.launch({
  headless: true,
  ...(values.bundled ? {} : { channel: 'chrome' }),
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({
  viewport: { width, height },
  colorScheme: values.light ? 'light' : 'dark',
  // As narrow as a phone means a phone: fingers, and no keyboard.
  hasTouch: width < 600,
  isMobile: width < 600,
  acceptDownloads: true,
});
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning' || /engine/.test(m.text()))
    console.log(`[${m.type()}]`, m.text().slice(0, 600));
});
page.on('pageerror', (e) => console.log('[page error]', e.stack?.slice(0, 900)));
page.on('requestfailed', (r) => console.log('[failed]', r.url(), r.failure()?.errorText));
const log = (v: unknown) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 1));
const shot = async (name: string) => {
  await page.screenshot({ path: `${values.out}/${name}.png` });
};
const run = (name: string, input: unknown = {}) =>
  page.evaluate(([n, i]) => (window as any).alpaca.run(n, i), [name, input] as const);
try {
  await page.goto(values.url);
  await page.waitForFunction(() => (window as any).alpaca, null, { timeout: 20_000 });
  const body = readFileSync(positionals[0] ?? 0, 'utf8');
  const AsyncFunction = (async () => {}).constructor as any;
  await new AsyncFunction('page', 'run', 'shot', 'log', body)(page, run, shot, log);
} catch (e) {
  console.log('[script]', (e as Error).message.slice(0, 1500));
  await shot('error');
  process.exitCode = 1;
}
await browser.close();
