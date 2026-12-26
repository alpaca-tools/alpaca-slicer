/** `npm start`: the app on this computer, with a way to Bambu Studio and to the printers. */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Agents } from './agents.ts';
import { openHome } from './home.ts';
import { askForPort, isOurs, listen } from './hub.ts';
import { printersFile, readPrinters } from './printers.ts';
import { createApp } from './server.ts';
import { PORT } from './site.ts';
import { doorsOf, openInBrowser, thisWorld } from './world.ts';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: String(PORT) },
    'no-open': { type: 'boolean', default: false },
    'no-build': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});
if (values.help) {
  console.log(`Alpaca Slicer on this computer

  npm start                  builds the app and opens it in the browser
  npm start -- --port 5300   uses another port, where agents don’t find it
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
const open = () => values['no-open'] || openInBrowser(address);

const home = openHome();
const world = thisWorld(dist);
const agents = new Agents({ show: () => openInBrowser(address) });
const app = createApp(
  world,
  doorsOf(home, agents, () => false),
);

/** The program that brings agents may have the port. It serves the website's version, so it leaves. */
async function takePort(): Promise<boolean> {
  if (await listen(app, port)) return true;
  if (!(await isOurs(port, home.key))) {
    console.error(`Another program uses port ${port}. Try npm start -- --port ${port + 1}.`);
    process.exit(1);
  }
  if (!(await askForPort(port, home.key))) return false;
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    if (await listen(app, port)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

if (await takePort()) {
  let printers: string;
  try {
    printers = readPrinters()
      .map((p) => `${p.name} (${p.model || 'model unknown'})`)
      .join(', ');
  } catch (e) {
    printers = (e as Error).message;
  }
  console.log(`Alpaca Slicer runs at ${address}
  Bambu Studio: ${world.studio ? 'found' : 'not found'}
  Printers: ${printers || `none in ${printersFile()}`}
Stop it with Ctrl+C.`);
} else console.log(`Alpaca Slicer already runs at ${address}`);
open();
