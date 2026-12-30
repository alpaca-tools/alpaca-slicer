/** “Add MCP”, with the program as people get it: packed, and started by an agent. */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createSite } from 'node:http';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { expect, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { PORT, RENEW, VERSION } from '../packages/local/src/site.ts';
import { test as base, cube, open, sliced, start } from './helpers.ts';

const PACKED = join(import.meta.dirname, '../node_modules/.cache/alpaca-mcp');

interface Agent {
  use(tool: string, input?: Record<string, unknown>): Promise<any>;
  /** Everything it said, pictures included. */
  content(tool: string, input?: Record<string, unknown>): Promise<any[]>;
  leave(): Promise<void>;
}
interface Desk {
  /** A folder of the user, with a model in it. */
  folder: string;
  port: number;
  /** `site` is the website that its program knows, `program` the folder where that one is. */
  agent(name: string, site?: string, program?: string): Promise<Agent>;
}

const test = base.extend<{ desk: Desk }>({
  desk: async ({ context, baseURL }, use) => {
    const folder = mkdtempSync(join(tmpdir(), 'alpaca-desk-'));
    mkdirSync(join(folder, 'models'));
    writeFileSync(join(folder, 'models', 'cube.stl'), cube().buffer);
    const probe = createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => probe.once('listening', resolve));
    const { port } = probe.address() as AddressInfo;
    await new Promise((resolve) => probe.close(resolve));
    // Pages look at the usual port, where the user's own program may be.
    await context.route(`http://127.0.0.1:${PORT}/**`, (route) =>
      route.continue({ url: route.request().url().replace(`:${PORT}`, `:${port}`) }),
    );
    const agents: Agent[] = [];
    const agent: Desk['agent'] = async (
      name,
      site = new URL(baseURL!).origin,
      program = PACKED,
    ) => {
      const client = new Client({ name, version: '1.0.0' });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [join(program, 'server/index.js')],
          stderr: 'inherit',
          env: {
            ...(process.env as Record<string, string>),
            ALPACA_PORT: String(port),
            ALPACA_HOME: join(folder, 'home'),
            ALPACA_SITE: site,
            BROWSER: 'none',
            // Also where there is no screen.
            ALPACA_HEADLESS: '0',
          },
        }),
      );
      const content: Agent['content'] = async (tool, input = {}) => {
        const said = await client.callTool({ name: tool, arguments: input });
        const all = said.content as any[];
        if (said.isError) throw new Error(all[0].text);
        return all;
      };
      const it: Agent = {
        content,
        use: async (tool, input) => JSON.parse((await content(tool, input))[0].text),
        leave: () => client.close(),
      };
      agents.push(it);
      return it;
    };
    await use({ folder, port, agent });
    for (const it of agents) await it.leave();
    rmSync(folder, { recursive: true });
  },
  // A page that looks for the program before it is there logs that. It is what it is meant to do.
  quiet: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await use(undefined);
    expect(errors).toEqual([]);
  },
});

const cubeOf = (desk: Desk) => ({ path: join(desk.folder, 'models', 'cube.stl') });

/** Lets the agents of the desk into a page. */
async function connect(page: Page) {
  await page.getByRole('button', { name: 'Add MCP' }).click();
  await page.getByRole('button', { name: 'Connect this tab' }).click();
}

test('tells how to add the slicer to Claude and other programs', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await start(page);
  await page.getByRole('button', { name: 'Add MCP' }).click();
  const menu = page.locator('.pop');
  await expect(menu.getByRole('heading')).toHaveText('Let Claude slice for you');
  const file = menu.getByRole('link', { name: 'Download the extension' });
  await expect(file).toHaveAttribute('href', /^https:\/\/[\w.]+\/alpaca-slicer\.mcpb$/);
  await menu.getByRole('radio', { name: 'Claude Code' }).click();
  await menu.getByRole('button', { name: 'Copy' }).click();
  await expect(menu.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
    /^claude mcp add -s user alpaca-slicer -- npx -y --fetch-retries=0 https:\/\/[\w.]+\/alpaca-slicer\.tgz$/,
  );
  await menu.getByRole('switch', { name: 'Without a window' }).click();
  await expect(menu.getByText(/alpaca-slicer\.tgz --headless$/)).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Connect this tab' })).toHaveCount(0);
  await menu.getByRole('switch', { name: 'Without a window' }).click();
  await menu.getByRole('radio', { name: 'VS Code' }).click();
  const link = await menu.getByRole('link').getAttribute('href');
  expect(JSON.parse(decodeURIComponent(link!.split('?')[1]))).toMatchObject({
    name: 'alpaca-slicer',
    command: 'npx',
  });
  // It is where it was when it opens again, and in the search as well.
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('mcp');
  await page.keyboard.press('Enter');
  await expect(menu.getByRole('heading')).toHaveText('Let VS Code slice for you');
});

test('an agent works in the tab that the user has connected', async ({ page, desk }) => {
  await start(page);
  await open(page, cube());
  await connect(page);
  await expect(page.getByText('Looking for Claude…')).toBeVisible();
  const claude = await desk.agent('claude-ai');
  await expect(page.getByText('Claude is connected')).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Escape');

  // It sees what the user has open, and adds a file from the computer.
  expect((await claude.use('get_project')).plates[0].objects).toHaveLength(1);
  const models = join(desk.folder, 'models');
  expect((await claude.use('open_model', { path: models })).models).toEqual(['cube.stl']);
  const { opened, plates } = await claude.use('open_model', cubeOf(desk));
  expect(opened).toHaveLength(1);
  expect(plates[0].objects.map((o: { id: string }) => o.id)).toContain(opened[0]);
  const { results } = await claude.use('run_commands', {
    steps: [
      { command: 'arrange_objects' },
      { command: 'change_settings', input: { settings: { wall_loops: 5 } } },
      { command: 'slice' },
    ],
  });
  expect(results[0].result.objects).toHaveLength(2);
  expect(results[2].result.layers).toBe(100);
  await expect(page.getByRole('button', { name: '5 walls' })).toBeVisible();
  const [picture, words] = await claude.content('take_picture', { from: 'top' });
  expect(picture).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
  expect(words.text).toContain('x grows to the right, y upwards, in mm on the plate');
  expect(Buffer.from(picture.data, 'base64').length).toBeGreaterThan(5000);

  // What leaves the slicer has a tool of its own, and never takes the place of another file.
  const wish = { format: 'gcode.3mf', name: 'Two cubes', folder: desk.folder };
  const save = () => claude.use('save_file', wish);
  await expect(
    claude.use('run_commands', { steps: [{ command: 'save_file', input: { format: 'stl' } }] }),
  ).rejects.toThrow('has a tool of its own');
  const files = [await save(), await save()];
  expect(files.map((f) => f.saved)).toEqual(['Two cubes.gcode.3mf', 'Two cubes 2.gcode.3mf']);
  expect(files[0]).not.toHaveProperty('note');
  expect(files[1].note).toContain('It is still there.');
  for (const { path, saved } of files) {
    expect(path).toBe(join(desk.folder, saved));
    const plate = strFromU8(unzipSync(readFileSync(path))['Metadata/plate_1.gcode']);
    expect(plate).toContain('; total layer number: 100');
    expect(plate).toMatch(/; wall_loops = 5/);
  }

  // The user can take it all back, and end it.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByRole('button', { name: '2 walls' })).toBeVisible();
  await page.getByRole('button', { name: 'Claude', exact: true }).click();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Add MCP' })).toBeVisible();
});

test('an agent gets a page of its own when none is open', async ({ page, desk }) => {
  const claude = await desk.agent('claude-code');
  const asked = claude.use('get_project');
  // What the program would open in the user's browser.
  await page.goto(`http://localhost:${desk.port}/`);
  expect((await asked).plates).toHaveLength(1);
  // It comes from the website, with what the website can't have.
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await page.getByRole('button', { name: 'Claude Code' }).click();
  await expect(page.getByText('It works in this tab.')).toBeVisible();
  await page.keyboard.press('Escape');
  await claude.use('open_model', cubeOf(desk));
  await claude.use('run_commands', { steps: [{ command: 'slice' }] });
  await sliced(page);

  // A second agent shares the page, and has it to itself when the first one goes.
  const code = await desk.agent('claude-ai');
  await expect(page.getByRole('button', { name: 'Claude Code +1' })).toBeVisible();
  await claude.leave();
  await expect(page.getByRole('button', { name: 'Claude', exact: true })).toBeVisible({
    timeout: 15_000,
  });
  expect((await code.use('get_project')).plates[0].objects[0].name).toBe('cube');
});

test('an old program is told that there is a new one', async ({ page, desk }) => {
  const old = join(desk.folder, 'old');
  cpSync(PACKED, old, { recursive: true });
  const file = join(old, 'server/index.js');
  const code = readFileSync(file, 'utf8');
  expect(code).toContain(`"${VERSION}"`);
  writeFileSync(file, code.replaceAll(`"${VERSION}"`, '"1.0.0"'));
  const claude = await desk.agent('claude-code', undefined, old);
  const asked = claude.use('get_project');
  await page.goto(`http://localhost:${desk.port}/`);
  expect((await asked).update).toContain(`is version 1.0.0, and ${VERSION} is out`);
  await page.getByRole('button', { name: 'Claude Code' }).click();
  await expect(page.getByText('The program on your computer is version 1.0.0.')).toBeVisible();
  await expect(page.getByText(RENEW)).toBeVisible();
  await claude.leave();

  const now = await desk.agent('claude-ai');
  await expect(page.getByText('Claude is connected')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('The program on your computer')).toHaveCount(0);
  expect(await now.use('get_project')).not.toHaveProperty('update');
});

test('no other website gets agents to work in a slicer that it has in a frame', async ({
  page,
  baseURL,
}) => {
  const site = createSite((_, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(`<iframe src="${baseURL}#agents" width="1200" height="700"></iframe>`);
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => site.once('listening', resolve));
  const asked: string[] = [];
  page.on('request', (r) => r.url().includes(`:${PORT}/`) && asked.push(r.url()));
  await page.goto(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`);
  const frame = page.frameLocator('iframe');
  await frame.getByRole('button', { name: 'Add MCP' }).click();
  await frame.getByRole('button', { name: 'Connect this tab' }).click();
  await expect(frame.getByText('Open the slicer in a tab of its own')).toBeVisible();
  expect(asked).toEqual([]);
  site.closeAllConnections();
  site.close();
});

test('an open page goes on when the website has got a new version', async ({
  browser,
  desk,
  baseURL,
}) => {
  let updated = false;
  const site = createSite(async (request, response) => {
    // The files of the version before are gone.
    if (updated && request.url!.startsWith('/assets/')) return response.writeHead(404).end();
    const file = await fetch(new URL(request.url!, baseURL));
    response.writeHead(file.status, { 'Content-Type': file.headers.get('content-type') ?? '' });
    response.end(Buffer.from(await file.arrayBuffer()));
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => site.once('listening', resolve));
  const { port } = site.address() as AddressInfo;
  const claude = await desk.agent('claude-ai', `http://127.0.0.1:${port}`);
  // In this one the browser keeps files, as it does for people.
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`http://localhost:${desk.port}/`);
  await page.waitForFunction(() =>
    ['pictures', 'parse.worker', 'worker'].every((name) =>
      performance.getEntriesByType('resource').some((r) => r.name.includes(`/${name}-`)),
    ),
  );
  updated = true;
  expect((await fetch(`http://localhost:${desk.port}/assets/x.js`)).status).toBe(404);

  await claude.use('open_model', cubeOf(desk));
  // A change ends what the engine is busy with, and it needs a new worker for the next plate.
  const another = page.waitForEvent('worker', (w) => w.url().includes('/worker-'));
  const steps = [{ command: 'duplicate_objects', input: { copies: 8 } }, { command: 'slice' }];
  const slicing = claude.use('run_commands', { steps });
  // In one go, for the slicing may be over by the time another message arrives.
  await page.waitForFunction(() => {
    const button = document.querySelector<HTMLElement>('.actions .primary');
    if (!/^[1-9]\d?%$/.test(button?.style.getPropertyValue('--done') ?? '')) return false;
    (window as any).alpaca.run('change_settings', { settings: { wall_loops: 6 } });
    return true;
  });
  await another;
  expect((await slicing).results[1].result.layers).toBe(100);
  const { path } = await claude.use('save_file', { format: 'gcode.3mf', folder: desk.folder });
  const file = unzipSync(readFileSync(path));
  expect(strFromU8(file['Metadata/plate_1.gcode'])).toMatch(/; wall_loops = 6/);
  expect(file['Metadata/plate_1.png'].length).toBeGreaterThan(1000);
  await context.close();
  site.closeAllConnections();
  site.close();
});
