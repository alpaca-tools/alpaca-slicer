/** The slicer without a window: the program as people get it, with a browser of its own that nobody sees. */
import { execFileSync } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { test as base, expect } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { createServer } from '../packages/local/src/mcp.ts';
import type { World } from '../packages/local/src/server.ts';
import type { Spool, Start } from '../packages/local/src/types.ts';
import { Unseen } from '../packages/local/src/unseen.ts';
import { buildChat, openChat } from './chat.ts';
import { cube } from './helpers.ts';

const PACKED = join(import.meta.dirname, '../node_modules/.cache/alpaca-mcp/server/index.js');

/** Asks for a tool, and fails when it does. */
async function use(client: Client, name: string, input: Record<string, unknown> = {}) {
  const { content, isError } = await client.callTool({ name, arguments: input });
  const all = content as any[];
  if (isError) throw new Error(all[0].text);
  const text = all.find((c) => c.type === 'text').text;
  return { said: JSON.parse(text), pictures: all.filter((c) => c.type === 'image') };
}

const test = base.extend<{
  folder: string;
  begin(...node: string[]): Promise<[Client, StdioClientTransport]>;
}>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the pattern
  folder: async ({}, use) => {
    const folder = mkdtempSync(join(tmpdir(), 'alpaca-headless-'));
    mkdirSync(join(folder, 'tmp'));
    writeFileSync(join(folder, 'cube.stl'), cube().buffer);
    await use(folder);
    rmSync(folder, { recursive: true, maxRetries: 5 });
  },
  begin: async ({ folder, baseURL }, use) => {
    const clients: Client[] = [];
    await use(async (...node) => {
      const client = new Client({ name: 'claude-code', version: '1.0.0' });
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [...node, PACKED, '--headless'],
        stderr: 'inherit',
        env: {
          ...(process.env as Record<string, string>),
          ALPACA_HOME: join(folder, 'home'),
          ALPACA_SITE: new URL(baseURL!).origin,
          // Where its browser puts what it needs for a while.
          TMPDIR: join(folder, 'tmp'),
          TEMP: join(folder, 'tmp'),
        },
      });
      await client.connect(transport);
      clients.push(client);
      return [client, transport];
    });
    for (const client of clients) await client.close();
  },
});

const profiles = (folder: string) =>
  readdirSync(join(folder, 'tmp')).filter((name) => name.startsWith('alpaca-browser-'));

/** What is in the profiles that are still there, and what still runs of a browser. */
function leftOver(folder: string, since: number) {
  const files = profiles(folder).flatMap((profile) => {
    const root = join(folder, 'tmp', profile);
    return [root, ...readdirSync(root, { recursive: true }).map((f) => join(root, String(f)))].map(
      (path) => {
        const s = lstatSync(path, { throwIfNoEntry: false });
        const when = s && Math.round(s.mtimeMs - since);
        const what = s ? `${s.size} B, written ${when} ms after the wait began` : 'gone';
        return `${path.slice(join(folder, 'tmp').length + 1)} (${what})`;
      },
    );
  });
  const all = execFileSync('ps', ['-A', '-o', 'pid,ppid,pgid,etime,stat,args'], {
    encoding: 'utf8',
  });
  const runs = all.split('\n').filter((line) => /alpaca-browser-|chrom|crashpad/i.test(line));
  return ['Left over:', ...files, 'Still running:', ...runs.map((line) => line.slice(0, 400))].join(
    '\n',
  );
}

/** Waits until no profile is left, and tells what is there when one stays. */
async function noneLeft(folder: string) {
  const since = Date.now();
  try {
    await expect.poll(() => profiles(folder), { timeout: 15_000 }).toEqual([]);
  } catch (e) {
    console.log(leftOver(folder, since));
    throw e;
  }
}

test('an agent slices without a window, and leaves nothing behind', async ({ folder, begin }) => {
  const [client] = await begin();
  const { tools } = await client.listTools();
  // Programs start it only to ask what it can do. That takes no browser.
  expect(tools.map((t) => t.name)).toContain('show_plate');
  expect(profiles(folder)).toEqual([]);

  await use(client, 'open_model', { path: join(folder, 'cube.stl') });
  const steps = [
    { command: 'change_settings', input: { settings: { wall_loops: 4 } } },
    { command: 'slice' },
  ];
  const { said } = await use(client, 'run_commands', { steps });
  expect(said.results[1].result.layers).toBe(100);
  expect(profiles(folder)).toHaveLength(1);

  // The view, and a picture for programs that don't say whether they show it.
  const shown = await use(client, 'show_plate');
  expect(shown.said).toMatchObject({ view: expect.any(String), parts: expect.any(Number) });
  expect(Buffer.from(shown.pictures[0].data, 'base64').length).toBeGreaterThan(5000);
  const { contents } = await client.readResource({ uri: 'ui://alpaca-slicer/plate.html' });
  expect((contents[0] as { text: string }).text).toMatch(/^<!doctype html>/i);

  const wish = { format: 'gcode.3mf', folder };
  const { path } = (await use(client, 'save_file', wish)).said;
  const plate = strFromU8(unzipSync(readFileSync(path))['Metadata/plate_1.gcode']);
  expect(plate).toContain('; total layer number: 100');
  expect(plate).toMatch(/; wall_loops = 4/);

  await client.close();
  await noneLeft(folder);
});

test('its browser ends with the program, however that ends', async ({ folder, begin }) => {
  const [client, transport] = await begin();
  await use(client, 'get_project');
  expect(profiles(folder)).toHaveLength(1);
  process.kill(transport.pid!, 'SIGKILL');
  await noneLeft(folder);
});

test('its browser also ends inside of an app that has no Node.js', async ({ folder, begin }) => {
  // Like Claude's, which runs this in itself.
  const app = join(folder, 'app.cjs');
  writeFileSync(
    app,
    `Object.defineProperty(process, 'versions', { value: { ...process.versions, electron: '1' } });`,
  );
  const [client, transport] = await begin('--require', app);
  await use(client, 'get_project');
  const [profile] = profiles(folder);
  const pid = Number(readFileSync(join(folder, 'tmp', profile, 'alpaca-owner'), 'utf8'));
  const runs = () => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  expect(runs()).toBe(true);
  process.kill(transport.pid!, 'SIGKILL');
  await expect.poll(runs).toBe(false);
  await noneLeft(folder);
});

test('the chat shows what the slicer has, and saves it', async ({ folder, begin, page }) => {
  const [client] = await begin();
  await use(client, 'open_model', { path: join(folder, 'cube.stl') });
  await use(client, 'run_commands', { steps: [{ command: 'slice' }] });
  const { contents } = await client.readResource({ uri: 'ui://alpaca-slicer/plate.html' });
  const pages = { chat: await buildChat(), view: (contents[0] as { text: string }).text };
  const used: string[] = [];
  const view = await openChat(page, pages, async (name, input) => {
    used.push(name);
    const where = name === 'save_file' ? { folder } : {};
    return client.callTool({ name, arguments: { ...input, ...where } });
  });
  await expect(view.getByRole('heading')).toHaveText('cube');
  await expect(view.getByText(/^Takes \d+ min and \d+(\.\d+)? g/)).toBeVisible();
  await view.getByText('Layers', { exact: true }).click();
  await expect(view.getByText('100 of 100')).toBeVisible();
  await view.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => readdirSync(folder)).toContain('cube.gcode.3mf');
  expect(used).toContain('plate_data');
  // An older view doesn't save what has come after it.
  const more = { command: 'duplicate_objects', input: { copies: 1 } };
  await use(client, 'run_commands', { steps: [more, { command: 'slice' }] });
  await view.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(view.getByText('The plate has changed since.')).toBeVisible();
  expect(readdirSync(folder).filter((name) => name.endsWith('.gcode.3mf'))).toHaveLength(1);
});

const spool = (slot: number, color: string): Spool => ({
  slot,
  place: `slot ${slot + 1}`,
  type: 'PLA',
  name: 'PLA Basic',
  id: 'GFA00',
  color,
});

test('a print starts only with what the user says in their program', async ({ folder }) => {
  const jobs: Start[] = [];
  const cards: string[] = [];
  let spools = [spool(0, '#FEC600'), spool(1, '#000000')];
  const access = { host: 'secret', serial: 'secret', access_code: 'secret' };
  const world: World = {
    dist: join(import.meta.dirname, '../apps/web/dist'),
    studio: null,
    printers: () => [
      { name: 'lan', model: 'Bambu Lab A1', ...access, developer_mode: true },
      { name: 'a1', model: 'Bambu Lab A1', ...access },
    ],
    status: async () => ({ state: 'ready', nozzle_mm: 0.4, spools }),
    save: async (_, name) => {
      cards.push(name);
      return { replaced: false };
    },
    start: async (_, job) => {
      jobs.push(job);
    },
  };
  const way = new Unseen(world);
  const server = createServer(
    { way, studio: null, printers: () => true, folder: async () => folder, headless: true },
    () => {},
  );
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'claude-code', version: '1.0.0' },
    { capabilities: { elicitation: { form: {} } } },
  );
  const asked: any[] = [];
  let answer: () => any = () => ({ action: 'decline' });
  client.setRequestHandler('elicitation/create', async ({ params }) => {
    asked.push(params);
    return answer();
  });
  await Promise.all([server.connect(theirs), client.connect(ours)]);
  try {
    await use(client, 'open_model', { path: join(folder, 'cube.stl') });
    const print = async (printer = 'lan') => (await use(client, 'start_print', { printer })).said;
    expect(await print()).toMatchObject({ started: false });
    expect(asked[0].message).toMatch(/^Print on lan\? cube, \d+ min, \d+ g\./);
    expect(asked[0].requestedSchema.properties.filament_1.oneOf).toHaveLength(2);
    expect(JSON.stringify(asked)).not.toContain('secret');

    // Someone takes the spool out while the user still thinks about it.
    answer = () => {
      spools = [spool(0, '#FEC600')];
      return { action: 'accept', content: { filament_1: '1' } };
    };
    await expect(print()).rejects.toThrow(/have changed/);
    // Where the owner hasn't allowed it, nobody is even asked.
    await expect(print('a1')).rejects.toThrow(/isn’t set up/);
    expect(asked).toHaveLength(2);
    expect([cards, jobs]).toEqual([[], []]);

    answer = () => ({ action: 'accept', content: { filament_1: '0', levelling: false } });
    expect(await print()).toMatchObject({ started: true, printer: 'lan' });
    expect(cards).toEqual(['cube.gcode.3mf']);
    expect(jobs).toEqual([
      { file: 'cube.gcode.3mf', slots: [0], levelling: false, timelapse: false },
    ]);
  } finally {
    await client.close();
    way.close();
  }
});
