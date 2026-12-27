/** Strong spots while someone sets them: hatched where they are, with a number on each to grab it by. */
import * as THREE from 'three';
import { moveSpot, nextSize, resizeSpot, sizeAt, strengthenAt } from '../commands/strengthen.ts';
import { frameOf } from '../project/frame.ts';
import { holeAt } from '../project/holes.ts';
import { getMesh, itemBox } from '../project/meshes.ts';
import { shapeOf } from '../project/shapes.ts';
import {
  acrossOf,
  firstOf,
  intoSpot,
  middleBelow,
  type Place,
  placeOn,
  spotAt,
  spotsOf,
} from '../project/spots.ts';
import { app, itemsOn, type State, set, settle } from '../project/store.ts';
import type { Item, Part, Vec3 } from '../project/types.ts';
import { handle, overlay } from './grips.ts';
import { type Mark, markOn } from './model.ts';
import type { Hit } from './painter.ts';

interface At {
  clientX: number;
  clientY: number;
}

interface Host {
  camera: THREE.Camera;
  rayAt(e: At): THREE.Ray;
  hitsAt(e: At): Hit[];
  invalidate(): void;
}

/** What is under the pointer: a place on an object, and the spot that it is in. */
interface Under {
  item: Item;
  place: Place;
  spot: Part | null;
}

/** So many pixels are still a click. */
const STILL = 4;
/** From one side of a spot to the other. */
const STRIPES = 9;
/** Millimetres. Someone who points into a wider hole points past the object. */
const WIDEST = 40;
/** A spot that is moved into a hole has to be so many times as wide, for something of it to show around it. */
const AROUND = 1.35;
/** So far from its middle, in sizes of a spot, something of it is still to be seen beside a hole. */
const ASIDE = 0.38;
/** Where to look whether anything of a spot is in sight. */
const LOOKS = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** The number that a spot has in its name; one from another program has none. */
const numberOf = (spot: Part) => /^Strong spot (\d+)$/.exec(spot.name)?.[1] ?? '•';

/** What is hatched on an object. The chosen spot stands out. */
export const marksOf = (item: Item, chosen: string | null): Mark[] =>
  spotsOf(item).map((spot) => ({
    shape: shapeOf(getMesh(spot.mesh))!,
    into: intoSpot(item, spot),
    stripes: STRIPES,
    weight: spot.id === chosen ? 1 : 0.6,
  }));

export class Spotter {
  private canvas: HTMLCanvasElement;
  private host: Host;
  private box: HTMLDivElement;
  private numbers = new Map<string, { element: HTMLButtonElement; spot: Part; center: Vec3 }>();
  /** The object that the numbers belong to. */
  private item: Item | null = null;
  /** The object with a hint on it. */
  private hinted: Item | null = null;
  private press: {
    x: number;
    y: number;
    /** The spot that is held, and how far its middle is from the pointer. */
    held: { item: string; spot: string; by: [number, number] } | null;
    moved: boolean;
    merge: string;
  } | null = null;

  constructor(canvas: HTMLCanvasElement, host: Host) {
    this.canvas = canvas;
    this.host = host;
    this.box = overlay(canvas);
  }

  /** Shows the spots of the selected object, as long as the tool is in use. */
  sync(s: State) {
    const on = s.tool === 'strengthen' && s.mode === 'prepare';
    this.item = (on && itemsOn(s.project, s.plate).find((i) => s.selection.includes(i.id))) || null;
    if (!on) this.hint(null);
    const left = new Set(this.numbers.keys());
    for (const spot of this.item ? spotsOf(this.item) : []) {
      left.delete(spot.id);
      const element = this.numbers.get(spot.id)?.element ?? this.button(spot.id);
      const { center } = frameOf(this.item!, spot);
      this.numbers.set(spot.id, { element, spot, center });
      element.dataset.label = numberOf(spot);
      element.setAttribute('aria-label', spot.name);
      element.setAttribute('aria-pressed', String(spot.id === s.part));
    }
    for (const id of left) {
      this.numbers.get(id)!.element.remove();
      this.numbers.delete(id);
    }
    this.box.hidden = !this.numbers.size;
  }

  private button(id: string): HTMLButtonElement {
    const element = handle('grip spot', '', {
      take: (e) => {
        const now = this.numbers.get(id);
        if (this.item && now) this.take(e, this.item, now.spot);
      },
      drag: (e) => this.move(e),
      drop: (e) => this.up(e),
      nudge: (by) => {
        const now = this.numbers.get(id);
        if (!this.item || !now) return;
        const across = Math.round(acrossOf(this.item, now.spot));
        resizeSpot(this.item, now.spot, Math.max(1, across + by));
      },
    });
    // From the keyboard; the pointer has chosen it already.
    element.addEventListener('click', () => set({ part: id }));
    this.box.append(element);
    return element;
  }

  /** Follows the camera. The number of a spot that is out of sight is pale. */
  follow(camera: THREE.PerspectiveCamera, width: number, height: number) {
    const { item } = this;
    if (!item) return;
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    for (const { element, spot, center } of this.numbers.values()) {
      const middle = new THREE.Vector3(...center);
      const by = acrossOf(item, spot) * ASIDE;
      const seen = LOOKS.some(([x, y]) => {
        const to = middle
          .clone()
          .addScaledVector(right, x * by)
          .addScaledVector(up, y * by);
        const way = to.sub(camera.position).normalize();
        const hit = firstOf(item, camera.position.toArray(), way.toArray());
        if (!hit) return false;
        return spotAt({ ...item, parts: [spot] }, hit.point);
      });
      element.classList.toggle('far', !seen);
      const p = middle.project(camera);
      const [x, y] = [((p.x + 1) / 2) * width, ((1 - p.y) / 2) * height];
      element.style.translate = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
    }
  }

  /** What is under the pointer, for a new spot or for one that is held. */
  private under(e: At, held?: number): Under | null {
    const { project, plate } = app();
    const items = itemsOn(project, plate);
    const seen = this.host.hitsAt(e).find((hit) => {
      const item = items.find((i) => i.id === hit.item);
      return item?.parts.find((p) => p.id === hit.part)?.type === 'part';
    });
    const ray = this.host.rayAt(e);
    const [from, way] = [ray.origin.toArray(), ray.direction.toArray()];
    const far = seen ? ray.origin.distanceTo(seen.point) : Infinity;
    const point = seen?.point.toArray();
    // In a hole there is nothing to point at, or only what is behind it.
    for (const item of this.along(ray, far, items)) {
      // The size of one that is held stays.
      const most = held ? held / AROUND : WIDEST;
      const widest = held || !seen ? most : nextSize(item);
      const place = holeAt(item, { from, way, far }, widest, most);
      if (!place) continue;
      const on = point && seen?.item === item.id ? spotAt(item, point) : null;
      return { item, place, spot: on ?? spotAt(item, place.point) };
    }
    const item = items.find((i) => i.id === seen?.item);
    if (!seen || !item || !point) return null;
    // The side that is seen, whichever way the file has it.
    const out = seen.normal.clone().multiplyScalar(ray.direction.dot(seen.normal) > 0 ? -1 : 1);
    return { item, place: placeOn(item, point, out.toArray()), spot: spotAt(item, point) };
  }

  /** The objects that a line of sight comes past before its end, the nearest first. */
  private along(ray: THREE.Ray, far: number, items: Item[]): Item[] {
    const box = new THREE.Box3();
    const at = new THREE.Vector3();
    return items
      .map((item) => {
        const { min, max } = itemBox(item);
        box.min.fromArray(min);
        box.max.fromArray(max);
        const near = box.containsPoint(ray.origin) ? ray.origin : ray.intersectBox(box, at);
        return { item, far: near?.distanceTo(ray.origin) ?? Infinity };
      })
      .filter((i) => i.far < far)
      .sort((a, b) => a.far - b.far)
      .map((i) => i.item);
  }

  /** Hatches what the next spot would hold. */
  hint(at: Under | null) {
    const { hinted } = this;
    const { part, project } = app();
    const next = at && !at.spot ? at.item : null;
    if (!next && !hinted) return;
    if (hinted && hinted.id !== next?.id) {
      const now = project.items.find((i) => i.id === hinted.id);
      if (now) markOn(now.id, marksOf(now, part));
    }
    this.hinted = next;
    if (at && next) {
      const size = sizeAt(next, at.place);
      const [x, y, z] = middleBelow(at.place, size);
      const f = 2 / size;
      const into = [f, 0, 0, 0, 0, f, 0, 0, 0, 0, f, 0, -x * f, -y * f, -z * f, 1];
      const mark: Mark = { shape: 'sphere', into, stripes: STRIPES, weight: 0.5 };
      markOn(next.id, [...marksOf(next, part), mark]);
    }
    this.host.invalidate();
  }

  private take(e: PointerEvent, item: Item, spot: Part) {
    set({ selection: [item.id], part: spot.id });
    const r = this.canvas.getBoundingClientRect();
    const p = new THREE.Vector3(...frameOf(item, spot).center).project(this.host.camera);
    const x = r.left + ((p.x + 1) / 2) * r.width;
    const y = r.top + ((1 - p.y) / 2) * r.height;
    this.press = {
      x: e.clientX,
      y: e.clientY,
      held: { item: item.id, spot: spot.id, by: [x - e.clientX, y - e.clientY] },
      moved: false,
      merge: `spot${e.timeStamp}`,
    };
    this.hint(null);
  }

  /** True when there is a spot under the pointer, which it now holds; otherwise the view may turn. */
  down(e: PointerEvent): boolean {
    const at = this.under(e);
    if (at?.spot) {
      this.take(e, at.item, at.spot);
      return true;
    }
    this.press = { x: e.clientX, y: e.clientY, held: null, moved: false, merge: '' };
    return false;
  }

  move(e: PointerEvent) {
    const { press } = this;
    if (!press) {
      if (e.buttons || e.pointerType === 'touch') return;
      const at = this.under(e);
      this.canvas.style.cursor = at?.spot ? 'grab' : at ? 'copy' : '';
      return this.hint(at);
    }
    press.moved ||= Math.hypot(e.clientX - press.x, e.clientY - press.y) >= STILL;
    if (!press.moved) return;
    const { held } = press;
    if (!held) return this.hint(null);
    const item = app().project.items.find((i) => i.id === held.item);
    const spot = item?.parts.find((p) => p.id === held.spot);
    if (!item || !spot) return;
    const middle = { clientX: e.clientX + held.by[0], clientY: e.clientY + held.by[1] };
    const at = this.under(middle, acrossOf(item, spot));
    // Beside the object it stays where it was.
    if (at?.item === item) moveSpot(item, spot, at.place, press.merge);
  }

  up(e: PointerEvent) {
    const { press } = this;
    this.press = null;
    if (!press) return;
    if (press.held) return settle();
    if (press.moved || Math.hypot(e.clientX - press.x, e.clientY - press.y) >= STILL) return;
    const at = this.under(e);
    this.hint(null);
    if (at) strengthenAt(at.item, at.place);
    else set({ part: null });
  }

  /** Lets go of everything; true when something was held. */
  cancel(): boolean {
    const held = !!this.press?.held;
    if (held) settle();
    this.press = null;
    return held;
  }

  dispose() {
    this.box.remove();
  }
}
