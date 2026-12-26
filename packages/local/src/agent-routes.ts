/**
 * Where pages wait for what agents want, and where other programs of this kind hand their calls in.
 *
 *   - The page that this program serves proves itself with its password.
 *   - The website may come as well, once its user has connected it. The browser says for sure that it is
 *     the website, and asks the user first. It gets nothing but this: no printers and no Bambu Studio.
 *   - Programs of the same user know a key that is in the user's home folder.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Agents } from './agents.ts';
import { derive } from './home.ts';
import { bodyOf, FRESH, HEADERS, same, sendJson, startLines } from './http.ts';
import { Refusal } from './refusal.ts';
import type { Answer } from './types.ts';

export interface Doors {
  agents: Agents;
  /** The page's password. */
  token: string;
  key: string;
  /** Where the website is. */
  site: string;
  /** Another program wants to take this one's place. False if this one stays. */
  giveWay(): boolean;
}

/** What a page says without a file. A picture is the largest. */
const LARGEST_ANSWER = 32 * 1024 * 1024;
const NAME = /^[\w-]{8,64}$/;

export const programKey = (key: string) => derive(key, 'program');
/** Shows that whoever has the port knows the key, before it gets to see anything. */
export const proof = (key: string, question: string) => derive(key, `hello ${question}`);

async function objectOf(req: IncomingMessage, largest?: number): Promise<Record<string, unknown>> {
  try {
    const value = JSON.parse((await bodyOf(req, largest ?? 1_000_000)).toString());
    if (value && typeof value === 'object') return value;
  } catch (e) {
    if (e instanceof Refusal) throw e;
  }
  throw new Refusal(400, 'That is not what was expected.');
}

export async function agentRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  { agents, token, key, site, giveWay }: Doors,
): Promise<void> {
  const { origin } = req.headers;
  const from = req.headers['sec-fetch-site'];
  const website = origin === site;
  if (website) {
    res.setHeader('Access-Control-Allow-Origin', site);
    res.setHeader('Vary', 'Origin');
  }
  if (website && req.method === 'OPTIONS') {
    res.writeHead(204, {
      ...HEADERS,
      'Access-Control-Allow-Methods': 'GET, POST',
      'Access-Control-Allow-Headers': 'content-type',
      'Access-Control-Allow-Private-Network': 'true',
      'Access-Control-Max-Age': '600',
    });
    res.end();
    return;
  }
  const athome =
    (origin === undefined || origin === url.origin) &&
    (from === undefined || from === 'same-origin');
  const page = website || (athome && same(req.headers['x-alpaca-token'], token));
  const program = athome && same(req.headers['x-alpaca-key'], programKey(key));
  const need = (ok: boolean) => {
    if (!ok) throw new Refusal(403, 'Only the slicer may do that. Reload its page.');
  };

  const [what, id = '', ...rest] = url.pathname.split('/').slice(3).map(decodeURIComponent);
  switch (`${req.method} ${what}`) {
    case 'POST page': {
      need(page);
      const { id: name } = await objectOf(req);
      if (typeof name !== 'string' || !NAME.test(name)) throw new Refusal(400, 'Who is this?');
      const early: unknown[] = [];
      let tell: (order: unknown) => void = (order) => early.push(order);
      const leave = agents.join({
        id: name,
        address: url.origin,
        site: website,
        tell: (order) => tell(order),
      });
      res.on('close', leave);
      tell = startLines(res);
      for (const order of early) tell(order);
      return;
    }
    case 'POST look':
    case 'POST choose': {
      need(page);
      const { id: name } = await objectOf(req);
      agents[what as 'look' | 'choose'](String(name));
      return sendJson(res, { ok: true });
    }
    case 'POST answer':
      need(page);
      agents.answer(id, (await objectOf(req, LARGEST_ANSWER)) as unknown as Answer);
      return sendJson(res, { ok: true });
    case 'POST file': {
      need(page);
      const bytes = await bodyOf(req);
      const path = await agents.save(id, url.searchParams.get('name') ?? '', bytes);
      return sendJson(res, { path });
    }
    case 'GET model': {
      // Its name is a password of its own, so that the page can fetch it like any other model.
      need(website || athome);
      const bytes = await agents.model(id);
      res.writeHead(200, {
        ...HEADERS,
        ...FRESH,
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment',
        'Content-Length': bytes.length,
      });
      res.end(bytes);
      return;
    }
    case 'GET hello': {
      need(athome);
      if (!NAME.test(id) || rest.length) throw new Refusal(400, 'Who is this?');
      return sendJson(res, { proof: proof(key, id) });
    }
    case 'POST guest': {
      need(program);
      const { who } = await objectOf(req);
      const leave = agents.greet(String(who).slice(0, 40));
      res.on('close', leave);
      startLines(res)({});
      return;
    }
    case 'POST call': {
      need(program);
      const { name, input, outside, local, knows } = await objectOf(req);
      const gone = new AbortController();
      res.on('close', () => gone.abort());
      const line = startLines(res);
      await agents
        .call(
          {
            name: String(name),
            input: (input ?? {}) as Record<string, unknown>,
            outside: outside === true,
            local: local === true,
            ...(typeof knows === 'string' ? { knows } : {}),
          },
          { progress: (percent) => line({ percent }), signal: gone.signal },
        )
        .then(line, (e: Error) => line({ error: e.message }));
      res.end();
      return;
    }
    case 'POST yield':
      need(program);
      return sendJson(res, { ok: giveWay() });
  }
  throw new Refusal(404, 'There is nothing here.');
}
