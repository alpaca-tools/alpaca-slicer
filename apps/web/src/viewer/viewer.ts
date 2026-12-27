/** The 3D view: shows the project as it is in the store and turns mouse and touch into commands. */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { cutFace, cutRange, cutting, moveCut, placeConnectors, turnCut } from '../commands/cut.ts';
import { layFlat, movePrimeTower, placeObject, selectObjects } from '../commands/objects.ts';
import { picked, placePart } from '../commands/parts.ts';
import { act } from '../commands/registry.ts';
import { limitsFor } from '../engine/heights.ts';
import { endsOf } from '../engine/layers.ts';
import { colorByOf, shownPreview } from '../engine/preview.ts';
import { reshaped } from '../project/areas.ts';
import { type Frame, frameOf } from '../project/frame.ts';
import { type Bed, bedOf, isOutside } from '../project/import.ts';
import { getMesh, itemBox, matrixOf, rotationBetween } from '../project/meshes.ts';
import { type Place, partAt } from '../project/section.ts';
import { shapeOf } from '../project/shapes.ts';
import { isSpot } from '../project/spots.ts';
import { app, itemsOn, notify, type State, set, settle, useApp } from '../project/store.ts';
import type { Item, Part, Quat, Vec3 } from '../project/types.ts';
import { configOf } from '../settings/edit.ts';
import { num } from '../settings/values.ts';
import { BedView } from './bed.ts';
import { colorizer } from './colors.ts';
import { CutView } from './cut.ts';
import { type Grip, Grips } from './grips.ts';
import {
  addLights,
  BARE,
  bandsOf,
  colorOf,
  GROWN,
  inksOf,
  type Look,
  markOn,
  materialFor,
  tintBy,
} from './model.ts';
import { type Hit, Painter } from './painter.ts';
import { PartView } from './part.ts';
import { drawRulers } from './rulers.ts';
import { type Body, Shade } from './shade.ts';
import { marksOf, Spotter } from './spots.ts';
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

/** A part of an object that is selected. */
interface Chosen {
  item: Item;
  part: Part;
}

interface Shown {
  item: Item;
  /** While someone drags or turns it: as it will be. Otherwise the same. */
  now: Item;
  group: THREE.Group;
  parts: Map<string, PartView>;
  /** What `markOn` said, if anything is marked on it. */
  marks: string;
  key: string;
}

const AXES: Frame['sides'] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

const round = (v: number, step: number) => Number((Math.round(v / step) * step).toFixed(3));

/** The nearest of some places, if it is close enough to be meant. */
const pull = (value: number, places: number[], reach: number): number | null =>
  places
    .filter((p) => Math.abs(p - value) < reach)
    .sort((a, b) => Math.abs(a - value) - Math.abs(b - value))[0] ?? null;

const solids = (item: Item) => item.parts.filter((p) => p.type === 'part').length;

/** The rings for turning: red, green and blue for x, y and z, and yellow for the one in hand. */
const RINGS = ['#e5566d', '#2fae7a', '#4a86f0'] as const;
const HELD = '#ffc53d';

/** How wide the camera sees, in degrees. */
const WIDE = 32;
/** So narrow, and from so far away, that things look the same size wherever they are. */
const STRAIGHT = 0.5;
/** Of a picture for agents: what they can see well without paying for more. */
const PICTURE = [1024, 768] as const;

const calm = matchMedia('(prefers-reduced-motion: reduce)');
const night = matchMedia('(prefers-color-scheme: dark)');

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera = new THREE.PerspectiveCamera(WIDE, 1, 1, 6000);
  private scene = new THREE.Scene();
  private controls: OrbitControls;
  private turn: TransformControls;
  /** What the rotation rings hold; the object follows it. */
  private pivot = new THREE.Object3D();
  private models = new THREE.Group();
  private shown = new Map<string, Shown>();
  private bed = new BedView();
  private shade = new Shade();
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
  private spotter: Spotter;
  private grips: Grips;
  private cutter: CutView;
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
  /** What the app has framed, until someone turns the view. It is framed again when the space changes. */
  private framed: { ids: string[]; way: THREE.Vector3 } | null = null;
  /** Milliseconds between the last frames, for measurements. */
  readonly frames: number[] = [];

  private canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      stencil: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setClearColor(0, 0);
    this.renderer.localClippingEnabled = true;
    this.camera.up.set(0, 0, 1);
    addLights(this.scene, this.camera);
    this.bed.setShade(this.shade.map);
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
    this.grips = new Grips(canvas, {
      take: (grip, e) => this.takeGrip(grip, e),
      drag: (e) => this.shapePart(e),
      drop: () => this.leavePart(),
      nudge: (grip, by) => this.nudge(grip, by),
    });
    this.cutter = new CutView(canvas, {
      take: (e) => this.takeCut(e),
      drag: (e) => this.slideCut(e),
      drop: () => {
        this.sliding = null;
      },
      nudge: (by) => {
        const item = cutting();
        if (item) moveCut(cutRange(item, app().cut).at + by);
      },
    });
    this.scene.add(this.cutter.object);
    this.spotter = new Spotter(canvas, this);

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
    on('dblclick', (e) => {
      const { tool } = app();
      const busy = tool === 'paint' || tool === 'cut' || tool === 'strengthen';
      if (!busy && !this.enter(e)) this.lookAt();
    });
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
    this.warmUp();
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
    clearTimeout(this.late);
    for (const f of this.stop) f();
    this.turn.dispose();
    this.grips.dispose();
    this.cutter.dispose();
    this.spotter.dispose();
    this.controls.dispose();
    this.paths.dispose();
    this.tower.dispose();
    this.shade.dispose();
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
    if (this.growth) this.grow(now, this.growth);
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
    this.draw();
    const { clientWidth, clientHeight } = this.canvas;
    this.grips.place(this.camera, clientWidth, clientHeight);
    this.cutter.follow(this.camera, clientWidth, clientHeight);
    this.spotter.follow(this.camera, clientWidth, clientHeight);
  }

  private draw() {
    this.cutter.turn(this.camera);
    const { camera, controls } = this;
    const zoom = Math.tan((camera.fov * Math.PI) / 360) / Math.tan((WIDE * Math.PI) / 360);
    this.bed.light(controls.target, camera.position.distanceTo(controls.target) * zoom);
    this.castShadows();
    this.renderer.render(this.scene, this.camera);
  }

  /** A print that was just opened grows out of the plate. */
  private growth: { top: number; t0: number } | null = null;

  private startGrowth(items: Item[]) {
    const top = Math.max(...items.map((i) => itemBox(i).max[2]));
    if (calm.matches || !(top > 0)) return;
    this.growth = { top, t0: 0 };
    GROWN.value = top * 0.1;
  }

  private grow(now: number, growth: NonNullable<Viewer['growth']>) {
    // From its first frame on, however long the graphics card took for that.
    growth.t0 ||= now;
    const t = (now - growth.t0) / 620;
    GROWN.value = growth.top * (0.1 + 0.95 * (1 - (1 - Math.min(t, 1)) ** 2));
    if (t >= 1) {
      this.growth = null;
      this.syncModels(app());
    }
    this.invalidate();
  }

  /** Has the graphics card ready before the first model comes, which then shows sooner. */
  private warmUp() {
    const stage = new THREE.Group();
    for (const growing of [true, false]) {
      const layers: [number, number] = [0.2, 0.2];
      const material = materialFor({ color: '#ffffff', type: 'part', look: '', layers, growing });
      stage.add(new THREE.Mesh(new THREE.BufferGeometry(), material));
    }
    this.renderer.compileAsync(stage, this.camera, this.scene).catch(() => {});
  }

  /** Of what will be printed, up to the layer that is shown. */
  private castShadows() {
    this.models.updateMatrixWorld();
    const bodies: Body[] = [];
    for (const { item, parts } of this.shown.values()) {
      if (!item.printable) continue;
      for (const part of item.parts) {
        const solid = part.type === 'part' && parts.get(part.id)?.object;
        if (solid) bodies.push({ geometry: solid.geometry, matrix: solid.matrixWorld });
      }
    }
    const { width, depth } = this.size;
    const top = this.paths.object.visible ? this.paths.top : this.growth ? GROWN.value : 1e4;
    // With very many triangles the shadow comes a little later, so that nothing stutters.
    if (this.shade.update(this.renderer, bodies, width, depth, top)) return;
    clearTimeout(this.late);
    this.late = setTimeout(() => this.invalidate(), 60);
  }
  private late: ReturnType<typeof setTimeout> | undefined;

  setInset(bottom: number, side = this.side) {
    if (Math.abs(bottom - this.inset) < 2 && side === this.side) return;
    this.inset = bottom;
    this.side = side;
    this.resize();
    if (!this.framed) return;
    const { ids, way } = this.framed;
    const here = itemsOn(app().project, app().plate);
    const left = here.filter((i) => ids.includes(i.id));
    this.aim(left.length ? left : here, way, true);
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
    if (opened) this.startGrowth(itemsOn(s.project, s.plate));
    if (
      !before ||
      s.project !== before.project ||
      s.plate !== before.plate ||
      s.selection !== before.selection ||
      s.part !== before.part ||
      s.mode !== before.mode ||
      s.tool !== before.tool ||
      s.peek !== before.peek ||
      s.paint.layer !== before.paint.layer ||
      s.results !== before.results ||
      s.live !== before.live
    )
      this.syncModels(s);
    this.syncCut(s, before);
    this.spotter.sync(s);
    this.syncPaths(s, before);
    if (
      !before ||
      s.selection !== before.selection ||
      s.part !== before.part ||
      s.project !== before.project ||
      s.mode !== before.mode ||
      s.tool !== before.tool
    )
      this.syncSelection(s);
    this.tower.set(
      s.mode === 'prepare' ? (s.towers[s.plate] ?? null) : null,
      s.project.filaments.map((f) => f.color),
    );
    if (opened || (before && s.plate !== before.plate))
      this.aim(itemsOn(s.project, s.plate), this.facing(), true);
    else if (before && s.project !== before.project) this.lookAtNew(s, before);
    this.invalidate();
  }

  /** Brings everything on the plate into view with what is new, unless someone sees that already. */
  private lookAtNew(s: State, before: State) {
    const known = new Set(before.project.items.map((i) => i.id));
    const here = itemsOn(s.project, s.plate);
    const fresh = here.filter((i) => !known.has(i.id));
    if (fresh.length && (this.framed || !this.shows(this.around(fresh))))
      this.aim(here, this.facing(), true);
  }

  private syncModels(s: State) {
    this.models.visible = !(s.mode === 'preview' && shownPreview(s));
    const ghost = s.mode === 'preview';
    const layer = s.tool === 'paint' ? s.paint.layer : 'color';
    const inks = inksOf(s.project, layer);
    const filaments = s.project.filaments.map((f) => f.color).join();
    const { schema, catalog } = s;
    const config = schema && catalog ? configOf(schema, catalog, s.project) : {};
    const bands = schema && catalog ? bandsOf(s.project, s.plate, schema, catalog) : '';
    this.bands = bands;
    this.layersOf = (item) => {
      if (s.project.adaptive !== undefined || item.layerHeights) return;
      const { first, even } = limitsFor({ ...config, ...item.settings });
      return [first, even];
    };
    const growing = !!this.growth;
    const least = layer === 'support' ? `~${num(config.support_threshold_angle) || 30}` : '';
    const bare = layer === 'color' ? '' : BARE + least;
    const { least: thin, most: thick } = limitsFor(config);
    const tintOf = (item: Item) =>
      s.peek && !ghost && schema && catalog
        ? BARE + tintBy(item.id, endsOf(item, s.project, schema, catalog), [thin, thick])
        : '';
    // Whoever paints, or looks for a side to lay flat, means the surface of the print.
    const strengthening = s.tool === 'strengthen';
    const surface = s.tool === 'paint' || s.tool === 'face' || strengthening;
    const gone = new Set(this.shown.keys());
    for (const item of itemsOn(s.project, s.plate)) {
      gone.delete(item.id);
      const look: Look = ghost
        ? 'ghost'
        : !item.printable
          ? 'skipped'
          : isOutside(item, this.size)
            ? 'outside'
            : '';
      const inside = this.through || s.selection.includes(item.id) ? (s.part ?? 'all') : '';
      const old = this.shown.get(item.id);
      const now = old?.item === item ? old.now : item;
      // Strong spots are hatched where they meet the surface, not shown as bodies.
      const spots = inside || strengthening ? marksOf(now, s.part) : [];
      const marks = strengthening || spots.length ? markOn(item.id, spots) : '';
      const tint = tintOf(item);
      const layers = this.layersOf(item);
      const key = [
        look,
        layer,
        filaments,
        bands,
        bare,
        tint,
        surface,
        marks,
        inside,
        this.through,
        layers,
        growing,
      ].join('|');
      if (old && old.item === item && old.key === key) continue;
      const group = old?.group ?? new THREE.Group();
      const parts = old?.parts ?? new Map<string, PartView>();
      if (!old) {
        group.matrixAutoUpdate = false;
        group.userData.id = item.id;
        this.models.add(group);
      }
      const left = new Set(parts.keys());
      for (const [rank, part] of item.parts.entries()) {
        left.delete(part.id);
        let view = parts.get(part.id);
        if (view?.mesh !== part.mesh) {
          view?.dispose();
          view = new PartView(part);
          parts.set(part.id, view);
          group.add(view.object);
        }
        const coat = this.painter.coatOf(part, layer);
        const solid = part.type === 'part';
        const spot = !solid && isSpot(part);
        const shine = inside && (part.id === inside ? 'chosen' : 'seen');
        const color = tint || bare || colorOf(s.project, item, part) + bands;
        view.show(part, {
          color,
          look: solid ? look : look || shine,
          coat,
          inks: tint ? () => tint : inks,
          rank,
          layers,
          growing,
          marks: solid ? marks : '',
        });
        view.object.visible = solid || this.through || (!surface && (!spot || part.id === inside));
      }
      for (const id of left) {
        parts.get(id)!.dispose();
        parts.delete(id);
      }
      this.shown.set(item.id, { item, now, group, parts, marks, key });
      this.preview(now);
    }
    for (const id of gone) {
      const { group, parts } = this.shown.get(id)!;
      for (const view of parts.values()) view.dispose();
      this.models.remove(group);
      this.shown.delete(id);
    }
  }

  /** For a picture: whatever is inside of the objects shines through. */
  private through = false;
  /** What `bandsOf` said last. */
  private bands = '';
  /** The layers of an object, to show their lines; nothing where they are not all as high. */
  private layersOf: (item: Item) => [number, number] | undefined = () => undefined;

  /** An object that is about to be cut is shown by the cut view instead. */
  private syncCut(s: State, before: State | null) {
    const item = cutting(s);
    for (const entry of this.shown.values()) entry.group.visible = entry.item.id !== item?.id;
    if (!item && before?.tool !== 'cut') return;
    const { project, cut } = s;
    this.cutter.set(
      item,
      cut,
      item && cutFace(item, cut).fitted,
      {
        key: `${project.filaments.map((f) => f.color)}${this.bands}`,
        dress: (part) => ({
          color: colorOf(project, item!, part) + this.bands,
          look: '',
          coat: this.painter.coatOf(part, 'color'),
          inks: inksOf(project, 'color'),
          rank: item!.parts.indexOf(part),
          layers: this.layersOf(item!),
        }),
      },
      item ? `${round(cutRange(item, cut).at, 0.1)} mm` : '',
    );
    if (!item || this.turn.dragging) return;
    if (!cut.tilted) return void this.turn.detach();
    this.pivot.position.fromArray(cut.plane.point);
    this.pivot.quaternion.fromArray(rotationBetween([0, 0, 1], cut.plane.normal));
    this.turn.attach(this.pivot);
  }

  /** Shows an object with all its parts and marks somewhere, also before the project knows of it. */
  private preview(now: Item) {
    const entry = this.shown.get(now.id);
    if (!entry) return;
    entry.now = now;
    entry.group.matrix.fromArray(matrixOf(now.position, now.rotation, now.scale));
    entry.group.matrixWorldNeedsUpdate = true;
    for (const part of now.parts) entry.parts.get(part.id)?.place(part);
    if (entry.marks) markOn(now.id, marksOf(now, app().part));
    this.invalidate();
  }

  /** Shows objects as the project has them. */
  private restore(ids: string[]) {
    const s = app();
    for (const item of s.project.items) if (ids.includes(item.id)) this.preview(item);
    this.syncSelection(s);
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
    const strengthening = s.mode === 'prepare' && s.tool === 'strengthen';
    const cut = !!cutting(s);
    this.canvas.style.cursor = painting ? 'crosshair' : '';
    // With paint on the left button, the right one turns.
    this.controls.mouseButtons.RIGHT = painting ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
    this.controls.touches.TWO = painting ? THREE.TOUCH.DOLLY_ROTATE : THREE.TOUCH.DOLLY_PAN;
    if (!painting) this.endStroke();
    this.brackets.visible = items.length > 0 && !painting && !cut && !strengthening;
    this.turn.setSpace(cut ? 'local' : 'world');
    this.turn.showZ = !cut;
    const [x, y, z] = cut ? [this.ink, this.ink, this.ink] : RINGS;
    this.turn.setColors(x, y, z, HELD);
    const chosen = painting || strengthening ? null : this.chosen(s);
    if (!chosen) this.grips.show(null);
    this.brackets.material.depthTest = !chosen;
    this.surround(items, chosen);
    const one = items.length === 1 && s.tool === 'rotate' ? items[0] : null;
    if (one) {
      this.pivot.quaternion.fromArray(chosen ? [0, 0, 0, 1] : one.rotation);
      this.turn.attach(this.pivot);
    } else if (!cut) this.turn.detach();
    this.spot.visible = false;
  }

  /** Puts brackets, grips and rings around the selection, which may be on its way. */
  private surround(items: Item[], chosen: Chosen | null, by: Vec3 = [0, 0, 0]) {
    const turning = app().tool === 'rotate';
    const frame = chosen && frameOf(chosen.item, chosen.part);
    const there = (at: Vec3) => at.map((v, i) => v + by[i]) as Vec3;
    if (frame)
      this.showFrame(turning ? null : { ...frame, center: there(frame.center) }, chosen.part);
    else if (items.length) this.drawBrackets(items, by);
    if (turning && items.length === 1)
      this.pivot.position.fromArray(there(frame?.center ?? items[0].position));
  }

  /** The selected part of the one selected object. */
  private chosen(s = app()): Chosen | null {
    if (s.mode !== 'prepare' || !s.part || s.selection.length !== 1) return null;
    const item = s.project.items.find((i) => i.id === s.selection[0] && i.plate === s.plate);
    const part = item?.parts.find((p) => p.id === s.part);
    return item && part ? { item, part } : null;
  }

  /** Brackets around a part and something to grab it by; without a frame only the brackets go. */
  private showFrame(frame: Frame | null, part: Part) {
    this.brackets.visible = !!frame;
    this.grips.show(frame, part.type !== 'part' || !!shapeOf(getMesh(part.mesh)));
    if (frame) this.drawCorners([frame]);
    this.invalidate();
  }

  private drawBrackets(items: Item[], shift: Vec3 = [0, 0, 0]) {
    this.drawCorners(
      items.map((item) => {
        const b = itemBox(item);
        const min = b.min.map((v, i) => v - 1 + shift[i]);
        const max = b.max.map((v, i) => v + 1 + shift[i]);
        min[2] = Math.max(min[2], 0.05);
        return {
          center: min.map((v, i) => (v + max[i]) / 2) as Vec3,
          size: min.map((v, i) => max[i] - v) as Vec3,
          sides: AXES,
        };
      }),
    );
  }

  private drawCorners(boxes: Array<Pick<Frame, 'center' | 'size' | 'sides'>>) {
    const points: number[] = [];
    for (const { center, size, sides } of boxes) {
      const arm = Math.min(10, ...size.map((v) => v / 4));
      const at = (along: number[]) =>
        center.map((c, i) => c + along.reduce((sum, v, k) => sum + v * sides[k][i], 0));
      for (let corner = 0; corner < 8; corner++) {
        const along = size.map((v, k) => ((corner >> k) & 1 ? v : -v) / 2);
        for (let k = 0; k < 3; k++) {
          const to = along.slice();
          to[k] += (corner >> k) & 1 ? -arm : arm;
          points.push(...at(along), ...at(to));
        }
      }
    }
    this.brackets.geometry.dispose();
    this.brackets.geometry = new THREE.BufferGeometry();
    this.brackets.geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  }

  private ink = '#ffffff';

  /** `color` stands out from the background. */
  setInk(color: string) {
    this.ink = color;
    this.brackets.material.color.set(color);
    this.spot.material.color.set(color);
    this.painter.object.material.color.set(color);
    this.cutter.setInk(color);
    this.syncSelection(app());
    this.invalidate();
  }

  // ---- the camera ----

  view(name: View, animate = true) {
    this.aim(this.focus(), new THREE.Vector3(...DIRECTIONS[name]).normalize(), animate);
  }

  /** Brings the selection, or everything on the plate, into view. */
  lookAt() {
    this.aim(this.focus(), this.facing(), true);
  }

  private focus(): Item[] {
    const s = app();
    const here = itemsOn(s.project, s.plate);
    const picked = here.filter((i) => s.selection.includes(i.id));
    return picked.length ? picked : here;
  }

  /** The way from what the camera looks at to the camera, also when it is still on its way there. */
  private facing(): THREE.Vector3 {
    return this.framed?.way ?? this.camera.position.clone().sub(this.controls.target).normalize();
  }

  /** The box around some objects, or the empty plate. */
  private around(items: Item[]): THREE.Box3 {
    const box = new THREE.Box3();
    for (const i of items) {
      const b = itemBox(i);
      box.expandByPoint(new THREE.Vector3(...b.min)).expandByPoint(new THREE.Vector3(...b.max));
    }
    const { width, depth } = this.size;
    if (box.isEmpty()) box.set(new THREE.Vector3(), new THREE.Vector3(width, depth, 0));
    return box;
  }

  /** The share of the view that text and panels leave free. */
  private room() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    return {
      up: Math.max(0.35, 1 - this.inset / (h || 1)),
      across: Math.max(0.3, 1 - this.side / (w || 1)),
    };
  }

  /**
   * How far away the camera has to be, looking `way` at the middle of a box, to see all of it. Things
   * that are smaller than `least` stay small, so that one sees how small they are.
   */
  private distanceFor(box: THREE.Box3, way: THREE.Vector3, room = this.room(), least = 26): number {
    const tan = Math.tan((this.camera.fov * Math.PI) / 360);
    const up = tan * room.up;
    const across = tan * room.across * this.camera.aspect;
    let distance = least / Math.sin(Math.atan(Math.min(up, across)));
    const right = new THREE.Vector3().crossVectors(this.camera.up, way).normalize();
    const top = new THREE.Vector3().crossVectors(way, right);
    const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    for (let corner = 0; corner < 8; corner++) {
      const c = new THREE.Vector3(
        corner & 1 ? half.x : -half.x,
        corner & 2 ? half.y : -half.y,
        corner & 4 ? half.z : -half.z,
      );
      const need = Math.max(Math.abs(c.dot(right)) / across, Math.abs(c.dot(top)) / up);
      distance = Math.max(distance, c.dot(way) + need * 1.12);
    }
    return distance;
  }

  /** Whether all of a box is in the part of the view that text and panels leave free. */
  private shows(box: THREE.Box3): boolean {
    const camera = this.camera.clone();
    if (this.flight) {
      camera.position.copy(this.flight.to);
      camera.lookAt(this.flight.look);
    }
    camera.updateMatrixWorld();
    const { up, across } = this.room();
    for (let corner = 0; corner < 8; corner++) {
      const { x, y, z } = new THREE.Vector3(
        corner & 1 ? box.max.x : box.min.x,
        corner & 2 ? box.max.y : box.min.y,
        corner & 4 ? box.max.z : box.min.z,
      ).project(camera);
      if (x < -1 || x > 2 * across - 1 || y > 1 || y < 1 - 2 * up || z > 1) return false;
    }
    return true;
  }

  private aim(items: Item[], way: THREE.Vector3, animate: boolean) {
    const box = this.around(items);
    const center = box.getCenter(new THREE.Vector3());
    this.framed = { ids: items.map((i) => i.id), way: way.clone() };
    const to = center.clone().addScaledVector(way, this.distanceFor(box, way));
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
  private press: {
    x: number;
    y: number;
    hit: string | null;
    add: boolean;
    /** The object was selected before. */
    known: boolean;
  } | null = null;

  /** The selected part while it follows the pointer: all of it, or with a grip one of its sides. */
  private shaping: {
    item: Item;
    part: Part;
    frame: Frame;
    grip: Grip | null;
    from: THREE.Vector3;
    /** Which way a grip goes, and where on that way it was taken. */
    way: THREE.Vector3;
    start: number;
    to: { center: Vec3; size?: Vec3 } | null;
    merge: string;
  } | null = null;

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

  /** Everything under the pointer, the nearest first. */
  private hits(e: { clientX: number; clientY: number }) {
    if (!this.models.visible) return [];
    this.aimRay(e);
    return this.ray.intersectObject(this.models, true);
  }

  /** The line of sight through a point on the screen. */
  rayAt = (e: { clientX: number; clientY: number }): THREE.Ray => {
    this.aimRay(e);
    return this.ray.ray;
  };

  /** The parts under the pointer, the nearest first: which point, and where its surface faces there. */
  hitsAt = (e: { clientX: number; clientY: number }): Hit[] =>
    this.hits(e).map((hit) => ({
      item: hit.object.parent!.userData.id as string,
      part: hit.object.userData.part as string,
      point: hit.point,
      normal: hit
        .face!.normal.clone()
        .applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)),
      facet: hit.faceIndex ?? 0,
    }));

  hit = (e: { clientX: number; clientY: number }): Hit | null => this.hitsAt(e)[0] ?? null;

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
    if (s.tool === 'strengthen') {
      if (!e.isPrimary || !this.spotter.down(e)) return;
      this.controls.enabled = false;
      this.canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (cutting(s)) {
      const on = this.onCut(e);
      this.pressed = { x: e.clientX, y: e.clientY, at: on?.near ?? -1, moved: false };
      if (this.pressed.at < 0) return;
      this.controls.enabled = false;
      this.canvas.setPointerCapture(e.pointerId);
      return;
    }
    const hit = this.hit(e);
    if (this.grabTower(e, hit?.point)) return;
    this.press = {
      x: e.clientX,
      y: e.clientY,
      hit: hit?.item ?? null,
      add: e.shiftKey || e.metaKey || e.ctrlKey,
      known: !!hit && s.selection.includes(hit.item),
    };
    if ((!s.tool || s.tool === 'move') && !this.press.add && this.takePart(e)) return;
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
    if (cutting(s)) return this.overCut(e);
    if (s.tool === 'strengthen' && s.mode === 'prepare') return this.spotter.move(e);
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
    if (!e.buttons && !s.tool && s.part) {
      this.canvas.style.cursor = this.overPart(e) ? 'move' : '';
      return;
    }
    const d = this.drag;
    if (!this.press || (!d && !this.shaping)) return;
    const still = Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) < 4;
    if (this.shaping) {
      if (!still || this.shaping.to) this.shapePart(e);
      return;
    }
    if (!d || (!d.moved && still)) return;
    d.moved = true;
    this.aimRay(e);
    const at = this.ray.ray.intersectPlane(d.plane, new THREE.Vector3());
    if (!at) return;
    d.by.copy(at).sub(d.from).setZ(0);
    const reach = Math.max(this.size.width, this.size.depth);
    d.by.clampLength(0, reach * 2);
    for (const item of d.items) this.preview(this.shifted(item, d.by));
    this.surround(d.items, this.chosen(), d.by.toArray());
  }

  private shifted = (i: Item, by: THREE.Vector3): Item => ({
    ...i,
    position: [i.position[0] + by.x, i.position[1] + by.y, i.position[2]],
  });

  private leave() {
    if (!this.stroking) this.painter.cancel();
    this.cutter.hint(null);
    this.spotter.hint(null);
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
    if (this.pressed) return this.leaveCut(e);
    if (app().tool === 'strengthen' && app().mode === 'prepare') {
      this.controls.enabled = true;
      return this.spotter.up(e);
    }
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
    if (this.shaping) return this.leavePart();
    if (drag) this.controls.enabled = true;
    if (drag?.moved) {
      const merge = `drag${e.timeStamp}`;
      for (const item of drag.items)
        act(placeObject({ id: item.id, position: this.shifted(item, drag.by).position, merge }));
      settle();
      this.restore(drag.ids);
      return;
    }
    if (!press || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) return;
    const s = app();
    if (s.tool === 'face' && press.hit) {
      const hit = this.hit(e);
      if (!hit) return;
      act(layFlat({ objects: [hit.item], face_down: hit.normal.toArray() as Vec3 }));
      set({ tool: null });
      return;
    }
    if (!press.hit) {
      if (s.selection.length || s.tool) set({ selection: [], part: null, tool: null });
      return;
    }
    if (!press.add && !s.tool && s.selection.length === 1) this.choose(e, press.hit, press.known);
    if (press.add) {
      const on = s.selection.includes(press.hit);
      const next = on ? s.selection.filter((i) => i !== press.hit) : [...s.selection, press.hit];
      act(selectObjects({ objects: next }));
    }
  }

  /** A click on an object that is selected already goes on to the area that shines through there. */
  private choose(e: PointerEvent, object: string, known: boolean) {
    const s = app();
    const item = s.project.items.find((i) => i.id === object);
    const under = this.hits(e).flatMap((h) =>
      h.object.parent?.userData.id === object
        ? (item?.parts.filter((p) => p.id === h.object.userData.part) ?? [])
        : [],
    );
    const [first] = under;
    if (!item || !first) return;
    const area = under.find((p) => p.type !== 'part');
    // Whoever is among the parts of an object already goes from one to the next.
    const next = first.type !== 'part' || !known ? first : (area ?? (s.part ? first : null));
    const alone = next?.type === 'part' && (!s.part || solids(item) < 2);
    if (next && !alone) set(picked(next));
    else set({ part: null });
  }

  /** A double click on an object made of several parts selects the one that was hit. */
  private enter(e: MouseEvent): boolean {
    const s = app();
    const hit = s.mode === 'prepare' && !s.tool ? this.hit(e) : null;
    const item = s.project.items.find((i) => i.id === hit?.item);
    if (!hit || !item || solids(item) < 2) return false;
    set({ selection: [item.id], part: hit.part });
    return true;
  }

  // ---- a cut that is being set up ----

  private sliding: { from: THREE.Vector3; way: THREE.Vector3; start: number; at: number } | null =
    null;
  /** Where the pointer went down, and on which connector. */
  private pressed: { x: number; y: number; at: number; moved: boolean } | null = null;

  private takeCut(e: PointerEvent) {
    const item = cutting();
    if (!item) return;
    this.flight = null;
    const from = this.cutter.grip.clone();
    const way = new THREE.Vector3(...app().cut.plane.normal);
    const start = this.along(e, from, way) ?? 0;
    this.sliding = { from, way, start, at: cutRange(item, app().cut).at };
  }

  private slideCut(e: PointerEvent) {
    const d = this.sliding;
    const item = cutting();
    const t = d && this.along(e, d.from, d.way);
    if (!item || !d || t === null) return;
    const { min, max } = cutRange(item, app().cut);
    const pixel = this.pixel(this.camera.position.distanceTo(d.from));
    const to = d.at + t - d.start;
    const middle = e.shiftKey ? null : pull(to, [(min + max) / 2], 7 * pixel);
    moveCut(middle ?? round(to, e.shiftKey || pixel < 0.05 ? 0.1 : 0.5));
  }

  /** What of the cut face is under the pointer: a place, and the number of the connector there, or -1. */
  private onCut(e: PointerEvent): { place: Place; near: number; solid: boolean } | null {
    const item = cutting();
    if (!item) return null;
    this.aimRay(e);
    const place = this.cutter.under(this.ray.ray);
    if (!place) return null;
    const { section, fitted } = cutFace(item, app().cut);
    const pixel = this.pixel(this.ray.ray.origin.distanceTo(this.cutter.grip));
    const reach = (e.pointerType === 'touch' ? 20 : 9) * pixel;
    let [near, least] = [-1, Math.max(fitted?.radius ?? 0, reach)];
    fitted?.places.forEach(([x, y], i) => {
      const d = Math.hypot(x - place[0], y - place[1]);
      if (d <= least) [near, least] = [i, d];
    });
    return { place, near, solid: !!partAt(section, place) };
  }

  private overCut(e: PointerEvent) {
    const on = this.onCut(e);
    const { pressed } = this;
    const item = cutting();
    const fitted = item && cutFace(item, app().cut).fitted;
    if (pressed) {
      if (Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) >= 4) pressed.moved = true;
      if (pressed.at < 0 || !pressed.moved || !on || !fitted) return;
      // Where it doesn't fit it stays behind.
      const place = on.place.map((v) => round(v, 0.1)) as Place;
      placeConnectors(fitted.places.map((p, i) => (i === pressed.at ? place : p)));
      return;
    }
    if (e.buttons) return;
    const free = !!on?.solid && on.near < 0 && !!fitted;
    this.cutter.hint(free ? on.place : null);
    this.canvas.style.cursor = on && on.near >= 0 ? 'grab' : free ? 'copy' : '';
    this.invalidate();
  }

  private leaveCut(e: PointerEvent) {
    const { at, moved } = this.pressed!;
    this.pressed = null;
    if (at >= 0) this.controls.enabled = true;
    const item = cutting();
    const fitted = item && cutFace(item, app().cut).fitted;
    if (moved || !fitted) return;
    if (at >= 0) placeConnectors(fitted.places.filter((_, i) => i !== at));
    else {
      const on = this.onCut(e);
      if (!on?.solid) return;
      const place = on.place.map((v) => round(v, 0.1)) as Place;
      if (!placeConnectors([...fitted.places, place]))
        notify('There isn’t enough room for a connector of this size.', { error: true });
    }
  }

  // ---- the selected part ----

  private overPart(e: { clientX: number; clientY: number }): THREE.Vector3 | null {
    const c = this.chosen();
    const view = c && this.partView(c.item.id, c.part.id);
    if (!view) return null;
    this.aimRay(e);
    return this.ray.intersectObject(view.object, false)[0]?.point ?? null;
  }

  /** Starts to move the selected part over the plate, also when something else is in front of it. */
  private takePart(e: PointerEvent): boolean {
    const at = this.overPart(e);
    if (!at) return false;
    this.shape(null, at, new THREE.Vector3(), 0, e);
    this.canvas.setPointerCapture(e.pointerId);
    return true;
  }

  private takeGrip(grip: Grip, e: PointerEvent) {
    const c = this.chosen();
    if (!c) return;
    this.flight = null;
    const { center, size, sides } = frameOf(c.item, c.part);
    const side = new THREE.Vector3(...sides[grip.axis]).multiplyScalar(grip.end);
    const from = new THREE.Vector3(...center).addScaledVector(side, size[grip.axis] / 2);
    const way = grip.lift ? new THREE.Vector3(0, 0, 1) : side;
    this.shape(grip, from, way, this.along(e, from, way) ?? 0, e);
  }

  private shape(
    grip: Grip | null,
    from: THREE.Vector3,
    way: THREE.Vector3,
    start: number,
    e: PointerEvent,
  ) {
    const c = this.chosen()!;
    const frame = frameOf(c.item, c.part);
    this.controls.enabled = false;
    this.shaping = { ...c, frame, grip, from, way, start, to: null, merge: `part${e.timeStamp}` };
  }

  /** How far along a line the pointer is: where the two come closest. */
  private along(e: PointerEvent, from: THREE.Vector3, way: THREE.Vector3): number | null {
    this.aimRay(e);
    const { origin, direction } = this.ray.ray;
    const b = way.dot(direction);
    const apart = 1 - b * b;
    if (apart < 0.002) return null;
    const w = from.clone().sub(origin);
    return (b * direction.dot(w) - way.dot(w)) / apart;
  }

  private shapePart(e: PointerEvent) {
    const d = this.shaping;
    if (!d) return;
    const { center, size, sides } = d.frame;
    const eye = this.camera.position.distanceTo(d.from);
    const reach = e.shiftKey ? 0 : 7 * this.pixel(eye);
    // The whole object, if this part isn't what decides how large it is.
    const box = d.part.type === 'part' ? null : itemBox(d.item);
    if (d.grip && !d.grip.lift) {
      const { axis, end } = d.grip;
      const t = this.along(e, d.from, d.way);
      if (t === null) return;
      const step = e.shiftKey || this.pixel(eye) < 0.05 ? 0.1 : 0.5;
      const by = t - d.start;
      const full = (n: number) => Math.max(0.2, n);
      let next = full(round(size[axis] + by * (e.altKey ? 2 : 1), step));
      const straight = Math.abs(sides[axis][axis]) > 0.9999;
      if (straight && !e.altKey) {
        const face = d.from.getComponent(axis) + by * end;
        const at = pull(face, [...(box ? [box.min[axis], box.max[axis]] : []), 0], reach);
        if (at !== null) next = full((at - center[axis]) * end + size[axis] / 2);
      }
      const shift = e.altKey ? 0 : ((next - size[axis]) / 2) * end;
      d.to = {
        size: size.map((v, i) => (i === axis ? next : v)) as Vec3,
        center: center.map((v, i) => v + sides[axis][i] * shift) as Vec3,
      };
    } else {
      let by: Vec3;
      if (d.grip) {
        const t = this.along(e, d.from, d.way);
        if (t === null) return;
        by = [0, 0, t - d.start];
      } else {
        this.aimRay(e);
        const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -d.from.z);
        const at = this.ray.ray.intersectPlane(plane, new THREE.Vector3());
        if (!at) return;
        const far = Math.max(this.size.width, this.size.depth);
        by = at.sub(d.from).setZ(0).clampLength(0, far).toArray() as Vec3;
      }
      d.to = {
        center: center.map((c, i) => {
          if (!by[i]) return c;
          // Middle to middle, and side to side.
          const half = sides.reduce((sum, way, k) => sum + Math.abs(way[i]) * size[k], 0) / 2;
          const marks = box
            ? [(box.min[i] + box.max[i]) / 2, box.min[i] + half, box.max[i] - half]
            : [];
          if (i === 2) marks.push(half);
          return pull(c + by[i], marks, reach) ?? round(c + by[i], 0.1);
        }) as Vec3,
      };
    }
    const { item, part, to, merge } = d;
    if (part.type !== 'part') {
      act(placePart({ object: item.id, part: part.id, ...to, merge }));
      return;
    }
    // Where a printed part ends up may lift the whole object, so that waits until it is let go.
    const parts = reshaped(item, part, to);
    this.preview({ ...item, parts });
    const next = parts[item.parts.indexOf(part)];
    this.showFrame(frameOf(item, next), next);
  }

  private leavePart() {
    const d = this.shaping;
    if (!d) return;
    this.shaping = null;
    this.press = null;
    this.controls.enabled = true;
    if (d.to && d.part.type === 'part')
      act(placePart({ object: d.item.id, part: d.part.id, ...d.to }));
    settle();
    this.restore([d.item.id]);
  }

  private nudge(grip: Grip, by: number) {
    const c = this.chosen();
    if (!c) return;
    const { center, size, sides } = frameOf(c.item, c.part);
    const { axis, end, lift } = grip;
    const next = size.map((v, i) => (i === axis && !lift ? Math.max(0.2, v + by) : v)) as Vec3;
    const shift = lift ? by : ((next[axis] - size[axis]) / 2) * end;
    const way = lift ? AXES[2] : sides[axis];
    act(
      placePart({
        object: c.item.id,
        part: c.part.id,
        center: center.map((v, i) => v + way[i] * shift) as Vec3,
        ...(lift ? {} : { size: next }),
        merge: `nudge${axis}${end}${lift}`,
      }),
    );
  }

  private cancelDrag() {
    if (this.stroking) this.endStroke();
    if (this.spotter.cancel()) this.controls.enabled = true;
    if (this.pressed) {
      this.pressed = null;
      this.controls.enabled = true;
    }
    if (this.shaping) {
      const { id } = this.shaping.item;
      this.shaping = null;
      this.controls.enabled = true;
      settle();
      this.restore([id]);
    }
    if (this.towerDrag) {
      this.towerDrag = null;
      this.tower.move(0, 0);
      this.controls.enabled = true;
    }
    if (!this.drag) return;
    const { ids } = this.drag;
    this.drag = null;
    this.press = null;
    this.controls.enabled = true;
    this.restore(ids);
  }

  private previewTurn() {
    const [id] = app().selection;
    const entry = this.shown.get(id);
    if (!entry) return;
    this.turn.rotationSnap = keys.shift ? null : THREE.MathUtils.degToRad(5);
    if (cutting()) {
      const way = new THREE.Vector3(0, 0, 1).applyQuaternion(this.pivot.quaternion);
      return turnCut(way.toArray() as Vec3, true);
    }
    const turn = this.pivot.quaternion.toArray() as Quat;
    const c = this.chosen();
    if (c) return this.preview({ ...c.item, parts: reshaped(c.item, c.part, { turn }) });
    this.preview({ ...entry.item, rotation: turn });
    this.brackets.visible = false;
  }

  private commitTurn() {
    const [id] = app().selection;
    if (!id) return;
    if (cutting()) return this.syncCut(app(), null);
    const turn = this.pivot.quaternion.toArray() as Quat;
    const c = this.chosen();
    if (c) act(placePart({ object: id, part: c.part.id, turn }));
    else act(placeObject({ id, rotation: turn }));
    this.restore([id]);
  }

  /**
   * A picture for someone who isn't in front of the screen: of a place, or of all that is on the plate.
   * It is over before the browser shows the next frame, so the user doesn't notice. Nothing moves in a
   * tab in the background, so what is on its way counts as there.
   */
  async picture(from: View | 'user', place?: { center: Vec3; size: number }): Promise<Blob> {
    const { camera, controls, flight } = this;
    const before = {
      position: camera.position.clone(),
      turn: camera.quaternion.clone(),
      target: controls.target.clone(),
      near: camera.near,
      far: camera.far,
    };
    const out = document.createElement('canvas');
    [out.width, out.height] = PICTURE;
    const page = out.getContext('2d')!;
    this.growth = null;
    this.through = from !== 'user';
    this.syncModels(app());
    try {
      if (flight) this.fly(Number.POSITIVE_INFINITY);
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(out.width, out.height, false);
      camera.aspect = out.width / out.height;
      camera.clearViewOffset();
      const straight = from !== 'user' && from !== 'iso';
      if (straight) camera.fov = STRAIGHT;
      if (from !== 'user') {
        const box = place
          ? new THREE.Box3().setFromCenterAndSize(
              new THREE.Vector3(...place.center),
              new THREE.Vector3().setScalar(place.size),
            )
          : this.around(itemsOn(app().project, app().plate));
        const way = new THREE.Vector3(...DIRECTIONS[from]);
        if (straight && from !== 'top') way.setZ(0);
        way.normalize();
        const least = place ? place.size / 2 : 26;
        const distance = this.distanceFor(box, way, { up: 1, across: 1 }, least);
        box.getCenter(controls.target);
        camera.position.copy(controls.target).addScaledVector(way, distance);
        camera.lookAt(controls.target);
        if (straight) [camera.near, camera.far] = [Math.max(1, distance - 1000), distance + 1000];
      }
      camera.updateProjectionMatrix();
      this.draw();
      const { color, backgroundColor } = getComputedStyle(document.body);
      page.fillStyle = backgroundColor;
      page.fillRect(0, 0, out.width, out.height);
      page.drawImage(this.canvas, 0, 0);
      if (straight) {
        const seen =
          2 * camera.position.distanceTo(controls.target) * Math.tan((STRAIGHT * Math.PI) / 360);
        drawRulers(page, from, controls.target.toArray(), out.height / seen, {
          color,
          backgroundColor,
        });
      }
    } finally {
      camera.fov = WIDE;
      [camera.near, camera.far] = [before.near, before.far];
      camera.position.copy(before.position);
      camera.quaternion.copy(before.turn);
      controls.target.copy(before.target);
      this.flight = flight;
      this.through = false;
      this.syncModels(app());
      this.resize();
      this.draw();
    }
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
let problem: string | null = null;
/** Why there is no view, when the browser can't draw in 3D. All the rest works without one. */
export const viewerProblem = () => problem;

export const mountViewer = (canvas: HTMLCanvasElement): Viewer | null => {
  try {
    current = new Viewer(canvas);
    problem = null;
  } catch (e) {
    console.warn('No view:', e);
    current = null;
    problem = 'This browser can’t draw in 3D, because WebGL is off or missing.';
  }
  return current;
};
export const unmountViewer = () => {
  current?.dispose();
  current = null;
};
