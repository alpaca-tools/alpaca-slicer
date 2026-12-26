/** The 3D view: shows the project as it is in the store and turns mouse and touch into commands. */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { layFlat, movePrimeTower, placeObject, selectObjects } from '../commands/objects.ts';
import { act } from '../commands/registry.ts';
import { colorByOf, shownPreview } from '../engine/preview.ts';
import { type Bed, bedOf } from '../project/import.ts';
import { itemBox, matrixOf } from '../project/meshes.ts';
import { app, itemsOn, type State, set, settle, useApp } from '../project/store.ts';
import type { Item, Quat, Vec3 } from '../project/types.ts';
import { configOf } from '../settings/edit.ts';
import { BedView } from './bed.ts';
import { colorizer } from './colors.ts';
import { addLights, bandsOf, colorOf, inksOf, type Look } from './model.ts';
import { Painter } from './painter.ts';
import { PartView } from './part.ts';
import { ToolpathView } from './toolpath.ts';
import { TowerView } from './tower.ts';

export type View = 'iso' | 'top' | 'front' | 'back' | 'left' | 'right';

const DIRECTIONS: Record<View, Vec3> = {
  iso: [-0.42, -1, 0.62],
  top: [0, -0.001, 1],
  front: [0, -1, 0.02],
  back: [0, 1, 0.02],
  left: [-1, 0, 0.02],
  right: [1, 0, 0.02],
};

interface Shown {
  item: Item;
  group: THREE.Group;
  parts: Map<string, PartView>;
  key: string;
}

const calm = matchMedia('(prefers-reduced-motion: reduce)');
const night = matchMedia('(prefers-color-scheme: dark)');

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera = new THREE.PerspectiveCamera(32, 1, 1, 6000);
  private scene = new THREE.Scene();
  private controls: OrbitControls;
  private turn: TransformControls;
  /** What the rotation rings hold; the object follows it. */
  private pivot = new THREE.Object3D();
  private models = new THREE.Group();
  private shown = new Map<string, Shown>();
  private bed = new BedView();
  private paths = new ToolpathView();
  private tower = new TowerView();
  private towerDrag: { plane: THREE.Plane; from: THREE.Vector3; by: THREE.Vector3 } | null = null;
  private brackets = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95 }),
  );
  private spot = new THREE.Mesh(
    new THREE.RingGeometry(0.55, 1, 40),
    new THREE.MeshBasicMaterial({
      color: '#ffffff',
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    }),
  );
  private painter = new Painter(this);
  private stroking = false;
  private ray = new THREE.Raycaster();
  private dirty = true;
  private frame = 0;
  private flight: {
    from: THREE.Vector3;
    to: THREE.Vector3;
    aim: THREE.Vector3;
    look: THREE.Vector3;
    t0: number;
  } | null = null;
  private stop: Array<() => void> = [];
  private size: Bed = { width: 256, depth: 256, height: 256, keepOut: [] };
  /** Space the text at the bottom takes, so that the print is centred in what is left. */
  private inset = 0;
  private side = 0;
  /** The view is still as the app framed it, so it may be framed again when the space changes. */
  private framed: THREE.Vector3 | null = null;
  /** Milliseconds between the last frames, for measurements. */
  readonly frames: number[] = [];

  private canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setClearColor(0, 0);
    this.camera.up.set(0, 0, 1);
    addLights(this.scene, this.camera);
    this.brackets.renderOrder = 3;
    this.spot.visible = false;
    this.spot.renderOrder = 4;
    this.scene.add(
      this.tower.object,
      this.bed.object,
      this.models,
      this.paths.object,
      this.brackets,
      this.spot,
      this.painter.object,
      this.pivot,
    );

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = !calm.matches;
    this.controls.dampingFactor = 0.16;
    this.controls.zoomToCursor = true;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 2500;
    this.controls.addEventListener('change', () => this.invalidate());
    this.controls.addEventListener('start', () => {
      this.framed = null;
    });

    this.turn = new TransformControls(this.camera, canvas);
    this.turn.setMode('rotate');
    this.turn.setSpace('world');
    this.turn.setSize(0.85);
    this.turn.addEventListener('change', () => this.invalidate());
    this.turn.addEventListener('dragging-changed', (e) => {
      this.controls.enabled = !e.value;
      if (!e.value) this.commitTurn();
    });
    this.turn.addEventListener('objectChange', () => this.previewTurn());
    this.scene.add(this.turn.getHelper());

    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      canvas.addEventListener(type, fn, options);
      this.stop.push(() => canvas.removeEventListener(type, fn, options));
    };
    on('pointerdown', (e) => this.down(e), { capture: true });
    on('pointermove', (e) => this.move(e));
    on('pointerup', (e) => this.up(e));
    on('pointercancel', () => this.cancelDrag());
    on('pointerleave', () => this.leave());
    on('dblclick', () => app().tool !== 'paint' && this.lookAt());
    const resize = new ResizeObserver(() => this.resize());
    resize.observe(canvas);
    const dusk = () => {
      this.bed.setNight(night.matches);
      this.invalidate();
    };
    dusk();
    night.addEventListener('change', dusk);
    this.stop.push(
      () => resize.disconnect(),
      () => night.removeEventListener('change', dusk),
      useApp.subscribe((s, b) => this.sync(s, b)),
    );
    this.resize();
    this.sync(app(), null);
    this.view('iso', false);
    const loop = (t: number) => {
      this.frame = requestAnimationFrame(loop);
      this.tick(t);
    };
    this.frame = requestAnimationFrame(loop);
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    for (const f of this.stop) f();
    this.turn.dispose();
    this.controls.dispose();
    this.paths.dispose();
    this.tower.dispose();
    this.bed.dispose();
    this.renderer.dispose();
  }

  invalidate() {
    this.dirty = true;
  }

  private last = 0;
  private tick(now: number) {
    if (this.flight) this.fly(now);
    else if (this.controls.enabled) this.controls.update();
    if (!this.dirty) {
      this.last = 0;
      return;
    }
    this.dirty = false;
    if (this.last) {
      this.frames.push(now - this.last);
      if (this.frames.length > 600) this.frames.shift();
    }
    this.last = now;
    this.renderer.render(this.scene, this.camera);
  }

  setInset(bottom: number, side = this.side) {
    if (Math.abs(bottom - this.inset) < 2 && side === this.side) return;
    this.inset = bottom;
    this.side = side;
    this.resize();
    if (this.framed) this.aim(this.focus(), this.framed, true);
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.setViewOffset(w, h, this.side / 2, this.inset / 2, w, h);
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  // ---- the store ----

  private sync(s: State, before: State | null) {
    if (!s.catalog || !s.project.printer.preset) return;
    if (!before || s.project !== before.project || s.catalog !== before.catalog) {
      this.size = bedOf(s.catalog.values('machine', s.project.printer.preset));
      this.bed.update(this.size, s.project.bedType, this.renderer.capabilities.getMaxAnisotropy());
    }
    const opened =
      !!before &&
      !itemsOn(before.project, before.plate).length &&
      itemsOn(s.project, s.plate).length;
    if (
      !before ||
      s.project !== before.project ||
      s.plate !== before.plate ||
      s.mode !== before.mode ||
      s.tool !== before.tool ||
      s.paint.layer !== before.paint.layer ||
      s.results !== before.results ||
      s.live !== before.live
    )
      this.syncModels(s);
    this.syncPaths(s, before);
    if (
      !before ||
      s.selection !== before.selection ||
      s.project !== before.project ||
      s.mode !== before.mode ||
      s.tool !== before.tool
    )
      this.syncSelection(s);
    this.tower.set(
      s.mode === 'prepare' ? (s.towers[s.plate] ?? null) : null,
      s.project.filaments.map((f) => f.color),
    );
    if (opened) this.lookAt();
    else if (before && s.plate !== before.plate) this.lookAt();
    this.invalidate();
  }

  private syncModels(s: State) {
    this.models.visible = !(s.mode === 'preview' && shownPreview(s));
    const ghost = s.mode === 'preview';
    const layer = s.tool === 'paint' ? s.paint.layer : 'color';
    const inks = inksOf(s.project, layer);
    const filaments = s.project.filaments.map((f) => f.color).join();
    const { schema, catalog } = s;
    const bands =
      schema && catalog ? bandsOf(s.project, s.plate, configOf(schema, catalog, s.project)) : '';
    const gone = new Set(this.shown.keys());
    for (const item of itemsOn(s.project, s.plate)) {
      gone.delete(item.id);
      const look: Look = ghost
        ? 'ghost'
        : !item.printable
          ? 'skipped'
          : this.outside(item)
            ? 'outside'
            : '';
      const key = `${look}|${layer}|${filaments}${bands}`;
      const old = this.shown.get(item.id);
      if (old && old.item === item && old.key === key) continue;
      const group = old?.group ?? new THREE.Group();
      const parts = old?.parts ?? new Map<string, PartView>();
      if (!old) {
        group.matrixAutoUpdate = false;
        group.userData.id = item.id;
        this.models.add(group);
      }
      const left = new Set(parts.keys());
      for (const part of item.parts) {
        left.delete(part.id);
        let view = parts.get(part.id);
        if (view?.mesh !== part.mesh) {
          view?.dispose();
          view = new PartView(part);
          parts.set(part.id, view);
          group.add(view.object);
        }
        const coat = this.painter.coatOf(part, layer);
        view.show(part, colorOf(s.project, item, part) + bands, look, coat, inks);
      }
      for (const id of left) {
        parts.get(id)!.dispose();
        parts.delete(id);
      }
      this.place(group, item);
      this.shown.set(item.id, { item, group, parts, key });
    }
    for (const id of gone) {
      const { group, parts } = this.shown.get(id)!;
      for (const view of parts.values()) view.dispose();
      this.models.remove(group);
      this.shown.delete(id);
    }
  }

  private place(group: THREE.Group, item: Item) {
    group.matrix.fromArray(matrixOf(item.position, item.rotation, item.scale));
    group.matrixWorldNeedsUpdate = true;
  }

  private outside(item: Item): boolean {
    const { min, max } = itemBox(item);
    const { width, depth, height } = this.size;
    const e = 0.01;
    return (
      min[0] < -e || min[1] < -e || max[0] > width + e || max[1] > depth + e || max[2] > height + e
    );
  }

  private syncPaths(s: State, before: State | null) {
    const preview = s.mode === 'preview' ? shownPreview(s) : null;
    const changed = this.paths.setPreview(preview, s.hidden);
    this.paths.object.visible = !!preview;
    if (!preview) return;
    const filaments = s.project.filaments.map((f) => f.color);
    this.paths.setColors(colorizer(preview, colorByOf(s, preview), filaments));
    if (changed || !before || s.layers !== before.layers || s.progress !== before.progress)
      this.paths.setRange(s.layers.from, s.layers.to, s.progress, this.camera.position.z < 0);
  }

  private syncSelection(s: State) {
    const items =
      s.mode === 'prepare'
        ? s.project.items.filter((i) => s.selection.includes(i.id) && i.plate === s.plate)
        : [];
    const painting = s.mode === 'prepare' && s.tool === 'paint';
    this.canvas.style.cursor = painting ? 'crosshair' : '';
    // With paint on the left button, the right one turns.
    this.controls.mouseButtons.RIGHT = painting ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
    this.controls.touches.TWO = painting ? THREE.TOUCH.DOLLY_ROTATE : THREE.TOUCH.DOLLY_PAN;
    if (!painting) this.endStroke();
    this.brackets.visible = items.length > 0 && !painting;
    if (items.length) this.drawBrackets(items);
    const one = items.length === 1 && s.tool === 'rotate' ? items[0] : null;
    if (one) {
      this.pivot.position.fromArray(one.position);
      this.pivot.quaternion.fromArray(one.rotation);
      this.turn.attach(this.pivot);
    } else this.turn.detach();
    this.spot.visible = false;
  }

  private drawBrackets(items: Item[], shift: Vec3 = [0, 0, 0]) {
    const points: number[] = [];
    for (const item of items) {
      const b = itemBox(item);
      const min = b.min.map((v, i) => v - 1 + shift[i]);
      const max = b.max.map((v, i) => v + 1 + shift[i]);
      min[2] = Math.max(min[2], 0.05);
      const arm = Math.min(10, ...min.map((v, i) => (max[i] - v) / 4));
      for (let corner = 0; corner < 8; corner++) {
        const at = [0, 1, 2].map((i) => ((corner >> i) & 1 ? max[i] : min[i]));
        for (let i = 0; i < 3; i++) {
          const to = at.slice();
          to[i] += (corner >> i) & 1 ? -arm : arm;
          points.push(...at, ...to);
        }
      }
    }
    this.brackets.geometry.dispose();
    this.brackets.geometry = new THREE.BufferGeometry();
    this.brackets.geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  }

  setInk(color: string) {
    this.brackets.material.color.set(color);
    this.spot.material.color.set(color);
    this.painter.object.material.color.set(color);
    this.invalidate();
  }

  // ---- the camera ----

  view(name: View, animate = true) {
    const box = this.focus();
    this.aim(box, new THREE.Vector3(...DIRECTIONS[name]).normalize(), animate);
  }

  /** Brings the selection, or everything on the plate, into view. */
  lookAt() {
    const way = this.camera.position.clone().sub(this.controls.target).normalize();
    this.aim(this.focus(), way, true);
  }

  private focus(): THREE.Box3 {
    const s = app();
    const here = itemsOn(s.project, s.plate);
    const picked = here.filter((i) => s.selection.includes(i.id));
    const box = new THREE.Box3();
    for (const i of picked.length ? picked : here) {
      const b = itemBox(i);
      box.expandByPoint(new THREE.Vector3(...b.min)).expandByPoint(new THREE.Vector3(...b.max));
    }
    const { width, depth } = this.size;
    if (box.isEmpty())
      box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(width, depth, width * 0.12));
    return box;
  }

  private aim(box: THREE.Box3, way: THREE.Vector3, animate: boolean) {
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(26, box.getSize(new THREE.Vector3()).length() / 2);
    this.framed = way.clone();
    const { clientWidth: w, clientHeight: h } = this.canvas;
    const free = Math.max(0.35, 1 - this.inset / (h || 1));
    const across = Math.max(0.3, 1 - this.side / (w || 1)) * this.camera.aspect;
    const half = Math.atan(Math.tan((this.camera.fov * Math.PI) / 360) * Math.min(free, across));
    const to = center.clone().addScaledVector(way, (radius / Math.sin(half)) * 1.02);
    if (!animate || calm.matches) {
      this.camera.position.copy(to);
      this.controls.target.copy(center);
      this.controls.update();
      this.invalidate();
      return;
    }
    this.flight = {
      from: this.camera.position.clone(),
      to,
      aim: this.controls.target.clone(),
      look: center,
      t0: performance.now(),
    };
  }

  private fly(now: number) {
    const f = this.flight!;
    const t = Math.min(1, (now - f.t0) / 420);
    const k = 1 - (1 - t) ** 3;
    this.camera.position.lerpVectors(f.from, f.to, k);
    this.controls.target.lerpVectors(f.aim, f.look, k);
    this.camera.lookAt(this.controls.target);
    this.invalidate();
    if (t === 1) this.flight = null;
  }

  // ---- the mouse ----

  private drag: {
    ids: string[];
    items: Item[];
    plane: THREE.Plane;
    from: THREE.Vector3;
    by: THREE.Vector3;
    moved: boolean;
  } | null = null;
  private press: { x: number; y: number; hit: string | null; add: boolean } | null = null;

  private aimRay(e: { clientX: number; clientY: number }) {
    const r = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(
      new THREE.Vector2(
        ((e.clientX - r.left) / r.width) * 2 - 1,
        1 - ((e.clientY - r.top) / r.height) * 2,
      ),
      this.camera,
    );
  }

  partView = (item: string, part: string) => this.shown.get(item)?.parts.get(part);

  pixel = (distance: number) =>
    (2 * distance * Math.tan((this.camera.fov * Math.PI) / 360)) / (this.canvas.clientHeight || 1);

  /** The object under the pointer, with the point and the direction its surface faces there. */
  hit(e: { clientX: number; clientY: number }) {
    if (!this.models.visible) return null;
    this.aimRay(e);
    const hit = this.ray.intersectObject(this.models, true)[0];
    if (!hit?.face) return null;
    const normal = hit.face.normal
      .clone()
      .applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld));
    return {
      item: hit.object.parent!.userData.id as string,
      part: hit.object.userData.part as string,
      point: hit.point,
      normal,
      facet: hit.faceIndex ?? 0,
    };
  }

  /** The first finger, as long as it moves or paints something. */
  private finger: PointerEvent | null = null;

  /** A second finger means the view, so the controls get to know the first one too. */
  private handOver(): void {
    const { finger } = this;
    this.finger = null;
    this.cancelDrag();
    if (!finger) return;
    const { pointerId, pointerType, clientX, clientY } = finger;
    const same = { pointerId, pointerType, clientX, clientY, button: -1 };
    this.canvas.dispatchEvent(new PointerEvent('pointerdown', same));
  }

  private down(e: PointerEvent) {
    this.flight = null;
    if (e.button !== 0 || this.turn.axis) return;
    if (this.finger && !e.isPrimary) return this.handOver();
    if (e.pointerType === 'touch') this.finger = e;
    const s = app();
    if (s.mode !== 'prepare') return;
    if (s.tool === 'paint') {
      // Beside the object, or with the Alt key, the view turns as always.
      if (e.altKey || !e.isPrimary || !this.painter.down(e)) return;
      this.stroking = true;
      this.controls.enabled = false;
      this.canvas.setPointerCapture(e.pointerId);
      return this.invalidate();
    }
    const hit = this.hit(e);
    if (this.grabTower(e, hit?.point)) return;
    this.press = {
      x: e.clientX,
      y: e.clientY,
      hit: hit?.item ?? null,
      add: e.shiftKey || e.metaKey || e.ctrlKey,
    };
    if (!hit || (s.tool && s.tool !== 'move' && s.tool !== 'rotate')) return;
    if (!s.selection.includes(hit.item) && !this.press.add)
      act(selectObjects({ objects: [hit.item] }));
    const ids = app().selection.includes(hit.item) ? app().selection : [];
    if (!ids.length) return;
    this.controls.enabled = false;
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = {
      ids,
      items: s.project.items.filter((i) => ids.includes(i.id)),
      plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), -hit.point.z),
      from: hit.point.clone(),
      by: new THREE.Vector3(),
      moved: false,
    };
  }

  private grabTower(e: PointerEvent, before?: THREE.Vector3): boolean {
    const { tool } = app();
    if (!this.tower.object.visible || (tool && tool !== 'move' && tool !== 'rotate')) return false;
    this.aimRay(e);
    const at = this.ray.intersectObject(this.tower.object, true)[0]?.point;
    const eye = this.camera.position;
    if (!at || (before && before.distanceTo(eye) < at.distanceTo(eye))) return false;
    this.controls.enabled = false;
    this.canvas.setPointerCapture(e.pointerId);
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -at.z);
    this.towerDrag = { plane, from: at.clone(), by: new THREE.Vector3() };
    return true;
  }

  private move(e: PointerEvent) {
    const s = app();
    if (e.pointerId === this.finger?.pointerId) this.finger = e;
    if (this.towerDrag) {
      const { plane, from, by } = this.towerDrag;
      this.aimRay(e);
      const at = this.ray.ray.intersectPlane(plane, new THREE.Vector3());
      if (at) this.tower.move(by.copy(at).sub(from).x, by.y);
      return this.invalidate();
    }
    if (s.tool === 'paint' && s.mode === 'prepare') {
      if (e.buttons && this.controls.enabled) return;
      this.painter.move(e);
      return this.invalidate();
    }
    if (s.tool === 'face' && s.mode === 'prepare') {
      const hit = this.hit(e);
      this.spot.visible = !!hit;
      if (hit) {
        this.spot.position.copy(hit.point);
        this.spot.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), hit.normal);
        this.spot.scale.setScalar(this.camera.position.distanceTo(hit.point) * 0.018);
      }
      this.invalidate();
    }
    const d = this.drag;
    if (!d || !this.press) return;
    if (!d.moved && Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) < 4) return;
    d.moved = true;
    this.aimRay(e);
    const at = this.ray.ray.intersectPlane(d.plane, new THREE.Vector3());
    if (!at) return;
    d.by.copy(at).sub(d.from).setZ(0);
    const reach = Math.max(this.size.width, this.size.depth);
    d.by.clampLength(0, reach * 2);
    for (const item of d.items) {
      const group = this.shown.get(item.id)?.group;
      if (group) this.place(group, this.shifted(item, d.by));
    }
    this.drawBrackets(d.items, [d.by.x, d.by.y, 0]);
    this.invalidate();
  }

  private shifted = (i: Item, by: THREE.Vector3): Item => ({
    ...i,
    position: [i.position[0] + by.x, i.position[1] + by.y, i.position[2]],
  });

  private leave() {
    if (!this.stroking) this.painter.cancel();
    this.invalidate();
  }

  /** Keeps what was painted when the button is let go, else drops it. */
  private endStroke(letGo?: PointerEvent) {
    if (letGo) this.painter.up(letGo);
    else this.painter.cancel();
    if (this.stroking) this.controls.enabled = true;
    this.stroking = false;
    this.invalidate();
  }

  private up(e: PointerEvent) {
    if (e.pointerId === this.finger?.pointerId) this.finger = null;
    if (this.stroking) return this.endStroke(e);
    if (app().tool === 'paint' && app().mode === 'prepare') return;
    const { drag, press } = this;
    if (this.towerDrag) {
      const { by } = this.towerDrag;
      this.towerDrag = null;
      this.controls.enabled = true;
      const s = app();
      const tower = s.towers[s.plate];
      if (tower && by.length() > 0.5)
        act(movePrimeTower({ x: tower.position[0] + by.x, y: tower.position[1] + by.y }));
      return;
    }
    this.drag = null;
    this.press = null;
    if (drag) this.controls.enabled = true;
    if (drag?.moved) {
      const merge = `drag${e.timeStamp}`;
      for (const item of drag.items)
        act(placeObject({ id: item.id, position: this.shifted(item, drag.by).position, merge }));
      settle();
      return;
    }
    if (!press || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) return;
    const s = app();
    if (s.tool === 'face' && press.hit) {
      const hit = this.hit(e);
      if (!hit) return;
      act(layFlat({ objects: [hit.item], direction: hit.normal.toArray() as Vec3 }));
      set({ tool: null });
      return;
    }
    if (!press.hit) {
      if (s.selection.length || s.tool) set({ selection: [], part: null, tool: null });
      return;
    }
    if (press.add) {
      const on = s.selection.includes(press.hit);
      const next = on ? s.selection.filter((i) => i !== press.hit) : [...s.selection, press.hit];
      act(selectObjects({ objects: next }));
    }
  }

  private cancelDrag() {
    if (this.stroking) this.endStroke();
    if (this.towerDrag) {
      this.towerDrag = null;
      this.tower.move(0, 0);
      this.controls.enabled = true;
    }
    if (!this.drag) return;
    for (const item of this.drag.items) {
      const group = this.shown.get(item.id)?.group;
      if (group) this.place(group, item);
    }
    this.drawBrackets(this.drag.items);
    this.drag = null;
    this.press = null;
    this.controls.enabled = true;
    this.invalidate();
  }

  private previewTurn() {
    const [id] = app().selection;
    const entry = this.shown.get(id);
    if (!entry) return;
    this.turn.rotationSnap = keys.shift ? null : THREE.MathUtils.degToRad(5);
    this.place(entry.group, { ...entry.item, rotation: this.pivot.quaternion.toArray() as Quat });
    this.brackets.visible = false;
    this.invalidate();
  }

  private commitTurn() {
    const [id] = app().selection;
    if (!id) return;
    act(placeObject({ id, rotation: this.pivot.quaternion.toArray() as Quat }));
  }

  /** The view as a picture. */
  async snapshot(width = 1024): Promise<Blob> {
    this.renderer.render(this.scene, this.camera);
    const { width: w, height: h } = this.canvas;
    const out = document.createElement('canvas');
    out.width = width;
    out.height = Math.round((h / w) * width);
    out.getContext('2d')!.drawImage(this.canvas, 0, 0, out.width, out.height);
    return new Promise((ok, no) =>
      out.toBlob((b) => (b ? ok(b) : no(new Error('No picture.'))), 'image/jpeg', 0.85),
    );
  }

  get lines() {
    return this.paths.lines;
  }
}

const keys = { shift: false };
for (const type of ['keydown', 'keyup'] as const)
  addEventListener(type, (e) => {
    keys.shift = (e as KeyboardEvent).shiftKey;
  });

let current: Viewer | null = null;
export const viewer = () => current;
export const mountViewer = (canvas: HTMLCanvasElement) => {
  current = new Viewer(canvas);
  return current;
};
export const unmountViewer = () => {
  current?.dispose();
  current = null;
};
