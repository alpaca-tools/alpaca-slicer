/**
 * The slicer without a window, for one agent alone. Its page is served at a port of its own, so
 * that it never gets mixed up with what the user has open.
 */
import { Agents, type Watch, type Way, type Wish } from './agents.ts';
import { openUnseen, type Running } from './browser.ts';
import { ownHome } from './home.ts';
import { Hub } from './hub.ts';
import { createApp, type World } from './server.ts';
import { doorsOf } from './world.ts';

export class Unseen implements Way {
  private hub: Hub;
  private running: Running | null = null;

  constructor(world: World, open = openUnseen) {
    const home = ownHome();
    // Any port that is free.
    this.hub = new Hub(0, home.key, (hub) => {
      const agents = new Agents({ headless: true, show: () => this.show(hub.address, open) });
      const doors = doorsOf(home, agents, () => false);
      return { agents, server: createApp({ ...world, headless: true }, doors) };
    });
  }

  /** Starts the browser. Says why, when that doesn't work or it ends. */
  private async show(address: string, open: typeof openUnseen): Promise<string> {
    this.running?.close();
    this.running = null;
    // Before a browser waits for a page that doesn't come.
    const page = await fetch(address);
    if (!page.ok) return (await page.json()).error;
    try {
      this.running = await open(`${address}/`);
    } catch (e) {
      return (e as Error).message;
    }
    return `The browser that the slicer runs in has ended. ${await this.running.ended}`;
  }

  call(wish: Wish, watch?: Watch) {
    return this.hub.call(wish, watch);
  }

  /** There is nobody to tell. */
  greet() {
    return () => {};
  }

  close() {
    this.running?.close();
  }
}
