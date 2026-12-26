/** Keeps up to date what the app knows of the printers. */
import type { Status } from '@alpaca/local/types';
import { app, notify, set } from '../project/store.ts';
import { getSetup, getStatus, isLocal } from './client.ts';

/** Finds out what there is. Nothing to do on the website. */
export async function connect(): Promise<void> {
  if (!isLocal) return;
  const setup = await getSetup().catch((e: Error) => {
    notify(e.message, { error: true });
    return { studio: false, printers: [] };
  });
  set({ local: { ...setup, states: {} } });
  // Now, so that there is something to show when a menu opens.
  lookAtAll();
}

/** For so long an answer is good enough. */
const FRESH_MS = 15_000;
const asked = new Map<string, { at: number; answer: Promise<Status> }>();

/** How a printer is. That takes it a second or two, and fails when it is off. */
export function look(printer: string, now = false): Promise<Status> {
  const last = asked.get(printer);
  if (last && !now && Date.now() - last.at < FRESH_MS) return last.answer;
  const remember = (state: Status | string) =>
    set(({ local }) => ({
      local: local && { ...local, states: { ...local.states, [printer]: state } },
    }));
  const answer = getStatus(printer);
  asked.set(printer, { at: Date.now(), answer });
  answer.then(remember, (e: Error) => remember(e.message));
  return answer;
}

export const lookAtAll = () =>
  Promise.allSettled((app().local?.printers ?? []).map((p) => look(p.name)));
