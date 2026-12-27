/** Keeps a result for the shown plate: as soon as the project rests for a moment, it is sliced again. */
import { app, notify, type PlateResult, set, useApp } from '../project/store.ts';
import { Cancelled, SliceError, sliceJob, startEngine } from './client.ts';
import { jobFor, jobKey, printed } from './job.ts';
import { learn } from './result.ts';
import { towerFor } from './tower.ts';

/** How long the project has to rest before the exact engine starts. */
const PAUSE_MS = 700;

interface Run {
  plate: string;
  key: string;
  abort: AbortController;
  done: Promise<PlateResult>;
  /** So many wait for it. Nobody does when it only keeps the shown plate up to date. */
  wanted: number;
}

/** The engine does one at a time. */
let running: Run | null = null;
let timer = 0;

const store = (plate: string, result: PlateResult) =>
  set((s) => ({ results: { ...s.results, [plate]: result } }));

/** One that was called off may take a moment to end, but its answer is of no use any more. */
const current = () => (running?.abort.signal.aborted ? null : running);

/** Someone waits for it, and it is still what the project says. So it doesn't give way to another plate. */
const needed = (run: Run) => run.wanted > 0 && run.key === jobKey(app().project, run.plate);

/** Stops slicing that nobody waits for. */
export function cancelSlice() {
  clearTimeout(timer);
  const run = current();
  if (!run?.wanted) run?.abort.abort();
}

/** Until something has ended in some way, or whoever waits for it is called off. */
const until = (work: Promise<unknown>, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const go = () => resolve();
    signal?.addEventListener('abort', go, { once: true });
    work.then(go, go);
  });

/** Its result, or null when it was dropped because the project has changed. */
async function resultOf(run: Run, signal?: AbortSignal): Promise<PlateResult | null> {
  run.wanted++;
  await until(run.done, signal);
  run.wanted--;
  if (signal?.aborted) {
    // Nobody is left who wants it, unless it is about the plate that is kept up to date anyway.
    const { autoSlice, plate } = app();
    if (!run.wanted && !(autoSlice && run.plate === plate)) run.abort.abort();
    throw new Cancelled();
  }
  return run.done.catch((e: unknown) => {
    if (e instanceof Cancelled) return null;
    throw e;
  });
}

/**
 * Slices a plate, or returns the result it already has. Several can be asked for at once. When the
 * project changes meanwhile, it starts over, so what comes back is about the project as it is then.
 */
export async function slicePlate(plate: string, signal?: AbortSignal): Promise<PlateResult> {
  for (;;) {
    if (signal?.aborted) throw new Cancelled();
    const { project, results, schema, catalog, failure } = app();
    if (!schema || !catalog) throw new Error(failure ?? 'The app is still loading.');
    if (!printed(project, plate).length)
      throw new Error('There is nothing to print on this plate. Open a model first.');
    const key = jobKey(project, plate);
    const old = results[plate];
    if (old?.key === key && (old.exact || old.error)) return old;
    const run = current();
    const same = run?.plate === plate && run.key === key;
    if (run && !same && needed(run)) {
      await until(run.done, signal);
      continue;
    }
    const result = await resultOf(run && same ? run : start(plate), signal);
    if (result) return result;
    await until(new Promise((resolve) => setTimeout(resolve, PAUSE_MS)), signal);
  }
}

/** Takes the place of what is running. */
function start(plate: string): Run {
  clearTimeout(timer);
  running?.abort.abort();
  const { project, schema, catalog } = app();
  const key = jobKey(project, plate);
  const abort = new AbortController();
  const job = jobFor(project, plate, schema!, catalog!);
  set({ job: { plate, percent: 0, message: '' } });
  const done = towerFor(project, plate, schema!, catalog!)
    .then((tower) => {
      if (abort.signal.aborted) throw new Cancelled();
      if (tower) {
        job.config.wipe_tower_x = [String(tower.position[0])];
        job.config.wipe_tower_y = [String(tower.position[1])];
      }
      return sliceJob(job, abort.signal, (percent, message) => {
        if (!abort.signal.aborted) set({ job: { plate, percent, message } });
      });
    })
    .then(
      (exact): PlateResult => ({ key, exact, error: null }),
      (e: unknown): PlateResult => {
        if (e instanceof Cancelled || abort.signal.aborted) throw new Cancelled();
        const message = e instanceof Error ? e.message : String(e);
        const report = e instanceof SliceError ? e.report : null;
        return { key, exact: null, error: { message, report } };
      },
    )
    .then((result) => {
      const live = app().live[plate];
      if (result.exact && live?.counted === key)
        learn(live, result.exact, job.config, project.printer.preset, plate);
      store(plate, result);
      return result;
    })
    .finally(() => {
      if (running !== run) return;
      running = null;
      set({ job: null });
      // The shown plate may have had to wait for another one.
      schedule();
    });
  const run: Run = { plate, key, abort, done, wanted: 0 };
  running = run;
  return run;
}

let measuring = 0;
/** Keeps the tower that is shown up to date. Soon, but not on every step of a drag. */
function measureTower() {
  clearTimeout(measuring);
  measuring = self.setTimeout(async () => {
    const { project, plate, schema, catalog, engine } = app();
    if (!schema || !catalog || engine !== 'ready') return;
    const tower = printed(project, plate).length
      ? await towerFor(project, plate, schema, catalog).catch(() => null)
      : null;
    const s = app();
    if (s.project === project && s.towers[plate] !== tower)
      set({ towers: { ...s.towers, [plate]: tower } });
  }, 80);
}

function schedule() {
  clearTimeout(timer);
  measureTower();
  const { project, plate, autoSlice, ready, engine } = app();
  if (!ready || !autoSlice || engine !== 'ready') return;
  const key = jobKey(project, plate);
  const run = current();
  if (run && (run.plate !== plate || run.key !== key)) {
    // When that is done, this comes back.
    if (needed(run)) return;
    run.abort.abort();
  }
  if (!printed(project, plate).length || app().results[plate]?.key === key) return;
  timer = self.setTimeout(() => {
    if (!current()) start(plate).done.catch(() => {});
  }, PAUSE_MS);
}

export function startSlicing() {
  startEngine().then(
    () => {
      set({ engine: 'ready' });
      schedule();
    },
    (e: Error) => {
      set({ engine: 'failed' });
      notify(e.message, { error: true });
    },
  );
  useApp.subscribe((s, before) => {
    if (
      s.project !== before.project ||
      s.plate !== before.plate ||
      s.autoSlice !== before.autoSlice ||
      s.ready !== before.ready
    )
      schedule();
  });
}
