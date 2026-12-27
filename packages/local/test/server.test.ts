import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo, Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Agents } from '../src/agents.ts';
import type { Printer } from '../src/printers.ts';
import { createApp, plateName, type World } from '../src/server.ts';
import { KEY, testDoors } from './doors.ts';

const SECRETS = { host: '192.168.7.7', serial: 'SECRETSERIAL', access_code: 'secretcode' };
const list: Printer[] = [
  { name: 'a1', ...SECRETS, model: 'Bambu Lab A1', nozzle_mm: 0.4 },
  { name: 'lan', ...SECRETS, model: 'Bambu Lab P1S', developer_mode: true },
];

const dir = mkdtempSync(join(tmpdir(), 'alpaca-test-'));
// Where the server puts what Bambu Studio opens.
process.env.TMPDIR = dir;
process.env.TEMP = dir;
afterAll(() => rmSync(dir, { recursive: true }));
const dist = join(dir, 'dist');
mkdirSync(dist);
writeFileSync(join(dist, 'index.html'), '<html><head><title>x</title></head></html>');
writeFileSync(join(dist, 'app.js'), 'let a;');
writeFileSync(join(dist, 'live-worker-Ab_1-2.js'), 'let b;');
mkdirSync(join(dist, 'assets'));
writeFileSync(join(dist, 'assets/worker-Ab_1-2.js'), 'let c;');
writeFileSync(join(dir, 'secret.txt'), 'no');

let server: Server;
let port: number;
let token: string;
const world = {
  dist,
  studio: { open: vi.fn(async (_file: string) => {}) },
  printers: () => list,
  status: vi.fn<World['status']>(),
  save: vi.fn<World['save']>(),
  start: vi.fn<World['start']>(),
};

interface Ask {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** Null sends none. */
  token?: string | null;
}

/** Not fetch, which neither lets a test pretend to be another host nor leaves “..” alone. */
function ask(path: string, { method = 'GET', headers = {}, body, token: own = token }: Ask = {}) {
  return new Promise<{ status: number; text: string; headers: Record<string, any> }>(
    (resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path,
          method,
          headers: {
            host: `localhost:${port}`,
            ...(own === null ? {} : { 'x-alpaca-token': own }),
            ...headers,
          },
        },
        (res) => {
          let text = '';
          res.on('data', (d) => {
            text += d;
          });
          res.on('end', () => resolve({ status: res.statusCode!, text, headers: res.headers }));
        },
      );
      req.on('error', reject);
      req.end(body);
    },
  );
}
const post = (path: string, body: string | Buffer = 'x', more: Ask = {}) =>
  ask(path, { method: 'POST', body, ...more });

beforeEach(async () => {
  vi.resetAllMocks();
  world.status.mockResolvedValue({ state: 'ready', spools: [] });
  world.save.mockResolvedValue({ replaced: false });
  server = createApp(world, testDoors());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  const page = await ask('/', { token: null });
  token = /<meta name="alpaca-local" content="([\w-]{30,})" \/><\/head>/.exec(page.text)![1];
});
afterEach(() => server.close());

describe('who may use it', () => {
  it('gives the page its files, but none from elsewhere', async () => {
    const js = await ask('/app.js', { token: null });
    expect(js).toMatchObject({ status: 200, text: 'let a;' });
    expect(js.headers['content-type']).toMatch(/^text\/javascript/);
    expect(js.headers['cross-origin-embedder-policy']).toBe('require-corp');
    expect((await ask('/app.js', { headers: { 'if-none-match': js.headers.etag } })).status).toBe(
      304,
    );
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/x.js', '/%'])
      expect((await ask(path)).status, path).toBeGreaterThanOrEqual(400);
  });

  it('has browsers keep what never changes, and ask about the rest', async () => {
    const keeps = async (path: string) => (await ask(path)).headers['cache-control'];
    expect(await keeps('/assets/worker-Ab_1-2.js')).toMatch(/max-age=31536000, immutable$/);
    expect(await keeps('/app.js')).toBe('no-cache');
    for (const path of ['/', '/index.html', '/assets/none.js', '/api/setup'])
      expect(await keeps(path), path).toBe('no-store');
  });

  it('lets nothing on the page run text as code, except in the worker that has to', async () => {
    const scripts = async (path: string) =>
      /script-src ([^;]+);/.exec((await ask(path)).headers['content-security-policy'])![1];
    for (const path of ['/', '/app.js', '/none', '/api/setup'])
      expect(await scripts(path), path).toBe("'self' 'wasm-unsafe-eval'");
    expect(await scripts('/live-worker-Ab_1-2.js')).toContain(" 'unsafe-eval'");
  });

  it('answers to no other name than its own', async () => {
    for (const host of [
      'evil.example',
      `evil.example:${port}`,
      `localhost:${port + 1}`,
      'localhost',
    ])
      for (const path of ['/', '/api/setup'])
        expect((await ask(path, { headers: { host } })).status, host + path).toBe(403);
    expect((await ask('/', { headers: { host: `127.0.0.1:${port}` } })).status).toBe(200);
  });

  it('lets no other page near Bambu Studio and the printers', async () => {
    const strangers: Ask[] = [
      { token: null },
      { token: 'x'.repeat(token.length) },
      { headers: { origin: 'https://evil.example' } },
      { headers: { origin: 'null' } },
      { headers: { origin: 'http://localhost:5297' } },
      { headers: { 'sec-fetch-site': 'cross-site' } },
      { headers: { 'sec-fetch-site': 'same-site' } },
    ];
    for (const stranger of strangers) {
      expect((await ask('/api/setup', stranger)).status).toBe(403);
      for (const path of ['studio?name=a.gcode.3mf', 'printers/lan/card?name=a.gcode.3mf'])
        expect((await post(`/api/${path}`, 'x', stranger)).status).toBe(403);
      const job = JSON.stringify({ file: 'a.gcode.3mf', slots: [0] });
      expect((await post('/api/printers/lan/start', job, stranger)).status).toBe(403);
    }
    for (const work of [world.studio.open, world.save, world.start, world.status])
      expect(work).not.toHaveBeenCalled();
    // Browsers ask before they send a header of another page. The answer is never yes.
    const before = await ask('/api/setup', {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example' },
    });
    expect(before.status).toBe(403);
    expect(Object.keys(before.headers).filter((h) => /^access-control/.test(h))).toEqual([]);
  });

  it('gives the page a password of its own, and never the key', async () => {
    for (const path of ['/', '/index.html', '/api/setup', '/api/agent/hello/a-question'])
      expect((await ask(path)).text, path).not.toContain(KEY);
    const other = await createApp(world, testDoors({ token: 'another-one' }));
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const { port: there } = other.address() as AddressInfo;
    const text = await fetch(`http://127.0.0.1:${there}/`).then((r) => r.text());
    other.close();
    expect(text).toContain('content="another-one"');
    expect(text).not.toContain(token);
  });

  it('turns other users of the computer away, whatever they say', async () => {
    const own = vi.fn(async () => false);
    const theirs = createApp(world, testDoors(), own);
    await new Promise<void>((resolve) => theirs.listen(0, '127.0.0.1', resolve));
    ({ port } = theirs.address() as AddressInfo);
    const { site } = testDoors();
    // Where the system doesn't say, it is nobody's. The next request asks again.
    own.mockRejectedValueOnce(new Error('no lsof'));
    expect((await ask('/', { token: null })).status).toBe(500);
    const claims: Ask[] = [{}, { token: null }, { token: null, headers: { origin: site } }];
    for (const claim of claims) {
      for (const path of ['/', '/app.js', '/api/setup', '/api/agent/hello/a-question']) {
        const { status, text, headers } = await ask(path, claim);
        expect([status, headers['access-control-allow-origin']], path).toEqual([403, undefined]);
        expect(text).not.toContain(token);
        expect(text).not.toContain('proof');
      }
      const job = JSON.stringify({ file: 'a.gcode.3mf', slots: [0] });
      for (const path of ['printers/lan/start', 'printers/lan/card?name=a.gcode.3mf', 'agent/page'])
        expect((await post(`/api/${path}`, job, claim)).status, path).toBe(403);
    }
    expect(world.save).not.toHaveBeenCalled();
    expect(world.start).not.toHaveBeenCalled();
    theirs.close();
  });

  it('lets no address name another host', async () => {
    const elsewhere = { headers: { origin: 'http://evil.example' } };
    for (const path of ['//evil.example/api/setup', '//evil.example/api/agent/hello/a-question'])
      expect((await ask(path, elsewhere)).status, path).toBeGreaterThanOrEqual(400);
  });
});

describe('what it does', () => {
  it('names the printers without their addresses and codes', async () => {
    const { text } = await ask('/api/setup');
    expect(JSON.parse(text)).toEqual({
      studio: true,
      printers: [
        { name: 'a1', model: 'Bambu Lab A1', nozzle_mm: 0.4, takes_jobs: false },
        { name: 'lan', model: 'Bambu Lab P1S', takes_jobs: true },
      ],
    });
    for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
  });

  it('opens a file in Bambu Studio under its own name', async () => {
    const age = (name: string, days: number) => {
      mkdirSync(join(dir, name));
      const then = Date.now() / 1000 - days * 24 * 60 * 60;
      utimesSync(join(dir, name), then, then);
    };
    age('alpaca-slicer-old', 2);
    age('alpaca-slicer-new', 0.5);
    age('something-else', 2);
    const name = 'Fräse & co.gcode.3mf';
    const { status } = await post(`/api/studio?name=${encodeURIComponent(name)}`, 'plate');
    expect(status).toBe(200);
    const [[file]] = world.studio.open.mock.calls;
    expect(file.endsWith(join('/1', name))).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('plate');
    await post('/api/studio?name=b.gcode.3mf', 'next');
    // The first may still be being read. Only those of earlier days are gone.
    expect(existsSync(file)).toBe(true);
    const there = ['alpaca-slicer-old', 'alpaca-slicer-new', 'something-else'].map((name) =>
      existsSync(join(dir, name)),
    );
    expect(there).toEqual([false, true, true]);
  });

  it('takes names of sliced plates only', () => {
    expect(plateName('Cube 2.gcode.3mf')).toBe('Cube 2.gcode.3mf');
    for (const name of [
      null,
      '',
      'a.3mf',
      'a.gcode.3mf.app',
      '.gcode.3mf',
      '..gcode.3mf',
      '../a.gcode.3mf',
      'a/b.gcode.3mf',
      'a\\b.gcode.3mf',
      'a\r\nDELE b.gcode.3mf',
      `${'a'.repeat(121)}.gcode.3mf`,
    ])
      expect(() => plateName(name), String(name)).toThrow(/not the name of a sliced plate/);
  });

  it('tells how far the file is, and what went wrong', async () => {
    world.save.mockImplementationOnce(async (_p, _name, _bytes, { progress }) => {
      progress(50);
      return { replaced: true };
    });
    const { text } = await post('/api/printers/a1/card?name=a.gcode.3mf', 'plate');
    expect(
      text
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l)),
    ).toEqual([{ percent: 0 }, { percent: 50 }, { ok: true, replaced: true }]);
    const [p, name, bytes] = world.save.mock.calls[0];
    expect([p.name, name, Buffer.from(bytes).toString()]).toEqual(['a1', 'a.gcode.3mf', 'plate']);
    world.save.mockRejectedValueOnce(new Error('The card is full.'));
    const failed = await post('/api/printers/a1/card?name=a.gcode.3mf');
    expect(failed.text).toContain('{"error":"The card is full."}');
  });

  it('calls a file off when the page is gone', async () => {
    let signal!: AbortSignal;
    const begun = new Promise<void>((resolve) => {
      world.save.mockImplementationOnce((_p, _name, _bytes, watch) => {
        signal = watch.signal;
        resolve();
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('Cancelled'))),
        );
      });
    });
    const stop = new AbortController();
    const upload = fetch(`http://localhost:${port}/api/printers/a1/card?name=a.gcode.3mf`, {
      method: 'POST',
      headers: { 'x-alpaca-token': token },
      body: 'plate',
      signal: stop.signal,
    }).then((r) => r.text());
    await begun;
    expect((await post('/api/printers/lan/card?name=b.gcode.3mf')).text).toMatch(/“a1” is still/);
    stop.abort();
    await expect(upload).rejects.toThrow();
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
    // And the next one gets its turn.
    await vi.waitFor(async () =>
      expect((await post('/api/printers/lan/card?name=b.gcode.3mf')).text).toContain('"ok":true'),
    );
  });

  it('leaves a printer alone that is at work', async () => {
    for (const state of ['printing', 'paused'] as const) {
      world.status.mockResolvedValue({ state, spools: [] });
      const { status, text } = await post('/api/printers/a1/card?name=a.gcode.3mf');
      expect([status, JSON.parse(text).error]).toEqual([409, expect.stringMatching(/is printing/)]);
      const job = JSON.stringify({ file: 'a.gcode.3mf', slots: [0] });
      expect((await post('/api/printers/lan/start', job)).status).toBe(409);
    }
    expect(world.save).not.toHaveBeenCalled();
    expect(world.start).not.toHaveBeenCalled();
  });

  it('starts prints only where the owner has allowed it', async () => {
    const job = { file: 'a.gcode.3mf', slots: [1, -1], levelling: true, timelapse: false };
    const start = (name: string, body: unknown = job) =>
      post(`/api/printers/${name}/start`, JSON.stringify(body));
    expect((await start('a1')).status).toBe(403);
    expect((await start('none')).status).toBe(404);
    world.status.mockResolvedValueOnce({ state: 'ready', spools: [], locked: true });
    expect((await start('lan')).text).toMatch(/Developer Mode/);
    for (const wrong of [
      null,
      { ...job, slots: [] },
      { ...job, slots: [-1] },
      { ...job, slots: [16] },
      { ...job, slots: ['0'] },
      { ...job, file: '../a.gcode.3mf' },
    ])
      expect((await start('lan', wrong)).status, JSON.stringify(wrong)).toBe(400);
    expect(world.start).not.toHaveBeenCalled();
    expect((await start('lan')).status).toBe(200);
    expect(world.start).toHaveBeenCalledWith(list[1], job);
  });

  it('starts none without a window, unless the user has said yes to an agent’s program', async () => {
    const agents = new Agents({ show: () => undefined, headless: true });
    const unseen = createApp({ ...world, headless: true }, testDoors({ agents }));
    await new Promise<void>((resolve) => unseen.listen(0, '127.0.0.1', resolve));
    ({ port } = unseen.address() as AddressInfo);
    const start = () =>
      post('/api/printers/lan/start', JSON.stringify({ file: 'a.gcode.3mf', slots: [0] }));
    const calls: any[] = [];
    agents.join({
      id: 'the-page',
      address: '',
      site: false,
      tell: (order: any) => order.call && calls.push(order.call),
    });
    /** What the server says to a start while an agent has called this. */
    const during = async (name: string) => {
      const done = agents.call({ name, input: {} });
      await vi.waitFor(() => expect(calls.at(-1)?.name).toBe(name));
      const { status } = await start();
      agents.answer(calls.at(-1).id, { result: {} });
      await done;
      return status;
    };
    expect((await start()).text).toMatch(/said yes/);
    expect(await during('save_to_printer')).toBe(403);
    expect(world.start).not.toHaveBeenCalled();
    expect(await during('print_confirmed')).toBe(200);
    expect((await start()).status).toBe(403);
    expect(world.start).toHaveBeenCalledTimes(1);
    unseen.close();
  });
});
