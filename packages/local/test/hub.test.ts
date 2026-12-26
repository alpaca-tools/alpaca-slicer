import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Agents, type Page } from '../src/agents.ts';
import { derive, openHome } from '../src/home.ts';
import { askForPort, Hub, isOurs, listen, takePort } from '../src/hub.ts';
import { createApp } from '../src/server.ts';
import type { Order } from '../src/types.ts';
import { KEY, testDoors } from './doors.ts';

const world = {
  dist: null,
  studio: null,
  printers: () => [],
  status: vi.fn(),
  save: vi.fn(),
  start: vi.fn(),
};

const servers = new Set<Server>();
const close = (server: Server) => {
  servers.delete(server);
  server.close();
  server.closeAllConnections();
};
afterEach(() => {
  for (const server of servers) close(server);
});

let port: number;
beforeEach(async () => {
  // One that is free now is still free in a moment.
  const probe = createServer();
  await listen(probe, 0);
  port = (probe.address() as AddressInfo).port;
  await new Promise((resolve) => probe.close(resolve));
});

/** A program, as Claude starts it. */
function start(key = KEY) {
  const made: Array<{ agents: Agents; server: Server }> = [];
  const hub: Hub = new Hub(port, key, () => {
    const agents = new Agents({ show() {} });
    const doors = testDoors({ agents, key, giveWay: () => hub.giveWay() });
    const own = { agents, server: createApp(world, doors) };
    servers.add(own.server);
    made.push(own);
    return own;
  });
  return {
    hub,
    get own() {
      return made.at(-1)!;
    },
    end: () => close(made.at(-1)!.server),
  };
}

/** A page that answers each call with what it got. */
function answering(agents: Agents, id = 'a-page-1') {
  const orders: Order[] = [];
  const page: Page = {
    id,
    address: `http://127.0.0.1:${port}`,
    site: false,
    tell(order) {
      orders.push(order);
      const { call } = order;
      if (call?.name === 'echo' || call?.name === 'get_project')
        queueMicrotask(() => {
          agents.answer(call.id, { percent: 30 });
          agents.answer(call.id, { result: call.input });
        });
      if (call?.name === 'fail')
        queueMicrotask(() => agents.answer(call.id, { error: 'It broke.' }));
    },
  };
  return { orders, leave: agents.join(page) };
}

describe('several programs', () => {
  it('share the page: the second goes through the first', async () => {
    const [first, second] = [start(), start()];
    await first.hub.ready();
    first.hub.greet('Claude');
    second.hub.greet('Claude Code');
    await second.hub.ready();
    const { orders } = answering(first.own.agents);
    await vi.waitFor(() =>
      expect(orders.at(-1)).toEqual({ who: ['Claude', 'Claude Code'], here: true }),
    );
    const progress = vi.fn();
    const wish = { name: 'echo', input: { a: [1, 'ä'] } };
    expect(await second.hub.call(wish, { progress })).toEqual({
      result: { a: [1, 'ä'] },
      page: 'a-page-1',
    });
    expect(progress).toHaveBeenCalledWith(30);
    await expect(second.hub.call({ name: 'fail', input: {} })).rejects.toThrow('It broke.');

    const stop = new AbortController();
    const waiting = second.hub.call({ name: 'wait', input: {} }, { signal: stop.signal });
    waiting.catch(() => {});
    await vi.waitFor(() => expect(orders.at(-1)!.call?.name).toBe('wait'));
    const { id } = orders.at(-1)!.call!;
    stop.abort();
    await expect(waiting).rejects.toThrow();
    await vi.waitFor(() => expect(orders.at(-1)).toEqual({ stop: id }));
  });

  it('take over from each other', async () => {
    const [first, second] = [start(), start()];
    await first.hub.ready();
    second.hub.greet('Claude Code');
    await second.hub.ready();
    expect(await isOurs(port, KEY)).toBe(true);
    const before = second.own;
    first.end();
    await vi.waitFor(() => expect(second.own).not.toBe(before), 3000);
    await vi.waitFor(async () => expect(await isOurs(port, KEY)).toBe(true), 3000);
    const { orders } = answering(second.own.agents);
    // Who is there comes along.
    await vi.waitFor(() => expect(orders.at(-1)).toEqual({ who: ['Claude Code'], here: true }));
    expect(await second.hub.call({ name: 'echo', input: { b: 2 } })).toMatchObject({
      result: { b: 2 },
    });
  });

  it('each know which page their agent has seen', async () => {
    const [first, second] = [start(), start()];
    await first.hub.ready();
    await second.hub.ready();
    const { agents } = first.own;
    const { leave } = answering(agents);
    const wish = { name: 'echo', input: {} };
    expect((await second.hub.call(wish)).page).toBe('a-page-1');
    // Its user goes on in another tab.
    answering(agents, 'a-page-2');
    leave();
    agents.choose('a-page-2');
    await expect(second.hub.call(wish)).rejects.toThrow('look at it with get_project');
    await expect(second.hub.call(wish)).rejects.toThrow('look at it with get_project');
    // The first one's agent has seen none so far, so there is nothing it could take for another.
    expect((await first.hub.call(wish)).page).toBe('a-page-2');
    await second.hub.call({ name: 'get_project', input: {} });
    expect((await second.hub.call(wish)).page).toBe('a-page-2');
  });

  it('say so when the one with the port ends while it works', async () => {
    const [first, second] = [start(), start()];
    await first.hub.ready();
    await second.hub.ready();
    const { orders } = answering(first.own.agents);
    const call = second.hub.call({ name: 'wait', input: {} });
    call.catch(() => {});
    await vi.waitFor(() => expect(orders.at(-1)!.call?.name).toBe('wait'));
    first.end();
    await expect(call).rejects.toThrow('Look at the project before you go on.');
  });

  it('leave the port to the app that the user starts, and use it from then on', async () => {
    const program = start();
    await program.hub.ready();
    program.hub.greet('Claude');
    expect(await askForPort(port, KEY)).toBe(true);
    const agents = new Agents({ show() {} });
    const app = createApp(world, testDoors({ agents }));
    servers.add(app);
    await vi.waitFor(async () => expect(await listen(app, port)).toBe(true), 3000);
    const { orders } = answering(agents);
    await vi.waitFor(() => expect(orders.at(-1)).toEqual({ who: ['Claude'], here: true }), 4000);
    expect(await program.hub.call({ name: 'echo', input: {} })).toMatchObject({ result: {} });
  });

  it('all make room for the app, however many there are', async () => {
    const programs = Array.from({ length: 6 }, () => start());
    for (const { hub } of programs) {
      hub.greet('Claude');
      await hub.ready();
    }
    const agents = new Agents({ show() {} });
    const app = createApp(world, testDoors({ agents }));
    servers.add(app);
    expect(await takePort(app, port, KEY)).toBe(true);
    const { orders } = answering(agents);
    await vi.waitFor(() => expect(orders.at(-1)).toEqual({ who: ['Claude'], here: true }), 4000);
    // A second app finds the first.
    const other = createApp(world, testDoors({ agents: new Agents({ show() {} }) }));
    expect(await takePort(other, port, KEY)).toBe(false);
  }, 15_000);
});

describe('a port with a stranger', () => {
  it('is not for the app that the user starts either', async () => {
    const stranger = createServer((_, res) => res.end('hello'));
    servers.add(stranger);
    await listen(stranger, port);
    await expect(takePort(createServer(), port, KEY)).rejects.toThrow(
      `Another program uses port ${port}. Try npm start -- --port ${port + 1}.`,
    );
  });

  it('is not trusted, and the program works from another one', async () => {
    // It says yes to everything, and repeats what it is told.
    const heard: string[] = [];
    const stranger = createServer((req, res) => {
      heard.push(`${req.url} ${JSON.stringify(req.headers)}`);
      res.end(JSON.stringify({ ok: true, proof: req.url!.split('/').at(-1), result: 'fake' }));
    });
    servers.add(stranger);
    await listen(stranger, port);
    expect(await isOurs(port, KEY)).toBe(false);
    const program = start();
    await program.hub.ready();
    expect(program.hub.address).toMatch(/^http:\/\/localhost:\d+$/);
    expect(program.hub.address).not.toBe(`http://localhost:${port}`);
    answering(program.own.agents);
    expect(await program.hub.call({ name: 'echo', input: { c: 3 } })).toMatchObject({
      result: { c: 3 },
    });
    // All it has learned is that someone asked.
    for (const line of heard) expect(line).toMatch(/^\/api\/agent\/hello\/[\w-]{24} /);
    expect(heard.join()).not.toContain('x-alpaca-key');
  }, 10_000);

  it('isn’t taken for its own when it belongs to someone else', async () => {
    const other = start('the-key-of-another-user-0123456789');
    await other.hub.ready();
    expect(await isOurs(port, KEY)).toBe(false);
    expect(await askForPort(port, KEY)).toBe(false);
  });

  it('can’t be had when nothing may listen, and the agent hears why', async () => {
    const refused = Object.assign(new Error('listen ENETDOWN'), { code: 'ENETDOWN' });
    let down = true;
    const hub: Hub = new Hub(port, KEY, () => {
      const agents = new Agents({ show() {} });
      const server = createApp(world, testDoors({ agents }));
      servers.add(server);
      if (down)
        vi.spyOn(server, 'listen').mockImplementation(() => {
          server.emit('error', refused);
          return server;
        });
      return { agents, server };
    });
    hub.greet('Claude');
    await expect(hub.call({ name: 'echo', input: {} })).rejects.toThrow('listen ENETDOWN');
    // The next call tries again.
    down = false;
    await hub.ready();
    expect(await isOurs(port, KEY)).toBe(true);
  });
});

describe('what a program remembers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'alpaca-home-'));
  afterAll(() => rmSync(dir, { recursive: true }));

  it('is a key for all programs of the user, which nobody else can read', () => {
    const folder = join(dir, 'new', 'one');
    const { key } = openHome(folder);
    expect(key).toMatch(/^[\w-]{32}$/);
    expect(openHome(folder).key).toBe(key);
    const file = join(folder, 'agents.key');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    // One that was cut off is replaced.
    writeFileSync(file, 'short');
    const { key: fresh } = openHome(folder);
    expect(fresh).toMatch(/^[\w-]{32}$/);
    expect(readFileSync(file, 'utf8')).toBe(fresh);
    expect(derive(key, 'page')).not.toBe(derive(key, 'program'));
  });

  it('is where agents worked the last time', () => {
    const home = openHome(join(dir, 'two'));
    expect(home.onSite()).toBe(false);
    home.setOnSite(true);
    expect(openHome(join(dir, 'two')).onSite()).toBe(true);
    home.setOnSite(false);
    expect(home.onSite()).toBe(false);
  });

  it('is nothing when the folder can’t be written, and it works all the same', () => {
    writeFileSync(join(dir, 'a-file'), '');
    const home = openHome(join(dir, 'a-file', 'three'));
    expect(home.key).toMatch(/^[\w-]{32}$/);
    home.setOnSite(true);
    expect(home.onSite()).toBe(false);
  });
});
