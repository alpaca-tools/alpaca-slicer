/** “Add MCP”, with the program as people get it: packed, and started by an agent. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { expect } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { PORT } from '../packages/local/src/site.ts';
import { test as base, cube, open, sliced, start } from './helpers.ts';

const PACKED = join(import.meta.dirname, '../node_modules/.cache/alpaca-mcp/server/index.js');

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
  agent(name: string): Promise<Agent>;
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
    const agent = async (name: string) => {
      const client = new Client({ name, version: '1.0.0' });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [PACKED],
          stderr: 'inherit',
          env: {
            ...(process.env as Record<string, string>),
            ALPACA_PORT: String(port),
            ALPACA_HOME: join(folder, 'home'),
            ALPACA_SITE: new URL(baseURL!).origin,
            BROWSER: 'none',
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
    /^claude mcp add -s user alpaca-slicer -- npx -y https:\/\/[\w.]+\/alpaca-slicer\.tgz$/,
  );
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
  await page.getByRole('button', { name: 'Add MCP' }).click();
  await page.getByRole('button', { name: 'Connect this tab' }).click();
  await expect(page.getByText('Looking for Claude…')).toBeVisible();
  const claude = await desk.agent('claude-ai');
  await expect(page.getByText('Claude is connected')).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Escape');

  // It sees what the user has open, and adds a file from the computer.
  expect((await claude.use('get_project')).plates[0].objects).toHaveLength(1);
  const models = join(desk.folder, 'models');
  expect((await claude.use('open_model', { path: models })).models).toEqual(['cube.stl']);
  const { opened, plates } = await claude.use('open_model', { path: join(models, 'cube.stl') });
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
    claude.use('run_commands', { steps: [{ command: 'export_file', input: { format: 'stl' } }] }),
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
  await claude.use('open_model', { path: join(desk.folder, 'models', 'cube.stl') });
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
