/** Objects as three.js draws them; shared by the main view and the pictures for the printer. */
import type { PaintLayer } from '@alpaca/formats';
import * as THREE from 'three';
import { endsOn } from '../engine/layers.ts';
import type { Schema } from '../engine/types.ts';
import { eventsOn, heeded } from '../project/events.ts';
import { slotOf } from '../project/filaments.ts';
import { getMesh, partOnPlate } from '../project/meshes.ts';
import type { Item, Part, Project } from '../project/types.ts';
import type { Catalog } from '../settings/catalog.ts';
import { configOf } from '../settings/edit.ts';
import { MARKS } from './material.ts';

export * from './material.ts';

const geometries = new Map<string, THREE.BufferGeometry>();
export function geometryOf(mesh: string): THREE.BufferGeometry {
  let g = geometries.get(mesh);
  if (!g) {
    const { positions, indices } = getMesh(mesh);
    g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setIndex(new THREE.BufferAttribute(indices, 1));
    geometries.set(mesh, g);
  }
  return g;
}

/** While marks are painted, objects are grey, so that every mark stands out. */
export const BARE = '#c3c6d2';

export const colorOf = (project: Project, item: Item, part: Part): string =>
  (project.filaments[slotOf(item, part)] ?? project.filaments[0])?.color ?? '#9e9e9e';

/**
 * Where a plate goes on with other filaments: heights with their colours, to put after the colour of a
 * part, like `|10.2|#ffffff`.
 */
export function bandsOf(project: Project, plate: string, schema: Schema, catalog: Catalog): string {
  const events = eventsOn(project, plate);
  if (!events.length) return '';
  const items = project.items.filter((i) => i.plate === plate && i.printable);
  // The engine knows an event by the top of the layer that it comes before.
  const ends = endsOn(project, plate, schema, catalog);
  const bottom = (top: number) => ends.findLast((z) => z < top - 1e-4) ?? 0;
  return heeded(events, items, configOf(schema, catalog, project))
    .filter((e) => e.type === 'tool_change')
    .map((e) => `|${bottom(e.z)}|${project.filaments[(e.extruder ?? 1) - 1]?.color ?? '#9e9e9e'}`)
    .join('');
}

/** The colour for each state of a layer of paint. */
export const inksOf =
  (project: Project, layer: PaintLayer) =>
  (state: number): string =>
    (layer === 'color' ? project.filaments[state - 1]?.color : MARKS[state - 1]) ?? '#9e9e9e';

export const partMatrix = (item: Item, part: Part): THREE.Matrix4 =>
  new THREE.Matrix4().fromArray(partOnPlate(item, part));
