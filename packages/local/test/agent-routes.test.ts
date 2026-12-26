import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { programKey, proof } from '../src/agent-routes.ts';
import { Agents } from '../src/agents.ts';
import { createApp } from '../src/server.ts';
import { KEY, testDoors } from './doors.ts';

const SITE = 'https://slicer.example';
const dir = mkdtempSync(join(tmpdir(), 'alpaca-routes-'));
afterAll(() => rmSync(dir, { recursive: true }));
writeFileSync(join(dir, 'cup.stl'), 'solid cup');

const world = {
  dist: null,
  studio: { open: vi.fn(async () => {}) },
  printers: () => [],
  status: vi.fn(),
  save: vi.fn(),
  start: vi.fn(),
};
let agents: Agents;
let server: Server;
let port: number;
let token: string;
const giveWay = vi.fn(() => true);

type Headers = Record<string, string>;
interface Asked {
  status: number;
  headers: Record<string, any>;
  text: Promise<string>;
  /** What has come so far, line by line. */
  lines: any[];
  close(): void;
}

function ask(method: string, path: string, headers: Headers = {}, body?: unknown): Promise<Asked> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path: `/api/${path}`, method, headers },
      (res) => {
        const lines: any[] = [];
        let all = '';
        let rest = '';
        const text = new Promise<string>((done) => {
          res.setEncoding('utf8').on('data', (piece) => {
            all += piece;
            const parts = (rest + piece).split('\n');
            rest = parts.pop()!;
            if (String(res.headers['content-type']).includes('ndjson'))
              lines.push(...parts.map((l) => JSON.parse(l)));
          });
          res.on('close', () => done(all));
        });
        const { statusCode: status = 0, headers } = res;
        resolve({ status, headers, text, lines, close: () => req.destroy() });
      },
    );
    req.on('error', reject);
    req.end(typeof body === 'string' || body === undefined ? body : JSON.stringify(body));
  });
}

const website: Headers = { origin: SITE, 'sec-fetch-site': 'cross-site' };
const local = (): Headers => ({ 'x-alpaca-token': token });
const program: Headers = { 'x-alpaca-key': programKey(KEY) };
const PAGE = { id: 'page-0001' };

beforeEach(async () => {
  vi.clearAllMocks();
  agents = new Agents({ show() {} });
  const doors = testDoors({ agents, site: SITE, giveWay });
  token = doors.token;
  server = createApp(world, doors);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterEach(() => {
  server.close();
  server.closeAllConnections();
});

describe.each([
  ['its own page', local],
  ['the website', () => website],
])('%s', (_, headers) => {
  it('gets orders and answers them', async () => {
    const page = await ask('POST', 'agent/page', headers(), PAGE);
    expect(page.status).toBe(200);
    const leave = agents.greet('Claude');
    const progress = vi.fn();
    const done = agents.call({ name: 'slice', input: { plate: 2 } }, { progress });
    await vi.waitFor(() => expect(page.lines.at(-1).call).toBeDefined());
    expect(page.lines.slice(0, 3)).toEqual([
      { version: expect.any(String) },
      { who: [], here: true },
      { who: ['Claude'], here: true },
    ]);
    const { id } = page.lines.at(-1).call;
    await ask('POST', `agent/answer/${id}`, headers(), { percent: 50 });
    await ask('POST', `agent/answer/${id}`, headers(), { result: { layers: 3 } });
    expect(await done).toEqual({ result: { layers: 3 }, page: PAGE.id });
    expect(progress).toHaveBeenCalledWith(50);
    leave();
    // It is gone as soon as its line is closed, and may come again.
    page.close();
    await vi.waitFor(() => expect(() => agents.look(PAGE.id)).toThrow('isn’t connected'));
    expect((await ask('POST', 'agent/page', headers(), PAGE)).status).toBe(200);
  });

  it('gets the model that an agent opens, and saves what one wants', async () => {
    const page = await ask('POST', 'agent/page', headers(), PAGE);
    const open = agents.call({ name: 'open_model', input: { path: join(dir, 'cup.stl') } });
    await vi.waitFor(() => expect(page.lines.at(-1).call).toBeDefined());
    const { id, input } = page.lines.at(-1).call;
    const { pathname } = new URL(input.url);
    const model = await ask('GET', pathname.replace('/api/', ''), headers());
    expect([model.status, await model.text]).toEqual([200, 'solid cup']);
    await ask('POST', `agent/answer/${id}`, headers(), { result: {} });
    await open;
    expect((await ask('GET', pathname.replace('/api/', ''), headers())).status).toBe(404);

    const save = agents.call({ name: 'save_file', input: { folder: dir }, outside: true });
    await vi.waitFor(() => expect(page.lines.at(-1).call.name).toBe('save_file'));
    const file = `agent/file/${page.lines.at(-1).call.id}?name=`;
    const wrong = await ask('POST', `${file}${encodeURIComponent('../x.stl')}`, headers(), 'x');
    expect(wrong.status).toBe(400);
    const saved = await ask('POST', `${file}Gr%C3%BCn.gcode.3mf`, headers(), 'plate');
    const { path } = JSON.parse(await saved.text);
    expect(path).toBe(join(dir, 'Grün.gcode.3mf'));
    expect(readFileSync(path, 'utf8')).toBe('plate');
    rmSync(path);
    await ask('POST', `agent/answer/${page.lines.at(-1).call.id}`, headers(), { result: {} });
    await save;
  });
});

describe('the website', () => {
  it('may ask from its own address, and no other site may', async () => {
    const asks = (origin: string) =>
      ask('OPTIONS', 'agent/page', {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-private-network': 'true',
      });
    const ours = await asks(SITE);
    expect(ours.status).toBe(204);
    expect(ours.headers['access-control-allow-origin']).toBe(SITE);
    expect(ours.headers['access-control-allow-private-network']).toBe('true');
    for (const origin of [
      'https://evil.example',
      'http://slicer.example',
      `${SITE}.evil`,
      'null',
    ]) {
      const { status, headers } = await asks(origin);
      expect(status, origin).toBeGreaterThanOrEqual(400);
      expect(Object.keys(headers).filter((h) => /^access-control/.test(h))).toEqual([]);
    }
  });

  it('gets neither printers nor Bambu Studio, nor what programs may', async () => {
    for (const [method, path] of [
      ['GET', 'setup'],
      ['POST', 'studio?name=a.gcode.3mf'],
      ['GET', 'printers/a1'],
      ['POST', 'printers/a1/start'],
      ['OPTIONS', 'setup'],
      ['GET', 'agent/hello/a-question'],
      ['POST', 'agent/guest'],
      ['POST', 'agent/call'],
      ['POST', 'agent/yield'],
    ])
      expect((await ask(method, path, website)).status, path).toBe(403);
    expect(world.studio.open).not.toHaveBeenCalled();
    expect(giveWay).not.toHaveBeenCalled();
  });
});

describe('strangers', () => {
  it('get nowhere', async () => {
    const strangers: Headers[] = [
      {},
      { 'x-alpaca-token': 'x'.repeat(token.length) },
      { 'x-alpaca-key': 'x'.repeat(43) },
      // The key itself is not what opens a door.
      { 'x-alpaca-key': KEY },
      { ...local(), origin: 'https://evil.example' },
      { ...local(), 'sec-fetch-site': 'cross-site' },
      { ...program, origin: 'https://evil.example' },
      { origin: 'null' },
      { ...website, host: 'evil.example' },
    ];
    for (const stranger of strangers)
      for (const what of ['page', 'look', 'choose', 'answer/x', 'file/x', 'guest', 'call', 'yield'])
        expect(
          (await ask('POST', `agent/${what}`, stranger, PAGE)).status,
          what + JSON.stringify(stranger),
        ).toBe(403);
    expect((await ask('GET', 'agent/model/x', { origin: 'https://evil.example' })).status).toBe(
      403,
    );
    expect(giveWay).not.toHaveBeenCalled();
  });

  it('can’t learn the key from what everyone may ask', async () => {
    const said = await ask('GET', 'agent/hello/some-question');
    const text = await said.text;
    expect(JSON.parse(text)).toEqual({ proof: proof(KEY, 'some-question') });
    expect(text).not.toContain(KEY);
    // Nothing one can ask for has this answer.
    expect(text).not.toContain(token);
    expect(text).not.toContain(programKey(KEY));
    for (const odd of ['x', 'a%20question', 'some-question/more', `${'x'.repeat(65)}`])
      expect((await ask('GET', `agent/hello/${odd}`)).status, odd).toBe(400);
  });

  it('are told what is wrong with what they say', async () => {
    for (const wrong of ['', 'null', '7', '{"id":7}', '{"id":"short"}', '{"id":"../../x"}'])
      expect((await ask('POST', 'agent/page', local(), wrong)).status, wrong).toBe(400);
    expect((await ask('POST', 'agent/look', local(), PAGE)).status).toBe(404);
    expect((await ask('POST', 'agent/answer/none', local(), { result: 1 })).status).toBe(410);
    expect((await ask('POST', 'agent/none', local(), {})).status).toBe(404);
    expect((await ask('POST', 'agent/page', local(), `"${'x'.repeat(1_000_001)}"`)).status).toBe(
      413,
    );
  });
});

describe('another program of the same user', () => {
  it('hands its calls in', async () => {
    const page = await ask('POST', 'agent/page', local(), PAGE);
    const wish = { name: 'slice', input: {} };
    const call = await ask('POST', 'agent/call', program, wish);
    await vi.waitFor(() => expect(page.lines.at(-1).call).toBeDefined());
    const { id, name } = page.lines.at(-1).call;
    expect(name).toBe('slice');
    agents.answer(id, { percent: 10 });
    agents.answer(id, { result: { ok: 1 } });
    await call.text;
    expect(call.lines).toEqual([{ percent: 10 }, { result: { ok: 1 }, page: PAGE.id }]);

    const bad = await ask('POST', 'agent/call', program, wish);
    await vi.waitFor(() => expect(page.lines.at(-1).call.id).not.toBe(id));
    agents.answer(page.lines.at(-1).call.id, { error: 'Nothing to print.' });
    await bad.text;
    expect(bad.lines).toEqual([{ error: 'Nothing to print.' }]);
  });

  it('calls off what it doesn’t want any more, and is gone when it ends', async () => {
    const page = await ask('POST', 'agent/page', local(), PAGE);
    const guest = await ask('POST', 'agent/guest', program, { who: 'Claude Code' });
    await vi.waitFor(() => expect(page.lines.at(-1)).toEqual({ who: ['Claude Code'], here: true }));
    const call = await ask('POST', 'agent/call', program, { name: 'slice', input: {} });
    await vi.waitFor(() => expect(page.lines.at(-1).call).toBeDefined());
    const { id } = page.lines.at(-1).call;
    call.close();
    await vi.waitFor(() => expect(page.lines.at(-1)).toEqual({ stop: id }));
    guest.close();
    await vi.waitFor(() => expect(page.lines.at(-1)).toEqual({ who: [], here: true }));
  });

  it('may ask for the port', async () => {
    const said = await ask('POST', 'agent/yield', program);
    expect(JSON.parse(await said.text)).toEqual({ ok: true });
    expect(giveWay).toHaveBeenCalledTimes(1);
  });
});
