/** What the live engine gets to see of the project: like the job for Orca, but copies are named only once. */
import { type Mat4, multiply } from '@alpaca/formats';
import type { LiveJob, LiveObject } from '@alpaca/live';
import { itemBox, itemMatrix } from '../project/meshes.ts';
import type { Item, Project } from '../project/types.ts';
import type { Catalog } from '../settings/catalog.ts';
import { at, bool, num } from '../settings/values.ts';
import { heightsOn, plateConfig, printed } from './job.ts';
import type { Config, Schema } from './types.ts';

const tidy = (v: number) => Math.round(v * 1e6) / 1e6;

export function liveObject(item: Item, heights?: number[]): LiveObject {
  const { min, max } = itemBox(item);
  const x = (min[0] + max[0]) / 2;
  const y = (min[1] + max[1]) / 2;
  const m = itemMatrix(item);
  // The engine needs a solid part first: it stands for the object.
  const parts = [...item.parts].sort(
    (a, b) => Number(b.type === 'part') - Number(a.type === 'part'),
  );
  return {
    parts: parts.map((p) => {
      const matrix = multiply(m, p.matrix);
      matrix[12] -= x;
      matrix[13] -= y;
      return { type: p.type, mesh: p.mesh, matrix: matrix.map(tidy) as Mat4, config: p.settings };
    }),
    config: item.settings,
    ...(heights ? { heights } : {}),
    min: [tidy(min[0] - x), tidy(min[1] - y), tidy(min[2])],
    max: [tidy(max[0] - x), tidy(max[1] - y), tidy(max[2])],
    at: [[x, y]],
  };
}

export function liveJobFor(
  project: Project,
  plate: string,
  schema: Schema,
  catalog: Catalog,
): LiveJob {
  const objects = new Map<string, LiveObject>();
  const heights = heightsOn(project, plate, schema, catalog);
  for (const item of printed(project, plate)) {
    const { at, ...object } = liveObject(item, heights.get(item.id));
    const key = JSON.stringify(object);
    const same = objects.get(key);
    if (same) same.at.push(...at);
    else objects.set(key, { ...object, at });
  }
  return { config: plateConfig(project, plate, schema, catalog), objects: [...objects.values()] };
}

/** Names of what the live engine leaves to the exact one, for this plate. */
export function onlyExact(project: Project, plate: string, config: Config): string[] {
  const found = new Set<string>();
  for (const item of printed(project, plate)) {
    const parts = item.parts.filter((p) => p.type === 'part' || p.type === 'modifier');
    const own = { ...config, ...item.settings };
    if (bool(own.enable_support)) {
      if (!at(own.support_type)?.startsWith('normal')) found.add('supports');
      else if (item.parts.some((p) => p.paint?.support?.length)) found.add('painted supports');
    }
    if (num(own.raft_layers) > 0) found.add('the raft');
    for (const p of parts) {
      const c = { ...own, ...p.settings };
      if (at(c.sparse_infill_pattern) === 'lightning') found.add('lightning infill');
      const fuzzy = at(c.fuzzy_skin) ?? '';
      if (!/^(|none|disabled_fuzzy)$/.test(fuzzy)) found.add('fuzzy skin');
      else if (fuzzy === 'none' && p.paint?.fuzzy?.length) found.add('fuzzy skin');
      if (p.paint?.seam?.length) found.add('the painted seam');
      if (p.paint?.color?.length) found.add('painted colours');
    }
  }
  return [...found];
}
