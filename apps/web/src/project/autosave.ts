/** Keeps the project in this browser, so that closing the tab loses nothing. */
import type { Mesh } from '@alpaca/formats';
import { addMesh, getMesh } from './meshes.ts';
import { useApp } from './store.ts';
import type { Project } from './types.ts';

const PAUSE_MS = 1200;

let opened: Promise<IDBDatabase> | null = null;
const open = () => {
  opened ??= new Promise((ok, no) => {
    const r = indexedDB.open('alpaca-slicer', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('project');
      r.result.createObjectStore('meshes');
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  return opened;
};

const done = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((ok, no) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });

const meshIds = (p: Project) => new Set(p.items.flatMap((i) => i.parts.map((x) => x.mesh)));

export async function restore(): Promise<Project | null> {
  const db = await open();
  const tx = db.transaction(['project', 'meshes']);
  const project = (await done(tx.objectStore('project').get('current'))) as Project | undefined;
  if (!project?.items.length) return null;
  const store = tx.objectStore('meshes');
  const loaded = await Promise.all(
    [...meshIds(project)].map(async (id) => [id, (await done(store.get(id))) as Mesh] as const),
  );
  if (loaded.some(([, mesh]) => !mesh)) return null;
  for (const [id, mesh] of loaded) addMesh(mesh, id);
  return project;
}

async function save(project: Project) {
  const db = await open();
  const tx = db.transaction(['project', 'meshes'], 'readwrite');
  const store = tx.objectStore('meshes');
  const wanted = meshIds(project);
  const kept = new Set((await done(store.getAllKeys())) as string[]);
  for (const id of wanted) if (!kept.has(id)) store.put(getMesh(id), id);
  for (const id of kept) if (!wanted.has(id)) store.delete(id);
  tx.objectStore('project').put(project, 'current');
}

export function startAutosave() {
  let timer = 0;
  useApp.subscribe((s, before) => {
    if (s.project === before.project) return;
    clearTimeout(timer);
    // A full or blocked store only means that nothing is kept.
    timer = self.setTimeout(() => save(s.project).catch(console.warn), PAUSE_MS);
  });
}
