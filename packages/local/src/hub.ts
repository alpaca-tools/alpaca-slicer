/**
 * Pages look for agents at one port, but there may be several programs that bring some: each Claude
 * session starts its own, and `npm start` is one as well. The first gets the port. The others pass their
 * calls on to it, and when it ends, another one takes its place.
 */
import { randomBytes } from 'node:crypto';
import { type IncomingMessage, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { programKey, proof } from './agent-routes.ts';
import type { Agents, Done, Watch, Way, Wish } from './agents.ts';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Listens at a port of this computer. False if it is taken, or if the system keeps it for itself. */
export const listen = (server: Server, port: number) =>
  new Promise<boolean>((resolve, reject) => {
    const failed = (e: NodeJS.ErrnoException) => {
      server.off('listening', worked);
      if (['EADDRINUSE', 'EACCES', 'EPERM'].includes(e.code ?? '')) resolve(false);
      else reject(e);
    };
    const worked = () => {
      server.off('error', failed);
      resolve(true);
    };
    server.once('error', failed);
    server.once('listening', worked);
    server.listen(port, '127.0.0.1');
  });

/** Not fetch, which gives up on an answer that takes minutes. */
function ask(
  port: number,
  method: string,
  path: string,
  { key, body, signal }: { key?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: `/api/agent/${path}`,
        method,
        signal,
        headers: { ...(key ? { 'X-Alpaca-Key': programKey(key) } : {}) },
      },
      resolve,
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function* linesOf(res: IncomingMessage): AsyncGenerator<any> {
  let rest = '';
  res.setEncoding('utf8');
  for await (const piece of res) {
    const lines = (rest + piece).split('\n');
    rest = lines.pop()!;
    for (const line of lines) if (line) yield JSON.parse(line);
  }
}

const whole = async (res: IncomingMessage) => {
  let text = '';
  for await (const piece of res.setEncoding('utf8')) text += piece;
  return JSON.parse(text);
};

/** Whether the program at the port is one of this kind, and this user's. */
export async function isOurs(port: number, key: string): Promise<boolean> {
  const question = randomBytes(18).toString('base64url');
  try {
    const signal = AbortSignal.timeout(2000);
    const said = await whole(await ask(port, 'GET', `hello/${question}`, { signal }));
    return said.proof === proof(key, question);
  } catch {
    return false;
  }
}

/** Asks the program at the port to leave it. False if it stays. Fails when it has just gone. */
export const askForPort = async (port: number, key: string): Promise<boolean> =>
  (await whole(await ask(port, 'POST', 'yield', { key }))).ok === true;

/**
 * Gets the port for the app that the user starts. Programs that only bring agents leave it one after the
 * other. False if the app runs there already.
 */
export async function takePort(server: Server, port: number, key: string): Promise<boolean> {
  let strange = 0;
  for (let round = 0; round < 50; round++) {
    if (await listen(server, port)) return true;
    if (await isOurs(port, key)) {
      if ((await askForPort(port, key).catch(() => null)) === false) return false;
    } else if (++strange > 3)
      throw new Error(`Another program uses port ${port}. Try npm start -- --port ${port + 1}.`);
    await pause(100);
  }
  throw new Error(`Port ${port} doesn’t get free. Try npm start -- --port ${port + 1}.`);
}

/** The program that has the port. */
class Other implements Way {
  private port: number;
  private key: string;
  private ended: () => void;

  constructor(port: number, key: string, ended: () => void) {
    this.port = port;
    this.key = key;
    this.ended = ended;
  }

  greet(who: string): () => void {
    const stay = new AbortController();
    const { port, key } = this;
    ask(port, 'POST', 'guest', { key, body: { who }, signal: stay.signal })
      .then(async (res) => {
        for await (const _ of res);
      })
      .catch(() => {})
      .finally(() => {
        if (!stay.signal.aborted) this.ended();
      });
    return () => stay.abort();
  }

  async call(wish: Wish, { progress, signal }: Watch = {}): Promise<Done> {
    const { port, key } = this;
    try {
      for await (const line of linesOf(
        await ask(port, 'POST', 'call', { key, body: wish, signal }),
      )) {
        if (line.error) throw new Error(line.error);
        if (line.percent === undefined) return line;
        progress?.(line.percent);
      }
    } catch (e) {
      signal?.throwIfAborted();
      if (!(e as NodeJS.ErrnoException).code) throw e;
    }
    throw new Error(
      'The connection to the slicer broke off. Look at the project before you go on.',
    );
  }
}

export interface Own {
  server: Server;
  agents: Agents;
}

export class Hub implements Way {
  private way: Promise<Way> | null = null;
  private own: Own | null = null;
  private who: string | null = null;
  private leave: (() => void) | null = null;
  /** The page that this program's agent has seen last. */
  private seen: string | undefined;
  private port: number;
  private key: string;
  private create: (hub: Hub) => Own;

  constructor(port: number, key: string, create: (hub: Hub) => Own) {
    this.port = port;
    this.key = key;
    this.create = create;
  }

  /** Where pages from this program are. */
  get address(): string {
    const { port } = (this.own?.server.address() ?? { port: this.port }) as AddressInfo;
    return `http://localhost:${port}`;
  }

  /** Gets the port, or finds out who has it. */
  ready(): Promise<Way> {
    this.way ??= this.search().then(
      (way) => {
        if (this.who) this.leave = way.greet(this.who);
        return way;
      },
      (e: Error) => {
        this.way = null;
        throw new Error(
          `Nothing may listen on this computer, which the slicer needs: ${e.message}`,
        );
      },
    );
    return this.way;
  }

  private async search(): Promise<Way> {
    for (let round = 0; round < 20; round++) {
      const own = this.create(this);
      if (await listen(own.server, this.port)) return this.keep(own);
      if (await isOurs(this.port, this.key))
        return new Other(this.port, this.key, () => this.again());
      // Whoever has it may be about to end.
      await pause(150);
    }
    // A stranger keeps it. Pages that this program opens know the way here all the same.
    const own = this.create(this);
    await listen(own.server, 0);
    return this.keep(own);
  }

  private keep(own: Own): Agents {
    this.own = own;
    return own.agents;
  }

  /** Not at once: the port may have been left to the app that the user is just starting. */
  private again(after = 300) {
    this.way = null;
    this.leave = null;
    setTimeout(() => this.ready().catch(() => {}), after + Math.random() * 100);
  }

  /** Leaves the port to another program, and passes calls on to it from then on. */
  giveWay(): boolean {
    const { own } = this;
    if (!own) return false;
    // Once the answer is out.
    setTimeout(() => {
      this.own = null;
      own.server.close();
      own.server.closeAllConnections();
      this.again(1500);
    }, 50);
    return true;
  }

  async call(wish: Wish, watch?: Watch): Promise<Done> {
    const way = await this.ready();
    const done = await way.call(this.seen ? { ...wish, knows: this.seen } : wish, watch);
    this.seen = done.page;
    return done;
  }

  greet(who: string): () => void {
    this.who = who;
    this.ready().then(
      (way) => {
        this.leave ??= way.greet(who);
      },
      // Whoever calls something hears about it.
      () => {},
    );
    return () => {
      this.who = null;
      this.leave?.();
      this.leave = null;
    };
  }
}
