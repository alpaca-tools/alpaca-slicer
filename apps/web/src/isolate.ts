/**
 * The first visit runs without the service worker, so without threads. It is reloaded once as soon as
 * the worker can add the headers; later visits have them from the start.
 */
import { isLocal } from './local/client.ts';
import { inTab } from './storage.ts';

const KEY = 'alpaca-isolated';
const PATIENCE_MS = 8000;

/** Resolves when the page may start. Never, if it is about to reload. */
export async function isolate(): Promise<void> {
  // The server on this computer sends the headers itself, and a new password with each start.
  if (isLocal || !import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const worker = navigator.serviceWorker;
  const controlled = new Promise<boolean>((resolve) => {
    if (worker.controller) resolve(true);
    worker.addEventListener('controllerchange', () => resolve(true), { once: true });
    setTimeout(() => resolve(false), PATIENCE_MS);
  });
  try {
    await worker.register(`${import.meta.env.BASE_URL}sw.js`);
  } catch (e) {
    console.warn('Without the service worker the app is slower and needs a connection.', e);
    return;
  }
  if (crossOriginIsolated || inTab.getItem(KEY)) return;
  if (!(await controlled)) return;
  // Once only: a browser that stays unisolated must not reload forever.
  inTab.setItem(KEY, '1');
  location.reload();
  await new Promise(() => {});
}
