/** The page's end of the line to the program that speaks with agents. The program is played here. */
import { RENEW, VERSION } from '@alpaca/local/site';
import type { Call, Order } from '@alpaca/local/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const frame = { top: null as unknown };
vi.stubGlobal('window', frame);
vi.stubGlobal('document', { hidden: false, addEventListener() {}, querySelector: () => null });
vi.stubGlobal('location', { protocol: 'https:', hash: '', pathname: '/', search: '' });
vi.mock('../src/agent/picture.ts', () => ({ takePicture: { name: 'take_picture' } }));

const { command } = await import('../src/commands/registry.ts');
const { app } = await import('../src/project/store.ts');
const { connectAgents, disconnectAgents, startBridge } = await import('../src/agent/bridge.ts');

const calls: string[] = [];
let hold: Promise<void> | null = null;
const note = z.object({ text: z.string() });
command({
  name: 'note',
  title: 'Note',
  description: 'Remembers something.',
  input: note,
  effect: 'modifies',
  async run({ text }, { signal, byAgent }) {
    await hold;
    signal?.throwIfAborted();
    calls.push(`${text}${byAgent ? ' by an agent' : ''}`);
    return { noted: text };
  },
});
command({
  name: 'note_outside',
  title: 'Note it elsewhere',
  description: 'Reaches out of the slicer.',
  input: note,
  effect: 'consequential',
  run: ({ text }) => void calls.push(text),
});

command({
  name: 'get_project',
  title: 'Look at the project',
  description: 'Says what is there.',
  input: z.object({}),
  effect: 'none',
  run: () => ({ name: 'a project' }),
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('the line to the program', () => {
  /** What the page has said to each call. */
  let said: Record<string, any[]>;
  /** Calls that nobody waits for any more. */
  let over: Set<string>;
  let asked: string[];
  let tell: (order: Order) => Promise<void>;
  const call = (id: string, more: Partial<Call> = {}) =>
    tell({ call: { id, name: 'note', input: { text: id }, outside: false, ...more } });

  beforeEach(async () => {
    disconnectAgents();
    await settle();
    calls.length = 0;
    hold = null;
    said = {};
    over = new Set();
    asked = [];
    frame.top = frame;
    const line = new TransformStream<Uint8Array, Uint8Array>();
    const writer = line.writable.getWriter();
    tell = async (order) => {
      await writer.write(new TextEncoder().encode(`${JSON.stringify(order)}\n`));
      await settle();
    };
    vi.stubGlobal('fetch', async (url: string, { body, signal }: any) => {
      const [what, id] = new URL(url).pathname.replace('/api/agent/', '').split('/');
      asked.push(what);
      if (what === 'page') {
        signal.addEventListener('abort', () => writer.abort().catch(() => {}));
        return new Response(line.readable);
      }
      if (over.has(id)) return Response.json({ error: 'Nobody waits for it.' }, { status: 410 });
      said[id] = [...(said[id] ?? []), JSON.parse(body)];
      return Response.json({});
    });
  });

  it('says that it has heard, does it, and says what came of it', async () => {
    connectAgents();
    await tell({ version: '1.0.0' });
    await tell({ who: ['Claude'], here: true });
    expect(app().agents).toMatchObject({ who: ['Claude'], here: true });
    await call('one');
    expect(said.one).toEqual([{ percent: 0 }, { result: { noted: 'one' } }]);
    expect(calls).toEqual(['one by an agent']);
    await call('two', { input: { txet: 'two' } });
    expect(said.two[1].error).toContain('txet');
  });

  it('tells an agent when the program that brought it is an old one', async () => {
    connectAgents();
    await tell({ version: '1.0.0' });
    expect(app().agents.behind).toBe('1.0.0');
    await call('look', { name: 'get_project', input: {} });
    const { result } = said.look[1];
    expect(result.name).toBe('a project');
    expect(result.update).toContain('is version 1.0.0');
    expect(result.update).toContain(RENEW);
    // Not with every step.
    await call('one');
    expect(said.one[1]).toEqual({ result: { noted: 'one' } });
    // It may be another program after a while.
    await tell({ version: VERSION });
    expect(app().agents.behind).toBeNull();
    await call('again', { name: 'get_project', input: {} });
    expect(said.again[1]).toEqual({ result: { name: 'a project' } });
  });

  it('doesn’t do what nobody waits for any more, because the tab was asleep', async () => {
    connectAgents();
    over.add('late');
    await call('late');
    await call('next');
    expect(calls).toEqual(['next by an agent']);
    expect(said.late).toBeUndefined();
  });

  it('stops what is called off, also before it has begun', async () => {
    connectAgents();
    let go = () => {};
    hold = new Promise((resolve) => {
      go = resolve;
    });
    await call('one');
    await tell({ stop: 'one' });
    go();
    await settle();
    expect(calls).toEqual([]);
    expect(said.one.at(-1)?.error).toBeTruthy();

    const { fetch } = globalThis;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      await settle();
      return fetch(...args);
    });
    hold = null;
    tell({ call: { id: 'two', name: 'note', input: { text: 'two' }, outside: false } });
    await tell({ stop: 'two' });
    await settle();
    await settle();
    expect(calls).toEqual([]);
  });

  it('keeps apart what reaches out of the slicer', async () => {
    connectAgents();
    await call('one', { name: 'note_outside' });
    expect(said.one[1].error).toContain('has a tool of its own');
    await call('two', { name: 'note_outside', outside: true });
    expect(calls).toEqual(['two']);
    await call('three', { name: 'nonsense' });
    expect(said.three[1].error).toContain('There is no command nonsense');
  });

  it('starts by itself only when its user has connected it before', async () => {
    startBridge();
    await settle();
    expect(asked).toEqual([]);
    connectAgents();
    await settle();
    expect(asked).toEqual(['page']);
  });

  it('never works in a frame of another website', async () => {
    frame.top = {};
    connectAgents();
    vi.stubGlobal('location', { ...location, hash: '#agents' });
    startBridge();
    await settle();
    expect(asked).toEqual([]);
    expect(app().agents.wanted).toBe(false);
  });
});
