#!/usr/bin/env node
/**
 * Claude and other programs start this. It speaks MCP with them, and brings what they want to the
 * slicer: in the user's browser, or with --headless in one that nobody sees.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { Agents, type Way } from './agents.ts';
import { withoutWindow } from './browser.ts';
import { loadGuides } from './guides.ts';
import { openHome } from './home.ts';
import { Hub } from './hub.ts';
import { createServer, type Surroundings } from './mcp.ts';
import { readPrinters } from './printers.ts';
import { createApp, newFolder } from './server.ts';
import { PORT } from './site.ts';
import { Unseen } from './unseen.ts';
import { doorsOf, openFile, openInBrowser, thisWorld } from './world.ts';

/** Pages that are open look for this program every few seconds. */
const FOUND_MS = 6500;
const started = Date.now();

const headless = withoutWindow();
const world = thisWorld(null, headless);

/** To the page that the user has open, or a new one. */
function seenWay(): Way {
  const home = openHome(process.env.ALPACA_HOME);
  const hub: Hub = new Hub(Number(process.env.ALPACA_PORT) || PORT, home.key, () => {
    const agents = new Agents({
      // The website only looks for this program at the usual port.
      show: () =>
        openInBrowser(
          home.onSite() && hub.address === `http://localhost:${PORT}`
            ? `${doors.site}/#agents`
            : `${hub.address}/`,
        ),
      patience: () => started + FOUND_MS - Date.now(),
      joined: (page) => home.setOnSite(page.site),
      missed: () => home.setOnSite(false),
    });
    const doors = doorsOf(home, agents, () => hub.giveWay());
    return { agents, server: createApp(world, doors) };
  });
  // So that pages find it before the first call.
  hub.ready().catch((e) => console.error(e));
  return hub;
}

/** Its browser starts with the first call, because some programs start this one only to ask what it can do. */
const way = headless ? new Unseen(world) : seenWay();

const beside = (name: string) => fileURLToPath(new URL(`../${name}`, import.meta.url));
const printers = () => {
  try {
    return readPrinters().length > 0;
  } catch {
    return false;
  }
};
const surroundings: Promise<Surroundings> = loadGuides(beside('skills'))
  .catch((e) => {
    console.error(e);
    return null;
  })
  .then((guides) => ({
    way,
    studio: world.studio,
    printers,
    folder: newFolder,
    open: openFile,
    headless,
    view: existsSync(beside('plate.html')) ? readFileSync(beside('plate.html'), 'utf8') : null,
    guides,
  }));

let who = '';
serveStdio(
  async () =>
    createServer(await surroundings, (name) => {
      if (name === who) return;
      who = name;
      way.greet(name);
    }),
  { onerror: (e) => console.error(e.message) },
);
// The program that started it is gone. A browser that nobody sees ends with this one.
process.stdin.on('close', () => process.exit()).on('end', () => process.exit());
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(signal, () => process.exit());
