import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Watch, Way, Wish } from '../src/agents.ts';
import { createServer, type Surroundings, toolsForEveryone, whoIs } from '../src/mcp.ts';

/** What the page would do with each command. */
const page: Record<string, (input: any, watch: Watch) => unknown> = {};
const wishes: Wish[] = [];
let opened = false;
const way: Way = {
  async call(wish, watch = {}) {
    wishes.push(wish);
    const run = page[wish.name];
    if (!run) throw new Error(`There is no command “${wish.name}”.`);
    const result = await run(wish.input, watch);
    return opened ? { result, opened } : { result };
  },
  greet: () => () => {},
};
const studio = { open: vi.fn(async (_file: string) => {}) };

async function connect(more: Partial<Surroundings> = {}, name = 'claude-ai') {
  const met = vi.fn();
  const server = createServer(
    { way, studio, printers: () => true, folder: async () => '/a/folder', ...more },
    met,
  );
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name, version: '1.0.0' });
  await Promise.all([server.connect(theirs), client.connect(ours)]);
  /** What a tool says, and what it says in it. */
  const use = async (tool: string, input: Record<string, unknown> = {}, options = {}) => {
    const { content, isError = false } = await client.callTool(
      { name: tool, arguments: input },
      options,
    );
    const texts = (content as any[]).flatMap((c) => (c.type === 'text' ? c.text : []));
    let said: any = texts[0];
    try {
      said = JSON.parse(texts[0]);
    } catch {}
    return { content: content as any[], texts, said, isError };
  };
  return { client, met, use };
}

beforeEach(() => {
  for (const name of Object.keys(page)) delete page[name];
  wishes.length = 0;
  opened = false;
  studio.open.mockClear();
});

describe('what agents see', () => {
  it('is only what this computer can do', async () => {
    const names = async (more: Partial<Surroundings>) =>
      (await (await connect(more)).client.listTools()).tools.map((t) => t.name);
    const plain = [
      'open_model',
      'get_project',
      'run_commands',
      'describe_commands',
      'take_picture',
      'save_file',
    ];
    expect(await names({ studio: null, printers: () => false })).toEqual(plain);
    expect(await names({ printers: () => false })).toEqual([...plain, 'open_in_bambu_studio']);
    expect(await names({ studio: null })).toEqual([
      ...plain,
      'list_printers',
      'save_to_printer',
      'start_print',
    ]);
    expect(toolsForEveryone().map((t) => t.name)).toEqual([...plain, 'open_in_bambu_studio']);
  });

  it('is short enough that nobody cuts it, and says what a tool does to the world', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    for (const { name, description, inputSchema, annotations } of tools) {
      expect(description!.length, name).toBeLessThan(4096);
      expect(inputSchema.additionalProperties, name).toBe(false);
      expect(annotations?.title, name).toBeTruthy();
    }
    expect(client.getInstructions()!.length).toBeLessThan(2048);
    const which = (hint: 'readOnlyHint' | 'destructiveHint') =>
      tools.filter((t) => t.annotations?.[hint]).map((t) => t.name);
    expect(which('readOnlyHint')).toEqual([
      'get_project',
      'describe_commands',
      'take_picture',
      'list_printers',
    ]);
    // These reach out of the slicer, so their user gets asked about each on its own.
    expect(which('destructiveHint')).toEqual([
      'save_file',
      'open_in_bambu_studio',
      'save_to_printer',
      'start_print',
    ]);
  });

  it('comes with the name of who is there', async () => {
    const { met } = await connect({}, 'claude-code');
    await vi.waitFor(() => expect(met).toHaveBeenCalledWith('Claude Code'));
    for (const [info, name] of [
      [{ name: 'claude-ai' }, 'Claude'],
      [{ name: 'local-agent-mode-alpaca' }, 'Claude'],
      [{ name: 'cursor-vscode', title: 'Grok Build' }, 'Grok Build'],
      [{ name: 'Visual Studio Code' }, 'VS Code'],
      [{ name: 'my-agent' }, 'my-agent'],
      [{ name: 'x'.repeat(99) }, 'x'.repeat(40)],
      [undefined, 'An agent'],
    ] as const)
      expect(whoIs(info)).toBe(name);
  });
});

describe('run_commands', () => {
  it('runs one after the other, and stops at the first that fails', async () => {
    page.change_settings = ({ settings }) => ({ changed: Object.keys(settings) });
    page.slice = () => {
      throw new Error('There is nothing to print.');
    };
    const { use } = await connect();
    const { said, isError } = await use('run_commands', {
      steps: [
        { command: 'change_settings', input: { settings: { wall_loops: 4 } } },
        { command: 'slice' },
        { command: 'undo' },
      ],
    });
    expect(isError).toBe(true);
    expect(said).toEqual({
      results: [{ command: 'change_settings', result: { changed: ['wall_loops'] } }],
      failed: { command: 'slice', error: 'There is nothing to print.' },
      not_run: ['undo'],
    });
    expect(wishes.map((w) => w.name)).toEqual(['change_settings', 'slice']);
    // None of them may reach out of the slicer. The page sees to that when it isn't told otherwise.
    expect(wishes.some((w) => w.outside)).toBe(false);
  });

  it('understands steps that come as text, and says what is wrong with others', async () => {
    page.undo = () => null;
    const { use } = await connect();
    expect((await use('run_commands', { steps: '[{"command":"undo"}]' })).said).toEqual({
      results: [{ command: 'undo', result: null }],
    });
    for (const steps of [[], ['undo'], [{ name: 'undo' }], {}, 7])
      expect((await use('run_commands', { steps })).texts[0]).toMatch(/^Give `steps`, like/);
  });

  it('tells how far it is', async () => {
    page.undo = () => null;
    page.slice = (_, { progress }) => {
      for (const percent of [10, 60, 40, 90]) progress?.(percent);
      return {};
    };
    const { use } = await connect();
    const seen: unknown[] = [];
    const steps = [{ command: 'undo' }, { command: 'slice' }];
    await use('run_commands', { steps }, { onprogress: (p: any) => seen.push(p) });
    await vi.waitFor(() => expect(seen).toHaveLength(3));
    expect(seen).toEqual([110, 160, 190].map((progress) => ({ progress, total: 200 })));
  });

  describe('that take long', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
    afterEach(() => vi.useRealTimers());

    it('go on in the slicer, and the agent hears about it in time', async () => {
      page.undo = () => null;
      page.slice = (_, { progress }) => {
        progress?.(37.6);
        return new Promise(() => {});
      };
      const { use } = await connect();
      const steps = [{ command: 'undo' }, { command: 'slice' }, { command: 'show_layers' }];
      const work = use('run_commands', { steps }, { timeout: 600_000 });
      await vi.waitFor(() => expect(wishes).toHaveLength(2));
      await vi.advanceTimersByTimeAsync(100_000);
      const { said, isError } = await work;
      expect(isError).toBe(false);
      expect(said).toEqual({
        results: [{ command: 'undo', result: null }],
        goes_on: {
          command: 'slice',
          message: 'Slicing goes on, 38 % so far. Do the same again to wait for it.',
        },
        not_run: ['show_layers'],
      });
      const save = use('save_file', { format: 'gcode' }, { timeout: 600_000 });
      await vi.waitFor(() => expect(wishes).toHaveLength(3));
      await vi.advanceTimersByTimeAsync(100_000);
      expect(await save).toMatchObject({
        isError: false,
        said: 'Slicing goes on, 38 % so far. Do the same again to wait for it.',
      });
    });
  });
});

describe('the other tools', () => {
  it('open a file from here or from the web, but not both', async () => {
    page.open_model = (input) => input;
    const { use } = await connect();
    expect((await use('open_model', { path: '~/a.stl' })).said).toEqual({ path: '~/a.stl' });
    expect((await use('open_model', { url: 'https://x.example/a.stl' })).said).toEqual({
      url: 'https://x.example/a.stl',
    });
    for (const wrong of [{}, { path: '/a.stl', url: 'https://x.example/a.stl' }])
      expect(await use('open_model', wrong)).toMatchObject({
        isError: true,
        texts: ['Give either `path` or `url`.'],
      });
  });

  it('say what is in a folder', async () => {
    const { use } = await connect();
    const { said, isError } = await use('open_model', { path: import.meta.dirname });
    expect(said).toMatchObject({ folder: import.meta.dirname, models: [] });
    expect(said.note).toMatch(/^There are no 3MF, STL or OBJ files/);
    expect(isError).toBe(false);

    // Finished prints look like models, but there is nothing in them to go on with.
    const folder = mkdtempSync(join(tmpdir(), 'alpaca-'));
    for (const [i, name] of ['cup.stl', 'cup.gcode.3mf', 'kit.3MF', 'notes.txt'].entries()) {
      writeFileSync(join(folder, name), '');
      utimesSync(join(folder, name), 1000 + i, 1000 + i);
    }
    expect((await use('open_model', { path: folder })).said).toEqual({
      folder,
      models: ['kit.3MF', 'cup.stl'],
      sliced: ['cup.gcode.3mf'],
      note: 'Nothing is open yet. Give the path of one of the models. `sliced` are finished prints, which rarely hold a model.',
    });
    rmSync(folder, { recursive: true });
    expect(wishes).toEqual([]);
  });

  it('show a picture as one', async () => {
    page.take_picture = () => ({ image: 'QUJD', type: 'image/jpeg', shows: 'the models' });
    const { use } = await connect();
    expect((await use('take_picture', { from: 'top' })).content).toEqual([
      { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' },
      { type: 'text', text: '{"shows":"the models"}' },
    ]);
  });

  it('slice before they save what has to be sliced', async () => {
    page.slice = () => ({});
    page.export_file = ({ format }) => ({ path: `/a/folder/Cup.${format}` });
    const { use } = await connect();
    const done = async (input: Record<string, unknown>) => {
      wishes.length = 0;
      const { said } = await use('save_file', input);
      expect(said.path).toBe(`/a/folder/Cup.${input.format}`);
      return wishes.map(({ name, outside }) => `${name}${outside ? ' outside' : ''}`);
    };
    const sliced = ['slice', 'export_file outside'];
    expect(await done({ format: 'gcode.3mf', plate: 2 })).toEqual(sliced);
    expect(wishes[0].input).toEqual({ plate: 2 });
    expect(await done({ format: 'gcode' })).toEqual(sliced);
    expect(await done({ format: 'project' })).toEqual(['export_file outside']);
    expect(await done({ format: 'stl' })).toEqual(['export_file outside']);
  });

  it('hand a plate to Bambu Studio', async () => {
    page.slice = () => ({});
    page.export_file = ({ folder }) => ({ path: `${folder}/Cup.gcode.3mf` });
    const { use } = await connect();
    expect((await use('open_in_bambu_studio')).said).toEqual({ opened: 'Cup.gcode.3mf' });
    expect(studio.open).toHaveBeenCalledWith('/a/folder/Cup.gcode.3mf');
    expect(wishes[1]).toMatchObject({ input: { format: 'gcode.3mf' }, outside: true });
  });

  it('go to the page with the printers, and to no other', async () => {
    page.slice = () => ({});
    page.list_printers = page.save_to_printer = page.start_print = () => ({});
    const { use } = await connect();
    await use('list_printers');
    await use('save_to_printer', { printer: 'a1' });
    await use('start_print', { printer: 'a1' });
    expect(wishes.map((w) => [w.name, !!w.local, !!w.outside])).toEqual([
      ['list_printers', true, false],
      ['slice', false, false],
      ['save_to_printer', true, true],
      ['slice', false, false],
      ['start_print', true, true],
    ]);
  });

  it('aren’t there when they weren’t offered', async () => {
    const { use } = await connect({ printers: () => false, studio: null });
    for (const tool of ['start_print', 'open_in_bambu_studio', 'delete_everything'])
      expect(await use(tool)).toMatchObject({
        isError: true,
        texts: [`There is no tool ${tool}.`],
      });
    expect(wishes).toEqual([]);
  });

  it('say when a page had to be opened for them', async () => {
    page.get_project = () => ({ plates: [] });
    opened = true;
    const { use } = await connect();
    const { texts } = await use('get_project');
    expect(texts).toEqual(['{"plates":[]}', expect.stringMatching(/a new page was opened/)]);
  });
});
