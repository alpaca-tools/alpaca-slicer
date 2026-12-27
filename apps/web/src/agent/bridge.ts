/**
 * Lets Claude and other agents work in this page. On the user's computer runs a small program that
 * speaks MCP with them. This page keeps a request open to it, through which it hears what they want.
 * The website only does that once its user has connected it, and the browser asks them, too.
 */
import { isBehind, PORT, RENEW, SITE, VERSION } from '@alpaca/local/site';
import type { Answer, Call, Order } from '@alpaca/local/types';
import { execute } from '../commands/registry.ts';
import { isHeadless, isLocal, linesOf, proof } from '../local/client.ts';
import { app, notify, set, useApp } from '../project/store.ts';
import { inBrowser, inTab } from '../storage.ts';
import { agentCommand, describeCommands } from './describe.ts';
import { takePicture } from './picture.ts';
import { plateState, viewPlate } from './plate.ts';

const KEY = 'alpaca-agents';
const ID = 'alpaca-page';
/** So often it looks for the program, which may start later than the page. */
const LOOK_MS = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;

const program = `${isLocal ? '' : `http://127.0.0.1:${PORT}`}/api/agent/`;

const change = (more: Partial<ReturnType<typeof app>['agents']>) =>
  set((s) => ({ agents: { ...s.agents, ...more } }));

/** Without headers of its own on the website, so that the browser doesn't have to ask first. */
async function send(path: string, body: BodyInit, signal?: AbortSignal): Promise<Response> {
  const response = await fetch(program + path, { method: 'POST', body, signal, headers: proof });
  if (response.ok) return response;
  const { error } = await response.json().catch(() => ({ error: null }));
  throw Object.assign(new Error(error ?? `Error ${response.status}`), { code: response.status });
}

let me = '';
/** The same after a reload, so that agents go on where they were. */
function myName(anew = false): string {
  if (anew || !me) {
    me = (!anew && inTab.getItem(ID)) || Math.random().toString(36).slice(2).padEnd(12, '0');
    inTab.setItem(ID, me);
  }
  return me;
}

/** What only agents outside of the browser need: they see neither the page nor its list of tools. */
const extra = new Map(
  [describeCommands, takePicture, viewPlate, plateState].map((c) => [c.name, c]),
);

/** With these, agents look at the project first. */
const FIRST = new Set(['get_project', 'open_model']);

/**
 * The page is always the newest, but the program stays as it was added. An old one can't know that, so
 * the page has the agent tell its user.
 */
const news = (version: string) =>
  `The Alpaca Slicer program on this computer is version ${version}, and ${VERSION} is out, with fixes that may matter for security. It doesn’t update by itself. Tell the user once, and how: in the Claude app, download ${SITE}/alpaca-slicer.mcpb again and install it. In all other programs, run \`${RENEW}\` in a terminal. Then restart the program that you run in. It isn’t needed for what you do right now.`;

const running = new Map<string, AbortController>();

async function take({ id, name, input, outside }: Call) {
  const abort = new AbortController();
  running.set(id, abort);
  const tell = (answer: Answer) => send(`answer/${id}`, JSON.stringify(answer));
  const say = (answer: Answer) => tell(answer).catch(() => {});
  // At once, so that the program knows that this page isn't asleep. If it was until now, nobody waits
  // for this any more, and it must not happen after all.
  const late = await tell({ percent: 0 }).then(
    () => abort.signal.aborted,
    () => true,
  );
  if (late) return void running.delete(id);
  let last = 0;
  let onItsWay = false;
  const progress = useApp.subscribe(({ job, sending }) => {
    const now = sending ?? job;
    // Once it is sliced, the way to the printer begins at 0 again.
    if (!!sending !== onItsWay) last = 0;
    onItsWay = !!sending;
    if (!now || now.percent < last + 5) return;
    last = now.percent;
    say({ percent: last });
  });
  try {
    const def = extra.get(name) ?? agentCommand(name);
    if (!def)
      throw new Error(`There is no command ${name}. describe_commands without names lists them.`);
    if (def.effect === 'consequential' && !outside)
      throw new Error(`${name} reaches out of the slicer, so it has a tool of its own.`);
    change({ doing: def.title });
    const result = await execute(def, input, {
      byAgent: true,
      signal: abort.signal,
      save: async (file, bytes) => {
        const body = new Blob([bytes as Uint8Array<ArrayBuffer>]);
        const response = await send(`file/${id}?name=${encodeURIComponent(file)}`, body);
        return (await response.json()).path;
      },
    });
    const { behind } = app().agents;
    const done = result ?? { ok: true };
    const old = behind && FIRST.has(name);
    await say({ result: old ? { ...done, update: news(behind) } : done });
  } catch (e) {
    await say({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    progress();
    // Nobody else can reload it, and the next call may have more luck.
    if (isHeadless && app().failure) location.reload();
    running.delete(id);
    if (!running.size) change({ doing: null });
  }
}

/** The connection to the program, as long as there is one. */
let line: AbortController | null = null;
/** Other pages are enough, as long as nobody looks at this one. */
let enough = false;

function obey(order: Order) {
  if (order.version) change({ behind: isBehind(order.version) ? order.version : null });
  if (order.who) change({ who: order.who, here: !!order.here });
  if (order.stop) running.get(order.stop)?.abort();
  if (order.call) take(order.call);
  if (order.enough) {
    enough = true;
    line?.abort();
  }
}

/** Browsers that ask before a page may reach programs on the computer remember a no. */
async function refused(): Promise<boolean> {
  try {
    const name = 'loopback-network' as PermissionName;
    return (await navigator.permissions.query({ name })).state === 'denied';
  } catch {
    return false;
  }
}

/** Stays connected as long as it can. Returns whether it was. */
async function listen(): Promise<boolean> {
  let came = false;
  line = new AbortController();
  try {
    let response: Response;
    try {
      response = await send('page', JSON.stringify({ id: myName() }), line.signal);
    } catch (e) {
      // A copy of this tab has the same name.
      if ((e as { code?: number }).code !== 409) throw e;
      response = await send('page', JSON.stringify({ id: myName(true) }), line.signal);
    }
    came = true;
    change({ refused: false });
    for await (const order of linesOf(response)) obey(order);
  } catch {
    // The program isn't there, or it has just ended.
  } finally {
    line = null;
    for (const abort of running.values()) abort.abort();
    change({ who: [], here: false, behind: null, refused: !came && !isLocal && (await refused()) });
  }
  return came;
}

let wake = () => {};
const rest = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });

let looking = false;
async function keepLooking() {
  if (looking) return wake();
  looking = true;
  let pause = 250;
  while (app().agents.wanted) {
    pause = (await listen()) ? 250 : Math.min(pause * 2, LOOK_MS);
    if (app().agents.wanted) await rest(enough && document.hidden ? DAY_MS : pause);
    enough = false;
  }
  looking = false;
}

/** In a frame of another website, nobody would know what they connect, or that they do. */
const framed = () => window !== window.top;

/** The user wants agents to work here, from now on. */
export function connectAgents() {
  if (framed())
    return notify('Open the slicer in a tab of its own to connect it.', { error: true });
  inBrowser.setItem(KEY, 'on');
  change({ wanted: true });
  keepLooking();
}

export function disconnectAgents() {
  inBrowser.removeItem(KEY);
  change({ wanted: false });
  line?.abort();
  wake();
}

/** The user wants them in this page, and not in the other one. */
export const workHere = () => send('choose', JSON.stringify({ id: myName() })).then(() => {});

/** Connects a page that agents may work in without another question. */
export function startBridge() {
  if (framed()) return;
  // The program opens the website with this, if agents worked there the last time.
  const called = location.hash === '#agents';
  if (called) history.replaceState(null, '', location.pathname + location.search);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !app().agents.wanted) return;
    if (line) send('look', JSON.stringify({ id: myName() })).catch(() => {});
    else wake();
  });
  if (isLocal || called || inBrowser.getItem(KEY)) {
    change({ wanted: true });
    keepLooking();
  }
}
