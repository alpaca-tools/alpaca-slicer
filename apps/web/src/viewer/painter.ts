/** Painting with the pointer: strokes, and fills that show beforehand what a click would do. */
import type { PaintLayer } from '@alpaca/formats';
import * as THREE from 'three';
import { selectObjects } from '../commands/objects.ts';
import { keepPaint } from '../commands/paint.ts';
import { act } from '../commands/registry.ts';
import {
  Canvas,
  type Dab,
  paintAround,
  paintFacets,
  repaint,
  stateAt,
  surfaceAround,
  whole,
} from '../paint/brush.ts';
import { type Coat, coatOf, codesOf } from '../paint/coat.ts';
import { ball, between, disc } from '../paint/regions.ts';
import { slotOf } from '../project/filaments.ts';
import { getMesh, partOnPlate } from '../project/meshes.ts';
import { app, type Paint } from '../project/store.ts';
import type { Item, Part } from '../project/types.ts';
import { layersOf, wholeLayers } from '../settings/heights.ts';
import type { PartView } from './part.ts';

export interface Hit {
  item: string;
  part: string;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  facet: number;
}

interface At {
  clientX: number;
  clientY: number;
}

interface Host {
  camera: THREE.Camera;
  hit(e: At): Hit | null;
  partView(item: string, part: string): PartView | undefined;
  /** How many millimetres a pixel is at this distance from the camera. */
  pixel(distance: number): number;
  invalidate(): void;
}

/** Paint on a part that is not in the project yet. */
interface Wet {
  item: Item;
  part: Part;
  canvas: Canvas;
  dry: Coat;
  coat: Coat;
}

/** Brushes that follow the pointer; the others fill something at once. */
export const isBrush = (kind: Paint['brush']) => kind === 'circle' || kind === 'sphere';

/** Edges of the paint are finer with a small brush. */
const fineFor = (radius: number) => Math.min(0.25, Math.max(0.06, radius / 12));

/** What takes longer than so many milliseconds is only shown once the pointer rests, or not at all. */
const PATIENCE = 24;
const TOO_LONG = 250;

const findPart = (hit: Hit) => {
  const item = app().project.items.find((i) => i.id === hit.item);
  const part = item?.parts.find((p) => p.id === hit.part);
  return item && part && { item, part };
};

export class Painter {
  /** The outline of the brush. */
  readonly object = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, side: THREE.DoubleSide }),
  );
  private host: Host;
  private wet = new Map<string, Wet>();
  private stroke: { item: string; erase: boolean; last: (Hit & At) | null } | null = null;
  /** What is filled beforehand, how long that took, and what waits for the pointer to rest. */
  private plan = { brush: '', key: '', took: 0 };
  private later = 0;

  constructor(host: Host) {
    this.host = host;
    this.object.renderOrder = 5;
    this.object.visible = false;
  }

  /** What is on a part now, with the paint that is still wet. */
  coatOf(part: Part, layer: PaintLayer): Coat {
    const wet = this.wet.get(part.id);
    return wet?.part === part ? wet.coat : coatOf(part.paint[layer]);
  }

  private take(hit: Hit): Wet | null {
    const now = findPart(hit);
    if (!now) return null;
    const known = this.wet.get(hit.part);
    if (known && known.part === now.part && known.item === now.item) return known;
    const dry = coatOf(now.part.paint[app().paint.layer]);
    const canvas = canvasOf(now.item, now.part);
    const wet = { ...now, canvas, dry, coat: dry };
    this.wet.set(hit.part, wet);
    return wet;
  }

  private show(wet: Wet, coat: Coat) {
    wet.coat = coat;
    this.host.partView(wet.item.id, wet.part.id)?.paint(coat);
  }

  /** Painting with the object's own colour takes the paint off. */
  private state({ item, part }: Wet, erase: boolean): number {
    const { layer, state } = app().paint;
    return erase || (layer === 'color' && state === slotOf(item, part) + 1) ? 0 : state;
  }

  // ---- strokes ----

  /** Returns false when there is nothing to paint on. */
  down(e: PointerEvent): boolean {
    const hit = this.host.hit(e);
    if (!hit) return false;
    if (app().selection.join() !== hit.item) act(selectObjects({ objects: [hit.item] }));
    if (isBrush(app().paint.brush)) {
      this.stroke = { item: hit.item, erase: e.shiftKey, last: null };
      this.dab(e);
    } else {
      this.dry();
      this.fill(hit, e.shiftKey);
      this.keep();
    }
    return true;
  }

  move(e: PointerEvent) {
    if (this.stroke) {
      const steps = e.getCoalescedEvents?.() ?? [];
      for (const step of steps.length ? steps : [e]) this.dab(step);
    }
    this.hover(e);
  }

  up(e: PointerEvent) {
    if (this.stroke) this.keep();
    this.stroke = null;
    if (e.pointerType === 'touch') this.object.visible = false;
  }

  cancel() {
    this.stroke = null;
    this.dry();
    this.object.visible = false;
  }

  /** Makes the wet paint a part of the project. */
  private keep() {
    const { layer } = app().paint;
    const fresh = [...this.wet.values()].filter((w) => w.coat !== w.dry);
    this.wet.clear();
    this.plan.key = '';
    if (fresh.length)
      keepPaint(fresh[0].item.id, new Map(fresh.map((w) => [w.part.id, codesOf(w.coat)])), layer);
  }

  /** Forgets the wet paint. */
  private dry() {
    clearTimeout(this.later);
    const { items } = app().project;
    // What was changed in the meantime is already shown as it is now.
    for (const wet of this.wet.values())
      if (wet.coat !== wet.dry && items.includes(wet.item)) this.show(wet, wet.dry);
    this.wet.clear();
    this.plan.key = '';
  }

  private dab(e: At) {
    const s = this.stroke!;
    const { radius } = app().paint;
    const hit = this.host.hit(e);
    if (hit?.item !== s.item) {
      s.last = null;
      return;
    }
    const { last } = s;
    if (last) {
      const far = last.point.distanceTo(hit.point);
      if (last.part === hit.part && far < radius * 0.12) return;
      // A fast stroke is followed along the pointer's way, over whatever lies there.
      const steps = Math.min(24, Math.ceil(far / radius));
      for (let i = 1; i < steps; i++) {
        const at = {
          clientX: last.clientX + ((e.clientX - last.clientX) * i) / steps,
          clientY: last.clientY + ((e.clientY - last.clientY) * i) / steps,
        };
        const on = this.host.hit(at);
        if (on?.item === s.item) this.put(on, at);
      }
    }
    this.put(hit, e);
  }

  private put(hit: Hit, e: At) {
    const s = this.stroke!;
    const { brush, radius } = app().paint;
    const wet = this.take(hit);
    if (!wet) return;
    const last = s.last?.part === hit.part ? s.last : null;
    const to = hit.point.toArray();
    const from = last ? last.point.toArray() : to;
    const way = hit.point.clone().sub(this.host.camera.position).toArray();
    const seen = brush === 'circle';
    const dab: Dab = {
      region: seen ? disc(from, to, radius, way) : ball(from, to, radius),
      state: this.state(wet, s.erase),
      fine: fineFor(radius),
    };
    const facets = last ? [hit.facet, last.facet] : [hit.facet];
    this.show(wet, paintAround(wet.canvas, wet.coat, facets, dab, seen ? way : undefined));
    s.last = { ...hit, clientX: e.clientX, clientY: e.clientY };
  }

  // ---- before a click ----

  hover(e: PointerEvent) {
    const { brush, radius } = app().paint;
    const hit = this.host.hit(e);
    this.object.visible = !!hit && isBrush(brush);
    if (hit && isBrush(brush)) this.outline(hit.point, radius);
    else if (!hit || e.pointerType === 'touch') this.dry();
    else this.preview(hit, e.shiftKey);
  }

  private preview(hit: Hit, erase: boolean) {
    const { brush, angle, radius, state } = app().paint;
    const kind = [hit.part, brush, angle, radius, state, erase].join();
    const key = `${kind}|${brush === 'height' ? this.band(hit) : hit.facet}`;
    const known = this.wet.get(hit.part);
    if (known && known.item === findPart(hit)?.item && this.plan.key.startsWith(`${kind}|`)) {
      if (key === this.plan.key && brush !== 'bucket') return;
      // Another place that is already filled.
      const at = hit.point.toArray();
      const to = this.state(known, erase);
      const was = stateAt(known.canvas, known.dry, hit.facet, at);
      if (brush !== 'height' && was !== to)
        if (stateAt(known.canvas, known.coat, hit.facet, at) === to) return;
    }
    this.dry();
    const took = this.plan.brush === `${brush}${hit.part}` ? this.plan.took : 0;
    if (took > TOO_LONG) return;
    const fill = () => {
      const start = performance.now();
      this.fill(hit, erase);
      this.plan = { brush: `${brush}${hit.part}`, key, took: performance.now() - start };
      this.host.invalidate();
    };
    if (took > PATIENCE) this.later = self.setTimeout(fill, 90);
    else fill();
  }

  /** The heights that a band over this point goes from and to: always whole layers. */
  private band(hit: Hit): [number, number] {
    const { radius } = app().paint;
    return wholeLayers(findPart(hit)!.item, hit.point.z - radius, hit.point.z + radius);
  }

  private fill(hit: Hit, erase: boolean) {
    const wet = this.take(hit);
    if (!wet) return;
    const { canvas, dry } = wet;
    const { brush, angle } = app().paint;
    const state = this.state(wet, erase);
    if (brush === 'bucket')
      this.show(wet, repaint(canvas, dry, hit.facet, hit.point.toArray(), state));
    else if (brush === 'fill')
      this.show(
        wet,
        paintFacets(canvas, dry, surfaceAround(canvas, hit.facet, angle), whole(state)),
      );
    else {
      // A ring goes around the whole object, whatever parts it has.
      const [low, high] = this.band(hit);
      const region = between(low, high);
      // Fine enough that no paint gets as far as the middle of the next layer, where colours are read.
      const fine = layersOf(wet.item).step * 0.6;
      for (const part of wet.item.parts) {
        const w = part.type === 'part' && this.take({ ...hit, part: part.id });
        if (!w) continue;
        const dab = { region, state: this.state(w, erase), fine };
        this.show(w, paintFacets(w.canvas, w.dry, w.canvas.between(low, high), dab));
      }
    }
  }

  // ---- the outline of the brush ----

  private inner = 0;
  private outline(at: THREE.Vector3, radius: number) {
    const { camera } = this.host;
    const pixel = this.host.pixel(camera.position.distanceTo(at));
    const inner = Math.max(0.5, 1 - (1.75 * pixel) / radius);
    if (Math.abs(inner - this.inner) > (1 - inner) * 0.1) {
      this.object.geometry.dispose();
      this.object.geometry = new THREE.RingGeometry(inner, 1, 72);
      this.inner = inner;
    }
    this.object.position.copy(at);
    this.object.lookAt(camera.position);
    this.object.scale.setScalar(radius);
  }
}

let lately: Array<{ key: string; canvas: Canvas }> = [];
/** Every stroke makes a new part, but its surface stays where it was. */
function canvasOf(item: Item, part: Part): Canvas {
  const matrix = partOnPlate(item, part);
  const key = `${part.mesh}|${matrix}`;
  const known = lately.find((l) => l.key === key);
  if (known) return known.canvas;
  const canvas = new Canvas(getMesh(part.mesh), matrix);
  lately = [{ key, canvas }, ...lately.slice(0, 15)];
  return canvas;
}
