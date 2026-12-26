/** What this computer has: for `npm start`, and for the program that agents start. */
import { spawn } from 'node:child_process';
import type { Doors } from './agent-routes.ts';
import type { Agents } from './agents.ts';
import { derive, type Home } from './home.ts';
import { fetchReport, startPrint } from './mqtt.ts';
import { readPrinters } from './printers.ts';
import { saveOnCard } from './sdcard.ts';
import type { World } from './server.ts';
import { SITE } from './site.ts';
import { statusOf } from './status.ts';
import { findStudio } from './studio.ts';

export const thisWorld = (dist: string | null): World => ({
  dist,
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
  site: process.env.ALPACA_SITE ?? SITE,
  giveWay,
});

export function openInBrowser(address: string) {
  // As other programs do it, for those who don't want windows to open.
  if (process.env.BROWSER === 'none') return;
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
