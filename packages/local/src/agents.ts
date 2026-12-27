/**
 * Brings agents and pages together. An agent, like Claude, wants a command to be run; the page that the
 * user has open runs it, so the user sees every step. Each page keeps a request open, through which it
 * gets told what to do, and answers with requests of its own.
 */
import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import { folderAt, modelAt, readModel, writeNew } from './files.ts';
import { Refusal } from './refusal.ts';
import { VERSION } from './site.ts';
import type { Answer, Call, Order } from './types.ts';

/** After a rest this long, agents go to the page that the user looked at last. */
const REST_MS = 3 * 60_000;
/** A page may be about to come back, after a reload. */
const RETURN_MS = 3000;
const START_MS = 45_000;
/** A page says at once that it has got a call. One that doesn't is asleep. */
const ASLEEP_MS = 12_000;
/** Browsers keep six lines open to a program, and the pages need some to load. */
const MOST = 4;

export interface Page {
  id: string;
  /** Under which address it reaches this program. */
  address: string;
  /** It is the website, and not served by this program. */
  site: boolean;
  tell(order: Order): void;
}

export interface Watch {
  progress?(percent: number): void;
  signal?: AbortSignal;
}

export interface Wish extends Pick<Call, 'name' | 'outside'> {
  /** A model has a `path` here, and what gets saved a `folder`. Pages know neither. */
  input: Record<string, unknown>;
  /** Only the page that this program serves can do it. */
  local?: boolean;
  /** The page that the agent has seen. In another one is another project, so there it has to look first. */
  knows?: string;
}

export interface Done {
  result: unknown;
  /** Where it was done. */
  page: string;
  /** There was no page, so one was opened for this. */
  opened?: boolean;
}

/** How agents reach a page: from here, or through another program that has the port. */
export interface Way {
  call(wish: Wish, watch?: Watch): Promise<Done>;
  /** Tells pages that someone is there, until what it returns is called. */
  greet(who: string): () => void;
}

export interface Surroundings {
  /** Opens a page in the browser. When that says something, it is why there won't be one. */
  show(): Promise<string> | undefined;
  /** Pages open where the user doesn't see them. */
  headless?: boolean;
  /** For so long a page that is already open may take to find this program. */
  patience?(): number;
  /** A page has come. */
  joined?(page: Page): void;
  /** The page that was opened hasn't come. */
  missed?(): void;
}

/** What went wrong, for an agent whose user has the page before them, or doesn't. */
const WORDS = {
  seen: {
    left: 'The page was closed or reloaded meanwhile. Look at the project before you go on.',
    another:
      'The tab you worked in was closed, or the user has moved on to another one. That one has a project of its own: look at it with get_project, then go on.',
    asleep:
      'The slicer’s tab doesn’t answer. The browser may have put it to sleep. Ask the user to look at it, then try again.',
    missing:
      'The slicer was opened in the user’s browser, but it doesn’t answer. If the browser asks whether the page may reach apps on this device, the user has to allow it. Then try again. On a computer without a screen, this program needs --headless.',
  },
  unseen: {
    left: 'The slicer has ended meanwhile, and its project with it. The next call starts a new one with an empty plate.',
    another:
      'The slicer had ended, and its project is gone. A new one is there, with an empty plate: look at it with get_project, then open the model again.',
    asleep: 'The slicer doesn’t answer. Try again in a moment.',
    missing: 'The slicer was started, but it doesn’t answer. Try again.',
  },
};

interface Job extends Watch {
  name: string;
  page: Page;
  folder: unknown;
  awake(): void;
  done(answer: Answer): void;
}

export class Agents implements Way {
  /** The one that the user looked at last is the last. */
  private pages = new Map<string, Page>();
  /** The one they work in. */
  private chosen: Page | null = null;
  private lastCall = 0;
  private jobs = new Map<string, Job>();
  private guests = new Set<{ who: string }>();
  /** Models that a page may fetch, each under a name that nobody can guess. */
  private models = new Map<string, string>();
  private waiting = new Set<() => void>();
  /** Since then, a page may be on its way back. */
  private lost: number;
  private opening: Promise<boolean> | null = null;
  private world: Surroundings;
  private words: (typeof WORDS)['seen'];

  constructor(world: Surroundings) {
    this.world = world;
    this.words = world.headless ? WORDS.unseen : WORDS.seen;
    // Where nobody sees them, there are only pages that this has opened itself.
    this.lost = world.headless ? 0 : Date.now();
  }

  /** A page has come. Returns what to do when it goes. */
  join(page: Page): () => void {
    if (this.pages.has(page.id)) throw new Refusal(409, 'There is a page with this name already.');
    this.pages.set(page.id, page);
    page.tell({ version: VERSION });
    // The same one again, after a reload.
    if (!this.chosen || this.chosen.id === page.id) this.chosen = page;
    if (this.pages.size > MOST)
      [...this.pages.values()].find((p) => p !== this.chosen)?.tell({ enough: true });
    this.tellAll();
    this.world.joined?.(page);
    for (const go of this.waiting) go();
    return () => {
      this.pages.delete(page.id);
      this.lost = Date.now();
      for (const job of this.jobs.values())
        if (job.page === page) job.done({ error: this.words.left });
      setTimeout(() => this.settle(), RETURN_MS).unref();
    };
  }

  /** When the page they worked in is gone, the one that the user looked at last takes its place. */
  private settle(anew = false) {
    const { chosen } = this;
    const there = chosen && this.pages.get(chosen.id) === chosen;
    if (!there || anew) this.chosen = [...this.pages.values()].at(-1) ?? null;
    if (this.chosen !== chosen) this.tellAll();
  }

  /** The user looks at a page. */
  look(id: string) {
    const page = this.pages.get(id);
    if (!page) throw new Refusal(404, 'This page isn’t connected.');
    this.pages.delete(id);
    this.pages.set(id, page);
  }

  /** The user wants agents to work in this page from now on. */
  choose(id: string) {
    this.look(id);
    this.lastCall = Date.now();
    this.settle(true);
  }

  greet(who: string): () => void {
    const guest = { who };
    this.guests.add(guest);
    this.tellAll();
    return () => {
      this.guests.delete(guest);
      this.tellAll();
    };
  }

  private tellAll() {
    const who = [...new Set([...this.guests].map((g) => g.who))];
    for (const page of this.pages.values()) page.tell({ who, here: page === this.chosen });
  }

  /** Whether there is a page, or one comes within that time. Any, or a certain one. */
  private arrival(
    ms: number,
    signal?: AbortSignal,
    there = () => this.pages.size > 0,
  ): Promise<boolean> {
    if (there()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const end = (came: boolean) => {
        clearTimeout(timer);
        this.waiting.delete(here);
        signal?.removeEventListener('abort', gone);
        resolve(came);
      };
      const here = () => there() && end(true);
      const gone = () => end(false);
      const timer = setTimeout(gone, ms);
      this.waiting.add(here);
      signal?.addEventListener('abort', gone, { once: true });
    });
  }

  private async open(): Promise<boolean> {
    const given = new AbortController();
    const why = this.world.show();
    const came = await Promise.race([
      this.arrival(START_MS, given.signal),
      ...(why ? [why.then((text) => Promise.reject(new Error(text)))] : []),
    ]).finally(() => given.abort());
    if (!came) this.world.missed?.();
    return came;
  }

  /** The page to work in, and whether it had to be opened. */
  private async page(signal?: AbortSignal): Promise<{ page: Page; opened: boolean }> {
    const back = () => this.lost + RETURN_MS - Date.now();
    const { chosen } = this;
    // When it is being reloaded, another one that is open is no substitute.
    if (chosen) await this.arrival(back(), signal, () => this.pages.has(chosen.id));
    const there = await this.arrival(Math.max(back(), this.world.patience?.() ?? 0), signal);
    signal?.throwIfAborted();
    if (!there) {
      // One for all who ask meanwhile.
      this.opening ??= this.open().finally(() => {
        this.opening = null;
      });
      if (!(await this.opening)) throw new Error(this.words.missing);
      signal?.throwIfAborted();
    }
    this.settle(Date.now() - this.lastCall > REST_MS);
    if (!this.chosen) throw new Error('The slicer was closed. Try again.');
    return { page: this.chosen, opened: !there };
  }

  async call(
    { name, input: { path, folder, ...input }, outside, local, knows }: Wish,
    { progress, signal }: Watch = {},
  ): Promise<Done> {
    // Before a page opens for nothing.
    const model = path === undefined ? null : await modelAt(path);
    if (folder !== undefined) await folderAt(folder);
    const { page, opened } = await this.page(signal);
    // A page that was just opened for the user says so itself. Where nobody sees it, only this does.
    const strange = knows && knows !== page.id && (!opened || this.world.headless);
    if (strange && name !== 'get_project') throw new Error(this.words.another);
    if (local && page.site)
      throw new Error(
        `The user works on the website, which can’t reach printers. Only the slicer at ${page.address.replace('127.0.0.1', 'localhost')} can: ask them to open it and to choose “Work in this tab” in the menu at the top right. The project doesn’t come along, so save it with save_file (“project”) before, and open it there. open_in_bambu_studio works from here, too.`,
      );
    this.lastCall = Date.now();
    const id = randomBytes(12).toString('base64url');
    if (model) {
      this.models.set(id, model);
      input.url = `${page.address}/api/agent/model/${id}/${encodeURIComponent(basename(model))}`;
    }
    try {
      const result = await new Promise((resolve, reject) => {
        const stop = (why: string) => () => {
          page.tell({ stop: id });
          reject(new Error(why));
        };
        const cancelled = stop('Cancelled');
        const asleep = setTimeout(stop(this.words.asleep), ASLEEP_MS);
        signal?.addEventListener('abort', cancelled, { once: true });
        this.jobs.set(id, {
          name,
          page,
          folder,
          progress,
          awake: () => clearTimeout(asleep),
          done: (answer) => {
            clearTimeout(asleep);
            signal?.removeEventListener('abort', cancelled);
            if ('error' in answer) reject(new Error(answer.error));
            else if ('result' in answer) resolve(answer.result);
          },
        });
        page.tell({ call: { id, name, input, ...(outside ? { outside } : {}) } });
      });
      return { result, page: page.id, ...(opened ? { opened } : {}) };
    } finally {
      this.jobs.delete(id);
      this.models.delete(id);
      this.lastCall = Date.now();
    }
  }

  /** Whether a page is busy with this for an agent. */
  isRunning(name: string): boolean {
    return [...this.jobs.values()].some((job) => job.name === name);
  }

  private job(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw new Refusal(410, 'Nobody waits for this any more.');
    job.awake();
    return job;
  }

  answer(id: string, answer: Answer) {
    const job = this.job(id);
    if ('percent' in answer) job.progress?.(answer.percent);
    else job.done(answer);
  }

  /** A file that the page made for a call. Returns where it is. */
  async save(id: string, name: string, bytes: Uint8Array): Promise<string> {
    return writeNew(await folderAt(this.job(id).folder), name, bytes);
  }

  model(id: string): Promise<Buffer> {
    const path = this.models.get(id);
    if (!path) throw new Refusal(404, 'There is no such model.');
    return readModel(path);
  }
}
