#!/usr/bin/env node
/**
 * Claude and other programs start this. It speaks MCP with them, and brings what they want to the
 * slicer in the user's browser.
 */
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { Agents } from './agents.ts';
import { openHome } from './home.ts';
import { Hub } from './hub.ts';
import { createServer } from './mcp.ts';
import { readPrinters } from './printers.ts';
import { createApp, newFolder } from './server.ts';
import { PORT } from './site.ts';
import { doorsOf, openInBrowser, thisWorld } from './world.ts';

/** Pages that are open look for this program every few seconds. */
const FOUND_MS = 6500;
const started = Date.now();

const home = openHome(process.env.ALPACA_HOME);
const world = thisWorld(null);
const hub = new Hub(Number(process.env.ALPACA_PORT) || PORT, home.key, () => {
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

let who = '';
const printers = () => {
  try {
    return readPrinters().length > 0;
  } catch {
    return false;
  }
};
serveStdio(
  () =>
    createServer({ way: hub, studio: world.studio, printers, folder: newFolder }, (name) => {
      if (name === who) return;
      who = name;
      hub.greet(name);
    }),
  { onerror: (e) => console.error(e.message) },
);
// The program that started it is gone.
process.stdin.on('close', () => process.exit()).on('end', () => process.exit());
