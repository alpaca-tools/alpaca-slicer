/** Fetches the presets, those of most makers only when one of their printers is used. */
import type { Catalog, PresetBundle } from './catalog.ts';

export async function fetchJson<T>(path: string): Promise<T> {
  const r = await fetch(`${import.meta.env.BASE_URL}${path}`);
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

/** Makes sure that the catalog has all about these printers. Names that it doesn't know are no error. */
export async function bring(catalog: Catalog, ...printers: Array<string | undefined>) {
  const files = new Set(printers.flatMap((p) => catalog.lacks(p)));
  const bundles = await Promise.all(
    [...files].map(
      async (f) => [f, await fetchJson<Partial<PresetBundle>>(`presets/${f}.json`)] as const,
    ),
  ).catch(() => {
    throw new Error(
      'The settings for that printer could not be loaded. Check your connection and try again.',
    );
  });
  for (const [file, bundle] of bundles) catalog.add(file, bundle);
}
