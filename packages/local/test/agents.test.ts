import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Agents, type Page, type Surroundings } from '../src/agents.ts';
import type { Order } from '../src/types.ts';

const dir = mkdtempSync(join(tmpdir(), 'alpaca-agents-'));
afterAll(() => rmSync(dir, { recursive: true }));
writeFileSync(join(dir, 'old one.stl'), 'solid old');
writeFileSync(join(dir, 'new.3mf'), 'zip');
writeFileSync(join(dir, 'notes.txt'), 'private');
utimesSync(join(dir, 'old one.stl'), 1000, 1000);

/** A page that keeps what it is told. */
class Tab implements Page {
  id: string;
  address = 'http://127.0.0.1:5296';
  site: boolean;
  orders: Order[] = [];
  constructor(id: string, site = false) {
    this.id = id;
    this.site = site;
  }
  tell(order: Order) {
    this.orders.push(order);
  }
  get last() {
    return this.orders.at(-1);
  }
  get calls() {
    return this.orders.flatMap((o) => o.call ?? []);
  }
}

const world = { show: vi.fn(), joined: vi.fn(), missed: vi.fn() } satisfies Surroundings;
let agents: Agents;
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  agents = new Agents(world);
});
afterEach(() => vi.useRealTimers());

/** Until what doesn't wait for a timer is done. Files are read meanwhile. */
const settled = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};
vi.setConfig({ fakeTimers: { toFake: ['setTimeout', 'clearTimeout', 'Date'] } });

describe('a call', () => {
  it('goes to the page, and its answer comes back', async () => {
    const tab = new Tab('one');
    agents.join(tab);
    const progress = vi.fn();
    const done = agents.call({ name: 'slice', input: { plate: 1 } }, { progress });
    await settled();
    const [call] = tab.calls;
    expect(call).toEqual({ id: expect.any(String), name: 'slice', input: { plate: 1 } });
    agents.answer(call.id, { percent: 40 });
    // It works, so it may take its time.
    vi.advanceTimersByTime(600_000);
    agents.answer(call.id, { result: { layers: 253 } });
    expect(await done).toEqual({ result: { layers: 253 }, page: 'one' });
    expect(progress.mock.calls).toEqual([[40]]);
    expect(world.show).not.toHaveBeenCalled();
    expect(() => agents.answer(call.id, { percent: 50 })).toThrow('Nobody waits');
  });

  it('fails with what the page says', async () => {
    const tab = new Tab('one');
    agents.join(tab);
    const done = agents.call({ name: 'slice', input: {} });
    done.catch(() => {});
    await settled();
    agents.answer(tab.calls[0].id, { error: 'There is nothing to print.' });
    await expect(done).rejects.toThrow('There is nothing to print.');
  });

  it('says that the tab is asleep when it doesn’t answer', async () => {
    const tab = new Tab('one');
    agents.join(tab);
    const done = agents.call({ name: 'slice', input: {} });
    done.catch(() => {});
    await settled();
    vi.advanceTimersByTime(12_000);
    await expect(done).rejects.toThrow('put it to sleep');
    expect(tab.last).toEqual({ stop: tab.calls[0].id });
  });

  it('is stopped in the page when nobody wants it any more', async () => {
    const tab = new Tab('one');
    agents.join(tab);
    const stop = new AbortController();
    const done = agents.call({ name: 'slice', input: {} }, { signal: stop.signal });
    done.catch(() => {});
    await settled();
    stop.abort();
    await expect(done).rejects.toThrow('Cancelled');
    expect(tab.last).toEqual({ stop: tab.calls[0].id });
  });

  it('fails when the page goes meanwhile', async () => {
    const tab = new Tab('one');
    const leave = agents.join(tab);
    const done = agents.call({ name: 'slice', input: {} });
    done.catch(() => {});
    await settled();
    leave();
    await expect(done).rejects.toThrow('closed or reloaded');
  });
});

describe('without a page', () => {
  it('opens one, once for all who ask, and says so', async () => {
    const both = [1, 2].map(() => agents.call({ name: 'get_project', input: {} }));
    await settled();
    vi.advanceTimersByTime(3000);
    await settled();
    expect(world.show).toHaveBeenCalledTimes(1);
    const tab = new Tab('one');
    agents.join(tab);
    await settled();
    for (const { id } of tab.calls) agents.answer(id, { result: 'empty' });
    expect(await Promise.all(both)).toEqual([
      { result: 'empty', page: 'one', opened: true },
      { result: 'empty', page: 'one', opened: true },
    ]);
  });

  it('waits for one that is being reloaded', async () => {
    const leave = agents.join(new Tab('one'));
    leave();
    const done = agents.call({ name: 'get_project', input: {} });
    await settled();
    vi.advanceTimersByTime(2500);
    const tab = new Tab('one');
    agents.join(tab);
    await settled();
    agents.answer(tab.calls[0].id, { result: 1 });
    expect(await done).toEqual({ result: 1, page: 'one' });
    expect(world.show).not.toHaveBeenCalled();
  });

  it('waits longer for pages that may not have found the program yet', async () => {
    agents = new Agents({ ...world, patience: () => 6000 });
    agents.call({ name: 'get_project', input: {} }).catch(() => {});
    await settled();
    vi.advanceTimersByTime(5900);
    await settled();
    expect(world.show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    await settled();
    expect(world.show).toHaveBeenCalledTimes(1);
  });

  it('gives up when the browser doesn’t open any', async () => {
    const done = agents.call({ name: 'get_project', input: {} });
    done.catch(() => {});
    await settled();
    vi.advanceTimersByTime(3000);
    await settled();
    vi.advanceTimersByTime(45_000);
    await expect(done).rejects.toThrow('the user has to allow it');
    expect(world.missed).toHaveBeenCalledTimes(1);
  });
});

describe('with several pages', () => {
  const callIn = async (...tabs: Tab[]) => {
    const before = tabs.map((t) => t.calls.length);
    const done = agents.call({ name: 'undo', input: {} });
    await settled();
    const i = tabs.findIndex((t, n) => t.calls.length > before[n]);
    agents.answer(tabs[i].calls.at(-1)!.id, { result: null });
    await done;
    return tabs[i].id;
  };

  it('stays in one while it works, and follows its user after a rest', async () => {
    const [a, b] = [new Tab('a'), new Tab('b')];
    agents.join(a);
    expect(await callIn(a, b)).toBe('a');
    agents.join(b);
    agents.look('b');
    expect(await callIn(a, b)).toBe('a');
    vi.advanceTimersByTime(4 * 60_000);
    expect(await callIn(a, b)).toBe('b');
    expect(a.last).toEqual({ who: [], here: false });
    expect(b.orders.filter((o) => 'here' in o).at(-1)).toEqual({ who: [], here: true });
  });

  it('goes where its user wants it at once', async () => {
    const [a, b] = [new Tab('a'), new Tab('b')];
    agents.join(a);
    agents.join(b);
    // The one that came last is the one that the user looks at.
    expect(await callIn(a, b)).toBe('b');
    agents.choose('a');
    expect(a.last).toEqual({ who: [], here: true });
    expect(await callIn(a, b)).toBe('a');
  });

  it('goes to another one when its own is closed', async () => {
    const [a, b] = [new Tab('a'), new Tab('b')];
    const leave = agents.join(a);
    agents.join(b);
    leave();
    vi.advanceTimersByTime(3000);
    expect(b.last).toEqual({ who: [], here: true });
    expect(await callIn(a, b)).toBe('b');
  });

  it('waits for its own while that is being reloaded', async () => {
    const [a, b] = [new Tab('a'), new Tab('b')];
    const leave = agents.join(a);
    agents.join(b);
    leave();
    agents.call({ name: 'undo', input: {} }).catch(() => {});
    vi.advanceTimersByTime(2000);
    await settled();
    expect(b.calls).toEqual([]);
    const again = new Tab('a');
    agents.join(again);
    await vi.waitFor(() => expect(again.calls).toHaveLength(1));
    expect(b.calls).toEqual([]);
  });

  it('has an agent look at a project that it doesn’t know before it goes on there', async () => {
    const [a, b] = [new Tab('a'), new Tab('b')];
    const leave = agents.join(a);
    agents.join(b);
    leave();
    vi.advanceTimersByTime(3000);
    const wish = { name: 'delete_objects', input: {}, knows: 'a' };
    await expect(agents.call(wish)).rejects.toThrow('look at it with get_project');
    expect(b.calls).toEqual([]);
    const look = agents.call({ ...wish, name: 'get_project' });
    await settled();
    agents.answer(b.calls[0].id, { result: 'the other one' });
    expect(await look).toEqual({ result: 'the other one', page: 'b' });
    const goOn = agents.call({ ...wish, knows: 'b' });
    await settled();
    agents.answer(b.calls[1].id, { result: null });
    expect(await goOn).toEqual({ result: null, page: 'b' });
  });

  it('lets no two have the same name', () => {
    agents.join(new Tab('a'));
    expect(() => agents.join(new Tab('a'))).toThrow('already');
  });

  it('tells one that it isn’t needed, so that the browser has lines left', () => {
    const tabs = ['a', 'b', 'c', 'd', 'e'].map((id) => new Tab(id));
    for (const tab of tabs) agents.join(tab);
    expect(tabs.map((t) => t.orders.some((o) => o.enough))).toEqual([
      false, // where agents work
      true,
      false,
      false,
      false,
    ]);
  });

  it('tells them who is there', () => {
    const tab = new Tab('a');
    agents.join(tab);
    expect(tab.orders[0]).toEqual({ version: expect.stringMatching(/^\d+\.\d+\.\d+$/) });
    const leave = agents.greet('Claude');
    agents.greet('Claude');
    agents.greet('Claude Code');
    expect(tab.last).toEqual({ who: ['Claude', 'Claude Code'], here: true });
    leave();
    expect(tab.last).toEqual({ who: ['Claude', 'Claude Code'], here: true });
  });
});

describe('files', () => {
  it('gives the page a model under a name that nobody can guess, as long as it needs it', async () => {
    const tab = new Tab('one');
    agents.join(tab);
    const done = agents.call({ name: 'open_model', input: { path: join(dir, 'old one.stl') } });
    await vi.waitFor(() => expect(tab.calls).toHaveLength(1));
    const { url, ...rest } = tab.calls[0].input;
    expect(rest).toEqual({});
    const [, id] =
      /^http:\/\/127\.0\.0\.1:5296\/api\/agent\/model\/([\w-]{16})\/old%20one\.stl$/.exec(
        String(url),
      )!;
    expect((await agents.model(id)).toString()).toBe('solid old');
    agents.answer(tab.calls[0].id, { result: {} });
    await done;
    expect(() => agents.model(id)).toThrow('no such model');
  });

  it('opens nothing but models, and no page for what isn’t there', async () => {
    const open = (path: string) => agents.call({ name: 'open_model', input: { path } });
    await expect(open(join(dir, 'notes.txt'))).rejects.toThrow('Only 3MF, STL and OBJ');
    await expect(open('new.3mf')).rejects.toThrow('not an absolute path');
    await expect(open(join(dir, 'gone.stl'))).rejects.toThrow(
      `Models in ${dir}, the newest first: new.3mf, old one.stl.`,
    );
    await expect(open(dir)).rejects.toThrow('This is a folder. Models in');
    expect(world.show).not.toHaveBeenCalled();
  });

  it('saves without ever replacing a file, and nothing but prints', async () => {
    const tab = new Tab('one');
    agents.join(tab);
    const call = { name: 'save_file', input: { format: 'gcode.3mf', folder: dir } };
    const done = agents.call({ ...call, outside: true });
    await vi.waitFor(() => expect(tab.calls).toHaveLength(1));
    const { id, input, outside } = tab.calls[0];
    // The page doesn't learn where.
    expect(input).toEqual({ format: 'gcode.3mf' });
    expect(outside).toBe(true);
    const save = (name: string, text: string) => agents.save(id, name, Buffer.from(text));
    expect(await save('Cup.gcode.3mf', 'one')).toBe(join(dir, 'Cup.gcode.3mf'));
    expect(await save('Cup.gcode.3mf', 'two')).toBe(join(dir, 'Cup 2.gcode.3mf'));
    expect(readFileSync(join(dir, 'Cup.gcode.3mf'), 'utf8')).toBe('one');
    for (const name of [
      '../Cup.stl',
      '..\\Cup.stl',
      '/tmp/x.gcode',
      '.hidden.stl',
      'run.sh',
      'Cup.gcode.3mf.command',
      'a\nb.stl',
      '.stl',
      '',
    ])
      await expect(save(name, 'x'), name).rejects.toThrow('not the name of a print');
    agents.answer(id, { result: {} });
    await done;
    await expect(save('Cup.stl', 'x')).rejects.toThrow('Nobody waits');
    await expect(
      agents.call({ name: 'save_file', input: { folder: join(dir, 'nowhere') } }),
    ).rejects.toThrow('There is no folder');
  });

  it('leaves printers to the page that this program serves', async () => {
    const tab = new Tab('one', true);
    agents.join(tab);
    await expect(agents.call({ name: 'list_printers', input: {}, local: true })).rejects.toThrow(
      'Only the slicer at http://localhost:5296 can',
    );
    expect(tab.calls).toEqual([]);
  });
});
