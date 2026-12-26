/** `npm start`: the app on this computer, with a way to Bambu Studio and to the printers. */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fetchReport, startPrint } from './mqtt.ts';
import { printersFile, readPrinters } from './printers.ts';
import { saveOnCard } from './sdcard.ts';
import { createApp } from './server.ts';
import { statusOf } from './status.ts';
import { findStudio } from './studio.ts';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '5296' },
    'no-open': { type: 'boolean', default: false },
    'no-build': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});
if (values.help) {
  console.log(`Alpaca Slicer on this computer

  npm start                  builds the app and opens it in the browser
  npm start -- --port 5296   uses another port
  npm start -- --no-open     doesn’t open the browser
  npm start -- --no-build    serves the app as it was built the last time

Printers are read from ${printersFile()}.`);
  process.exit();
}

const root = resolve(import.meta.dirname, '../../..');
const dist = join(root, 'apps/web/dist');

/** Runs something that this can't do without. It shows on its own what went wrong. */
function need(program: string, ...args: string[]) {
  const shell = program === 'npm' && process.platform === 'win32';
  const { status } = spawnSync(program, args, { cwd: root, stdio: 'inherit', shell });
  if (status !== 0) process.exit(status ?? 1);
}

if (!values['no-build'] || !existsSync(join(dist, 'index.html'))) {
  const tag = join(root, 'apps/web/public/engine/tag');
  const { tag: wanted } = JSON.parse(readFileSync(join(root, 'engine.lock.json'), 'utf8'));
  if (!existsSync(tag) || readFileSync(tag, 'utf8') !== wanted)
    need(process.execPath, 'scripts/fetch-engine.ts');
  need('npm', 'run', '--silent', 'build', '-w', '@alpaca/web', '--', '--logLevel', 'error');
}

const port = Number(values.port);
const address = `http://localhost:${port}/`;

function open() {
  if (values['no-open']) return;
  const [program, ...args] =
    process.platform === 'darwin'
      ? ['open', address]
      : process.platform === 'win32'
        ? ['cmd', '/c', 'start', address]
        : ['xdg-open', address];
  spawn(program, args, { stdio: 'ignore', detached: true })
    .on('error', () => {})
    .unref();
}

const studio = findStudio();
const app = createApp({
  dist,
  studio,
  printers: readPrinters,
  status: async (p) => statusOf(await fetchReport(p)),
  save: saveOnCard,
  start: startPrint,
});
app.on('error', async (e: NodeJS.ErrnoException) => {
  if (e.code !== 'EADDRINUSE') throw e;
  const there = await fetch(address).then(
    (r) => r.text(),
    () => '',
  );
  if (there.includes('alpaca-local')) {
    console.log(`Alpaca Slicer already runs at ${address}`);
    return open();
  }
  console.error(`Another program uses port ${port}. Try npm start -- --port ${port + 1}.`);
  process.exitCode = 1;
});
app.listen(port, '127.0.0.1', () => {
  let printers: string;
  try {
    printers = readPrinters()
      .map((p) => `${p.name} (${p.model || 'model unknown'})`)
      .join(', ');
  } catch (e) {
    printers = (e as Error).message;
  }
  console.log(`Alpaca Slicer runs at ${address}
  Bambu Studio: ${studio ? 'found' : 'not found'}
  Printers: ${printers || `none in ${printersFile()}`}
Stop it with Ctrl+C.`);
  open();
});
