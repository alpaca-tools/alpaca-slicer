import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Watch, Way, Wish } from '../src/agents.ts';
import list from '../src/commands.json' with { type: 'json' };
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
    return { result, page: 'one', ...(opened ? { opened } : {}) };
  },
  greet: () => () => {},
};
const studio = { open: vi.fn(async (_file: string) => {}) };

async function connect(
  more: Partial<Surroundings> = {},
  name = 'claude-ai',
  options: ConstructorParameters<typeof Client>[1] = {},
  prepare: (client: Client) => void = () => {},
) {
  const met = vi.fn();
  const server = createServer(
    { way, studio, printers: () => true, folder: async () => '/a/folder', ...more },
    met,
  );
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name, version: '1.0.0' }, options);
  prepare(client);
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
      'show_plate',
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
    expect(toolsForEveryone().map((t) => t.name)).toEqual([
      ...plain.slice(0, -1),
      'get_guide',
      'save_file',
      'open_in_bambu_studio',
    ]);
  });

  it('has all commands, the usual ones with their input', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const { description } = tools.find((t) => t.name === 'run_commands')!;
    for (const line of list.commands) {
      const name = line.slice(0, line.indexOf('('));
      expect(description, name).toMatch(new RegExp(`\\b${name}\\b`));
    }
    expect(description).toContain('\nchange_settings(settings{}, object?');
    expect(description).toContain('\nslice(plate?)\n');
    expect(description).not.toContain('undefined');
  });

  it('is short enough that nobody cuts it, and says what a tool does to the world', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    for (const { name, description, inputSchema, annotations } of tools) {
      expect(description!.length, name).toBeLessThan(2048);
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
      'show_plate',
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

  it('stops when slicing says that it didn’t work', async () => {
    page.slice = () => ({ plate: 1, ok: false, error: 'The object is outside of the plate.' });
    const { use } = await connect();
    const steps = [{ command: 'slice' }, { command: 'show_layers' }];
    expect(await use('run_commands', { steps })).toMatchObject({
      isError: true,
      said: {
        results: [],
        failed: { command: 'slice', plate: 1, error: 'The object is outside of the plate.' },
        not_run: ['show_layers'],
      },
    });
  });

  it('shows pictures as such, wherever they are taken', async () => {
    page.undo = () => null;
    page.take_picture = ({ from }) => ({ image: btoa(from), type: 'image/jpeg', shows: from });
    const { use } = await connect();
    const steps = [
      { command: 'take_picture', input: { from: 'top' } },
      { command: 'undo' },
      { command: 'take_picture', input: { from: 'left' } },
    ];
    const { said, content } = await use('run_commands', { steps });
    expect(said.results).toEqual([
      { command: 'take_picture', result: { picture: 1, shows: 'top' } },
      { command: 'undo', result: null },
      { command: 'take_picture', result: { picture: 2, shows: 'left' } },
    ]);
    expect(content.slice(1)).toEqual(
      ['top', 'left'].map((from) => ({ type: 'image', data: btoa(from), mimeType: 'image/jpeg' })),
    );
  });

  it('understands steps that come as text, and says what is wrong with others', async () => {
    page.undo = (input) => input;
    const { use } = await connect();
    expect((await use('run_commands', { steps: '[{"command":"undo"}]' })).said).toEqual({
      results: [{ command: 'undo', result: {} }],
    });
    expect((await use('run_commands', { steps: [{ command: 'undo', input: null }] })).said).toEqual(
      { results: [{ command: 'undo', result: {} }] },
    );
    for (const steps of [[], ['undo'], [{ name: 'undo' }], {}, 7])
      expect((await use('run_commands', { steps })).texts[0]).toMatch(/^Give `steps`, like/);
  });

  it('tells how far it is, but nothing after the answer', async () => {
    page.undo = () => null;
    let late: Watch['progress'];
    page.slice = (_, { progress }) => {
      for (const percent of [10, 60, 40, 90]) progress?.(percent);
      late = progress;
      return {};
    };
    const { use } = await connect();
    const seen: unknown[] = [];
    const steps = [{ command: 'undo' }, { command: 'slice' }];
    await use('run_commands', { steps }, { onprogress: (p: any) => seen.push(p) });
    await vi.waitFor(() => expect(seen).toHaveLength(3));
    late!(99);
    await use('run_commands', { steps: [{ command: 'undo' }] });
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

describe('several calls at once', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => vi.useRealTimers());
  const ends: Array<() => void> = [];
  beforeEach(() => {
    ends.length = 0;
    page.undo = () => null;
    page.save_file = page.slice = () =>
      new Promise((resolve) => {
        ends.push(() => resolve({}));
      });
  });
  const did = () => wishes.map((w) => w.name);
  const patient = { timeout: 600_000 };

  it('are done one after the other, in the order they came', async () => {
    const { use } = await connect();
    const steps = (command: string) => ({ steps: [{ command }] });
    const all = [
      use('run_commands', steps('slice'), patient),
      use('save_file', { format: 'stl' }, patient),
      use('run_commands', steps('undo'), patient),
    ];
    await vi.waitFor(() => expect(did()).toEqual(['slice']));
    await vi.advanceTimersByTimeAsync(50_000);
    expect(did()).toEqual(['slice']);
    ends[0]();
    await vi.waitFor(() => expect(did()).toEqual(['slice', 'save_file']));
    await vi.advanceTimersByTimeAsync(1000);
    expect(did()).toHaveLength(2);
    ends[1]();
    for (const { isError } of await Promise.all(all)) expect(isError).toBe(false);
    expect(did()).toEqual(['slice', 'save_file', 'undo']);
  });

  it('don’t wait forever, and what nobody wants any more is left out', async () => {
    const { use } = await connect();
    const save = use('save_file', { format: 'gcode' }, patient);
    await vi.waitFor(() => expect(did()).toEqual(['slice']));
    await vi.advanceTimersByTimeAsync(10_000);
    const look = use('run_commands', { steps: [{ command: 'undo' }] }, patient);
    const stop = new AbortController();
    const never = use('run_commands', { steps: [{ command: 'undo' }] }, { signal: stop.signal });
    never.catch(() => {});
    await vi.advanceTimersByTimeAsync(1000);
    stop.abort();
    await expect(never).rejects.toThrow();
    // Slicing takes nearly all the time there is, but the file has to be saved all the same.
    await vi.advanceTimersByTimeAsync(85_000);
    ends[0]();
    await vi.waitFor(() => expect(did()).toEqual(['slice', 'save_file']));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await look).toMatchObject({
      isError: true,
      said: expect.stringMatching(/^The slicer is still busy/),
    });
    ends[1]();
    expect((await save).isError).toBe(false);
    // The next one doesn't have to wait for those.
    expect((await use('run_commands', { steps: [{ command: 'undo' }] })).isError).toBe(false);
    expect(did()).toEqual(['slice', 'save_file', 'undo']);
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
    page.save_file = ({ format }) => ({ path: `/a/folder/Cup.${format}` });
    const { use } = await connect();
    const done = async (input: Record<string, unknown>) => {
      wishes.length = 0;
      const { said } = await use('save_file', input);
      expect(said.path).toBe(`/a/folder/Cup.${input.format}`);
      return wishes.map(({ name, outside }) => `${name}${outside ? ' outside' : ''}`);
    };
    const sliced = ['slice', 'save_file outside'];
    expect(await done({ format: 'gcode.3mf', plate: 2 })).toEqual(sliced);
    expect(wishes[0].input).toEqual({ plate: 2 });
    expect(await done({ format: 'gcode' })).toEqual(sliced);
    expect(await done({ format: 'project' })).toEqual(['save_file outside']);
    expect(await done({ format: 'stl' })).toEqual(['save_file outside']);
  });

  it('hand a plate to Bambu Studio', async () => {
    page.slice = () => ({});
    page.save_file = ({ folder }) => ({ path: `${folder}/Cup.gcode.3mf` });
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

describe('the view of the plate', () => {
  const VIEW = 'ui://alpaca-slicer/plate.html';
  const view = '<!doctype html><title>Plate</title>';
  const shows = {
    capabilities: {
      extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
    },
  };
  beforeEach(() => {
    page.view_plate = ({ plate }) => ({
      data: 'x'.repeat(250_000),
      said: { plate: plate ?? 1, sliced: false },
      state: 'as it was',
    });
    page.plate_state = () => ({ state: 'as it was' });
    page.take_picture = () => ({ image: 'QUJD', type: 'image/jpeg', shows: 'the models' });
  });

  it('is a page that programs can load, and only they get what it shows', async () => {
    const { client } = await connect({ view }, 'claude-ai', shows);
    const { tools } = await client.listTools();
    const meta = Object.fromEntries(tools.map((t) => [t.name, t._meta]));
    expect(meta.show_plate).toEqual({ ui: { resourceUri: VIEW }, 'ui/resourceUri': VIEW });
    expect(meta.plate_data).toEqual({ ui: { resourceUri: VIEW, visibility: ['app'] } });
    expect(meta.open_model).toBeUndefined();
    const { contents } = await client.readResource({ uri: VIEW });
    expect(contents).toMatchObject([
      { uri: VIEW, mimeType: 'text/html;profile=mcp-app', text: view },
    ]);
  });

  it('gets what it shows in pieces, while the slicer is at work', async () => {
    const { use } = await connect({ view }, 'claude-ai', shows);
    const { said, content } = await use('show_plate', { plate: 2 });
    expect(said).toEqual({
      view: expect.any(String),
      parts: 3,
      buttons: ['save_file', 'open_in_bambu_studio'],
      plate: 2,
      sliced: false,
    });
    expect(content).toHaveLength(1);
    let end = () => {};
    page.slice = () =>
      new Promise((resolve) => {
        end = () => resolve({});
      });
    const slicing = use('run_commands', { steps: [{ command: 'slice' }] });
    let all = '';
    for (let part = 0; part < 3; part++)
      all += (await use('plate_data', { view: said.view, part })).texts[0];
    expect(all).toBe('x'.repeat(250_000));
    end();
    await slicing;
    for (const wrong of [
      { view: said.view, part: 3 },
      { view: 'another', part: 0 },
    ])
      expect(await use('plate_data', wrong)).toMatchObject({
        isError: true,
        texts: [expect.stringMatching(/^unknown view/)],
      });
  });

  it('comes with a picture where the program doesn’t say that it shows views', async () => {
    const picture = { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' };
    const quiet = await (await connect({ view })).use('show_plate');
    expect(quiet.said.view).toBeTruthy();
    expect(quiet.content[1]).toEqual(picture);
    const without = await (await connect()).use('show_plate');
    // The plate that was asked for, and not the one that is shown.
    await (await connect()).use('show_plate', { plate: 2 });
    expect(wishes.at(-1)).toMatchObject({ name: 'take_picture', input: { plate: 2 } });
    const note = expect.stringMatching(/may not show this to the user/);
    expect(without.said).toEqual({ plate: 1, sliced: false, note });
    expect(without.content[1]).toEqual(picture);
    // A tab from before there was a view.
    page.view_plate = () => {
      throw new Error('There is no command view_plate. describe_commands lists them.');
    };
    const old = await (await connect({ view })).use('show_plate');
    expect(old).toMatchObject({ isError: false, said: { note } });
    expect(old.content[1]).toEqual(picture);
  });

  it('saves what it shows, and nothing else', async () => {
    page.slice = () => ({ ok: true });
    page.save_file = () => ({ saved: 'a.gcode.3mf', path: '/home/a/a.gcode.3mf' });
    const { use } = await connect({ view }, 'claude-ai', shows);
    const { said } = await use('show_plate', { plate: 2 });
    const save = (view: string) => use('save_file', { format: 'gcode.3mf', plate: 2, view });
    expect((await save(said.view)).said).toMatchObject({ saved: 'a.gcode.3mf' });
    // The page doesn't get to know the view.
    expect(wishes.at(-1)!.input).toEqual({ format: 'gcode.3mf', plate: 2 });
    page.plate_state = () => ({ state: 'another' });
    wishes.length = 0;
    const changed = { isError: true, texts: ['The plate has changed since.'] };
    expect(await save(said.view)).toMatchObject(changed);
    expect(await use('open_in_bambu_studio', { plate: 2, view: said.view })).toMatchObject(changed);
    // One from before the program was started anew.
    expect(await save('older')).toMatchObject(changed);
    expect(wishes.filter((w) => w.name !== 'plate_state')).toEqual([]);
  });
});

describe('without a window', () => {
  const headless = { headless: true };
  const question = {
    id: 'q1',
    printer: 'lan',
    title: 'Cup, 40 min, 8 g',
    plate: 'Textured PEI Plate',
    needs: [
      { slot: 0, type: 'PLA', id: 'GFA00', color: '#FFFFFF' },
      { slot: 2, type: 'PETG', id: 'GFG00', color: '#000000' },
    ],
    spools: [
      { slot: 0, place: 'slot 1', type: 'PLA', name: 'PLA Basic', color: '#FFFFFF' },
      { slot: 1, place: 'slot 2', type: 'PETG', name: 'PETG HF', color: '#000000' },
      { slot: 3, place: 'slot 4', type: 'PLA', color: '#FF0000' },
    ],
    slots: [0, null],
  };
  const forms = { capabilities: { elicitation: { form: {} } } };
  /** A program whose user answers like this. */
  const answering = (answer: () => any, seen: any[] = []) =>
    connect(headless, 'claude-code', forms, (client) =>
      client.setRequestHandler('elicitation/create', async ({ params }) => {
        seen.push(params);
        return answer();
      }),
    );
  beforeEach(() => {
    page.slice = () => ({});
    page.ask_to_print = () => question;
    page.print_confirmed = () => ({ started: true, printer: 'lan' });
  });

  it('nothing says that the user sees it', async () => {
    const { client, use } = await connect(headless);
    const { tools } = await client.listTools();
    const told = JSON.stringify([client.getInstructions(), tools]);
    expect(client.getInstructions()!.length).toBeLessThan(2048);
    expect(told).not.toMatch(/browser|They see every|user sees every|clicked|Never click/);
    const picture = tools.find((t) => t.name === 'take_picture')!;
    expect(JSON.stringify(picture.inputSchema)).not.toContain('user');
    page.get_project = () => ({ plates: [] });
    opened = true;
    expect((await use('get_project')).texts).toEqual(['{"plates":[]}']);
  });

  it('the user gets the plate as a picture in a file, and can have it opened', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'alpaca-picture-'));
    const open = vi.fn((_path: string) => true);
    page.view_plate = () => ({ data: '{}', said: { plate: 2, sliced: false }, state: 's' });
    page.take_picture = () => ({ image: btoa('ABC'), type: 'image/jpeg', shows: 'the models' });
    const seen = { headless: true, folder: async () => folder, open };
    try {
      const { client, use } = await connect(seen);
      const tool = (await client.listTools()).tools.find((t) => t.name === 'show_plate')!;
      expect(tool.inputSchema.properties).toHaveProperty('in_window');
      const { said } = await use('show_plate');
      expect(said.picture_file).toBe(join(folder, 'plate-2.jpg'));
      expect(readFileSync(said.picture_file, 'utf8')).toBe('ABC');
      expect(said.note).toMatch(/may not show this.*in_window/);
      // Nothing opens by itself where someone wanted no window.
      expect(open).not.toHaveBeenCalled();
      const shown = await use('show_plate', { in_window: true });
      expect(open).toHaveBeenCalledWith(said.picture_file);
      expect(shown.said).toMatchObject({ opened: true });
      expect(shown.said.note).toBeUndefined();
      open.mockReturnValue(false);
      expect((await use('show_plate', { in_window: true })).said).toMatchObject({
        opened: false,
        note: expect.stringMatching(/couldn’t be opened/),
      });
      // A folder that can't be written to is no reason to fail.
      const broken = await connect({ ...seen, folder: async () => join(folder, 'none') });
      expect((await broken.use('show_plate')).said).not.toHaveProperty('picture_file');
    } finally {
      rmSync(folder, { recursive: true });
    }
    // With a window, the user sees the plate there.
    const { client, use } = await connect();
    const tool = (await client.listTools()).tools.find((t) => t.name === 'show_plate')!;
    expect(tool.inputSchema.properties).not.toHaveProperty('in_window');
    expect((await use('show_plate')).said).not.toHaveProperty('picture_file');
  });

  it('the user is asked by the agent’s program, and a print starts with what they say', async () => {
    const seen: any[] = [];
    const { use } = await answering(
      () => ({ action: 'accept', content: { filament_1: '3', filament_2: '1', timelapse: true } }),
      seen,
    );
    expect((await use('start_print', { printer: 'lan' })).said.started).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0].message).toMatch(/^Print on lan\? Cup, 40 min, 8 g\./);
    const { properties, required } = seen[0].requestedSchema;
    expect(properties.filament_1).toMatchObject({ default: '0' });
    expect(properties.filament_1.oneOf.map((o: any) => o.const)).toEqual(['0', '3']);
    expect(properties.filament_2.oneOf.map((o: any) => o.const)).toEqual(['1']);
    expect(required).toEqual(['filament_1', 'filament_2']);
    expect(wishes.map((w) => w.name)).toEqual(['slice', 'ask_to_print', 'print_confirmed']);
    expect(wishes[2]).toMatchObject({
      input: { id: 'q1', slots: [3, 1], levelling: true, timelapse: true },
      outside: true,
      local: true,
    });
  });

  it('nothing starts without a yes', async () => {
    for (const [answer, says] of [
      [{ action: 'decline' }, /decided against/],
      [{ action: 'cancel' }, /decided against/],
      // Neither a spool of another material nor none at all.
      [{ action: 'accept', content: { filament_1: '1', filament_2: '1' } }, /isn’t clear/],
      [{ action: 'accept', content: { filament_1: '0' } }, /isn’t clear|required|invalid/i],
    ] as const) {
      const { use } = await answering(() => answer);
      const { texts } = await use('start_print', { printer: 'lan' }).catch((e) => ({
        texts: [e.message],
      }));
      expect(texts[0]).toMatch(says);
    }
    expect(wishes.map((w) => w.name)).not.toContain('print_confirmed');
  });

  it('a slow way to the printer can be waited for, and nothing is done twice', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      let end = (_: unknown) => {};
      page.print_confirmed = page.save_to_printer = (_, { progress }) => {
        progress?.(40);
        return new Promise((resolve) => {
          end = resolve;
        });
      };
      const yes = () => ({ action: 'accept', content: { filament_1: '0', filament_2: '1' } });
      const asked: any[] = [];
      const { use } = await answering(yes, asked);
      for (const [tool, command] of [
        ['start_print', 'print_confirmed'],
        ['save_to_printer', 'save_to_printer'],
      ] as const) {
        wishes.length = 0;
        const did = () => wishes.filter((w) => w.name === command);
        const call = () => use(tool, { printer: 'lan' }, { timeout: 600_000 });
        const first = call();
        await vi.waitFor(() => expect(did()).toHaveLength(1));
        await vi.advanceTimersByTimeAsync(100_000);
        expect((await first).said).toMatch(
          /^The file is still on its way, 40 % so far\. Do the same/,
        );
        const second = call();
        await vi.advanceTimersByTimeAsync(1000);
        end({ printer: 'lan' });
        expect((await second).said).toEqual({
          printer: 'lan',
          note: expect.stringMatching(/wasn’t done again/),
        });
        expect(did()).toHaveLength(1);
        // And the one after that is a new one.
        const third = call();
        await vi.waitFor(() => expect(did()).toHaveLength(2));
        end({ printer: 'lan' });
        expect((await third).said).toEqual({ printer: 'lan' });
      }
      expect(asked).toHaveLength(2);

      // What came of it isn't taken for the plate that is there by now.
      for (const fails of [false, true]) {
        wishes.length = 0;
        const call = () => use('save_to_printer', { printer: 'lan' }, { timeout: 600_000 });
        const first = call();
        await vi.waitFor(() => expect(wishes.at(-1)?.name).toBe('save_to_printer'));
        await vi.advanceTimersByTimeAsync(100_000);
        await first;
        page.new_project = () => ({});
        await use('run_commands', { steps: [{ command: 'new_project' }] });
        const second = call();
        end(fails ? Promise.reject(new Error('The card is full.')) : { printer: 'lan' });
        if (fails)
          expect(await second).toMatchObject({
            isError: true,
            texts: ['Your earlier call failed: The card is full.'],
          });
        else
          expect((await second).said).toEqual({
            earlier: { printer: 'lan' },
            note: expect.stringMatching(/Nothing was done for the plate as it is now/),
          });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('nothing starts where the program can’t ask', async () => {
    const { use } = await connect(headless);
    expect(await use('start_print', { printer: 'lan' })).toMatchObject({
      isError: true,
      texts: [expect.stringMatching(/no way to ask them. Use save_to_printer/)],
    });
    expect(wishes).toEqual([]);
  });
});
