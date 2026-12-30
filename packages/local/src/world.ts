/** What this computer has: for `npm start`, and for the program that agents start. */
import { spawn } from 'node:child_process';
import type { Doors } from './agent-routes.ts';
import type { Agents } from './agents.ts';
import { screenOf } from './browser.ts';
import { derive, type Home } from './home.ts';
import { fetchReport, startPrint } from './mqtt.ts';
import { readPrinters } from './printers.ts';
import { saveOnCard } from './sdcard.ts';
import type { World } from './server.ts';
import { Shelf } from './shelf.ts';
import { SITE } from './site.ts';
import { statusOf } from './status.ts';
import { findStudio } from './studio.ts';

const site = () => process.env.ALPACA_SITE ?? SITE;

export const thisWorld = (dist: string | null, headless = false): World => ({
  dist,
  headless,
  ...(dist ? {} : { shelf: new Shelf(site(), process.env.ALPACA_HOME) }),
  studio: findStudio(),
  printers: readPrinters,
  status: async (p) => statusOf(await fetchReport(p)),
  save: saveOnCard,
  start: startPrint,
});

/** A page that is open stays good when another program of this kind takes over. */
export const doorsOf = (home: Home, agents: Agents, giveWay: () => boolean): Doors => ({
  agents,
  token: derive(home.key, 'page'),
  key: home.key,
  site: site(),
  giveWay,
});

/** Starts something and leaves it alone. */
function start(program: string, args: string[], screen: Record<string, string | undefined> = {}) {
  spawn(program, args, {
    stdio: 'ignore',
    detached: true,
    env: { ...process.env, ...screen },
  })
    .on('error', () => {})
    .unref();
}

export function openInBrowser(address: string): undefined {
  // As other programs do it, for those who don't want windows to open.
  if (process.env.BROWSER === 'none') return;
  const [program, ...args] =
    process.platform === 'darwin'
      ? ['open', address]
      : process.platform === 'win32'
        ? ['cmd', '/c', 'start', address]
        : ['xdg-open', address];
  start(program, args, screenOf() ?? {});
}

/** Opens a file in the program that the user has for it. False where nobody would see that. */
export function openFile(path: string): boolean {
  const screen = screenOf();
  if (!screen || process.env.BROWSER === 'none') return false;
  const program = { darwin: 'open', win32: 'explorer' }[process.platform as string] ?? 'xdg-open';
  start(program, [path], screen);
  return true;
}
