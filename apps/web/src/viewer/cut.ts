/** An object while someone sets up a cut: one half as it is, the other like glass, the cut face between them. */
import { invert, multiply } from '@alpaca/formats';
import * as THREE from 'three';
import { boxOn, type Connectors, connectorMesh } from '../project/cut.ts';
import { itemMatrix, partOnPlate } from '../project/meshes.ts';
import { type Place, type Plane, planeMatrix } from '../project/section.ts';
import type { Cut } from '../project/store.ts';
import type { Item, Part } from '../project/types.ts';
import { handle, overlay } from './grips.ts';
import {
  capFor,
  countersFor,
  geometryOf,
  HALVES,
  HATCH,
  type Half,
  HELPERS,
  inkFor,
} from './model.ts';
import { type Dress, PartView } from './part.ts';

/** How the parts look when nothing is cut. */
export interface Wardrobe {
  /** Changes whenever the rest does. */
  key: string;
  dress(part: Part): Dress;
}

const SIDES = ['above', 'below'] as const;
const other = (half: Half): Half => (half === 'above' ? 'below' : 'above');
/** Millimetres between the object and the frame around the cut. */
const MARGIN = 4;
/** Millimetres from one stripe on the cut to the next. */
const STRIPES = 1.6;

/** Only moves when it is told to, and the pointer goes through it. */
const still = <T extends THREE.Object3D>(o: T): T => {
  o.matrixAutoUpdate = false;
  o.raycast = () => {};
  return o;
};
const put = (o: THREE.Object3D, m: ArrayLike<number>) => {
  o.matrix.fromArray(m);
  o.matrixWorldNeedsUpdate = true;
};
/** From 0, 0 to 1, 1. */
const SQUARE = new THREE.PlaneGeometry(1, 1).translate(0.5, 0.5, 0);

export class CutView {
  readonly object = new THREE.Group();
  /** Where the handle is, in bed coordinates. */
  readonly grip = new THREE.Vector3();
  private item: Item | null = null;
  private plane: Plane | null = null;
  private keep: Cut['keep'] = 'both';
  private wardrobe: Wardrobe | null = null;
  private glass: Half = 'above';
  /** The cut face is turned to the viewer. */
  private open = true;
  private halves = { above: still(new THREE.Group()), below: still(new THREE.Group()) };
  private views: Array<{ part: Part; half: Half; view: PartView }> = [];
  private counters = { above: countersFor('above'), below: countersFor('below') };
  private counting: THREE.Mesh[] = [];
  private caps: THREE.Mesh[] = [];
  private solid = new THREE.Group();
  /** On the plane: left, front, right and back end of the object. */
  private box = [0, 0, 0, 0];
  private rim = still(
    new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ].map(([x, y]) => new THREE.Vector3(x, y, 0)),
      ),
      new THREE.LineBasicMaterial({ transparent: true, opacity: 0.9 }),
    ),
  );
  private sheet = still(
    new THREE.Mesh(
      SQUARE,
      new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0.07,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    ),
  );
  private pins = still(new THREE.Group());
  private fitted: Connectors | null = null;
  private pin = new THREE.MeshStandardMaterial({ roughness: 0.55, flatShading: true });
  private ghost = new THREE.MeshStandardMaterial({
    roughness: 0.55,
    flatShading: true,
    transparent: true,
    opacity: 0.55,
  });
  private hover = still(new THREE.Mesh(new THREE.BufferGeometry(), this.ghost));
  private overlay: HTMLDivElement;
  private slide: HTMLButtonElement;
  private corner = 0;

  constructor(canvas: HTMLCanvasElement, hands: Parameters<typeof handle>[2]) {
    this.sheet.renderOrder = 2;
    this.object.add(this.halves.above, this.halves.below, this.solid);
    this.object.add(this.pins, this.rim, this.sheet);
    this.object.visible = false;
    this.overlay = overlay(canvas);
    this.slide = handle('grip lift slide', 'Move the cut', hands);
    this.overlay.append(this.slide);
  }

  /** Shows where the cut goes, or nothing. `label` stands beside the handle. */
  set(item: Item | null, cut: Cut, fitted: Connectors | null, wardrobe: Wardrobe, label: string) {
    this.object.visible = !!item;
    if (!item) {
      this.clear();
      this.overlay.hidden = true;
      return;
    }
    if (item !== this.item || wardrobe.key !== this.wardrobe?.key) this.build(item, wardrobe);
    this.keep = cut.together ? 'both' : cut.keep;
    if (cut.plane !== this.plane) this.move(cut.plane);
    if (fitted !== this.fitted) this.arrange(fitted);
    this.slide.dataset.label = label;
  }

  setInk(color: string) {
    this.rim.material.color.set(color);
    this.sheet.material.color.set(color);
  }

  private clear() {
    for (const { view } of this.views) view.dispose();
    this.views = [];
    this.solid.clear();
    this.counting = [];
    this.caps = [];
    this.item = null;
    this.plane = null;
    this.arrange(null);
  }

  private build(item: Item, wardrobe: Wardrobe) {
    this.clear();
    this.item = item;
    this.wardrobe = wardrobe;
    for (const half of SIDES) {
      put(this.halves[half], itemMatrix(item));
      for (const part of item.parts) {
        const view = new PartView(part);
        this.halves[half].add(view.object);
        this.views.push({ part, half, view });
      }
    }
    // First what is solid at the cut, each part in its colour, then the holes in it.
    const order: Part['type'][] = ['part', 'negative'];
    order.forEach((type) => {
      for (const part of item.parts.filter((p) => p.type === type)) {
        const at = 10 + this.caps.length * 2;
        for (const k of [0, 1]) {
          const mesh = still(new THREE.Mesh(geometryOf(part.mesh)));
          put(mesh, partOnPlate(item, part));
          mesh.renderOrder = at;
          mesh.userData.k = k;
          this.counting.push(mesh);
        }
        const hole = type === 'negative';
        const color = hole ? HELPERS.negative : wardrobe.dress(part).color;
        const cap = still(new THREE.Mesh(SQUARE, capFor(color, hole)));
        cap.renderOrder = at + 1;
        this.caps.push(cap);
      }
    });
    this.solid.add(...this.counting, ...this.caps);
    const first = item.parts.find((p) => p.type === 'part');
    const ink = inkFor(first ? wardrobe.dress(first).color : '#ffffff');
    this.pin.color.set(ink);
    this.ghost.color.set(ink);
    this.apply();
  }

  /** Dresses both halves, by which of them is like glass. */
  private apply() {
    const { wardrobe, glass } = this;
    if (!wardrobe) return;
    for (const { part, half, view } of this.views)
      view.show(part, { ...wardrobe.dress(part), look: half === glass ? 'ghost' : '', half });
    for (const m of this.counting) m.material = this.counters[other(glass)][m.userData.k];
  }

  private move(plane: Plane) {
    const m = planeMatrix(plane);
    if (plane.normal !== this.plane?.normal) {
      const { min, max } = boxOn(plane, this.item!);
      this.box = [min[0] - MARGIN, min[1] - MARGIN, max[0] + MARGIN, max[1] + MARGIN];
    }
    this.plane = plane;
    HALVES.above.setFromNormalAndCoplanarPoint(
      new THREE.Vector3(...plane.normal),
      new THREE.Vector3(...plane.point),
    );
    HALVES.below.copy(HALVES.above).negate();
    HATCH.set(m[0] + m[4], m[1] + m[5], m[2] + m[6]).setLength(1 / STRIPES);
    const [x0, y0, x1, y1] = this.box;
    const frame = multiply(m, [x1 - x0, 0, 0, 0, 0, y1 - y0, 0, 0, 0, 0, 1, 0, x0, y0, 0, 1]);
    for (const o of [this.rim, this.sheet, ...this.caps]) put(o, frame);
    put(this.pins, m);
  }

  /** Puts the connectors on the cut. */
  private arrange(fitted: Connectors | null) {
    const { radius, depth, shape, type } = this.fitted ?? {};
    const same =
      fitted?.radius === radius &&
      fitted?.depth === depth &&
      fitted?.shape === shape &&
      fitted?.type === type;
    this.fitted = fitted;
    this.pins.clear();
    if (!fitted) return;
    if (!same) {
      this.hover.geometry.dispose();
      const { positions, indices } = connectorMesh(fitted);
      this.hover.geometry = new THREE.BufferGeometry()
        .setAttribute('position', new THREE.BufferAttribute(positions, 3))
        .setIndex(new THREE.BufferAttribute(indices, 1));
    }
    for (const at of fitted.places) {
      const mesh = still(new THREE.Mesh(this.hover.geometry, this.pin));
      put(mesh, new THREE.Matrix4().makeTranslation(at[0], at[1], 0).elements);
      this.pins.add(mesh);
    }
    this.hover.visible = false;
    this.pins.add(this.hover);
  }

  /** A connector that isn't there yet, where a click would put it. */
  hint(at: Place | null) {
    this.hover.visible = !!at && !!this.fitted;
    if (at) put(this.hover, new THREE.Matrix4().makeTranslation(at[0], at[1], 0).elements);
  }

  /** The place on the plane that a ray goes through, while the cut is turned to the viewer. */
  under(ray: THREE.Ray): Place | null {
    if (!this.plane || !this.open) return null;
    const hit = ray.intersectPlane(HALVES.above, new THREE.Vector3());
    if (!hit) return null;
    const m = new THREE.Matrix4().fromArray(invert(planeMatrix(this.plane)));
    const { x, y } = hit.applyMatrix4(m);
    return [x, y];
  }

  /** The half towards the viewer becomes glass, so that the cut is seen; unless only one is kept. */
  turn(camera: THREE.Camera) {
    if (!this.plane) return;
    const near = HALVES.above.distanceToPoint(camera.position) >= 0 ? 'above' : 'below';
    const glass = this.keep === 'both' ? near : other(this.keep);
    this.open = glass === near;
    if (glass === this.glass) return;
    this.glass = glass;
    this.apply();
  }

  /** Follows the camera with the handle, at the corner of the frame furthest to the right. */
  follow(camera: THREE.PerspectiveCamera, width: number, height: number) {
    if (!this.plane) return;
    const m = new THREE.Matrix4().fromArray(planeMatrix(this.plane));
    const flat = (p: THREE.Vector3): [number, number] => {
      const q = p.clone().project(camera);
      return [((q.x + 1) / 2) * width, ((1 - q.y) / 2) * height];
    };
    const [x0, y0, x1, y1] = this.box;
    const corners = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ].map(([x, y]) => new THREE.Vector3(x, y, 0).applyMatrix4(m));
    const right = corners.map((c) => flat(c)[0]);
    // It stays at its corner as long as another one is only a little better.
    const best = right.indexOf(Math.max(...right));
    if (right[best] > right[this.corner] + 12) this.corner = best;
    this.grip.copy(corners[this.corner]);
    const normal = new THREE.Vector3(...this.plane.normal);
    const facing = camera.position.clone().sub(this.grip).normalize().dot(normal);
    // Seen from its end, there is no telling how far the plane is dragged.
    this.slide.hidden = Math.abs(facing) > 0.985;
    const [x, y] = flat(this.grip);
    const [ax, ay] = flat(this.grip.clone().add(normal));
    const inside = (v: number, all: number) => Math.max(30, Math.min(all - 30, v));
    const [px, py] = [inside(x, width), inside(y, height)];
    this.slide.style.translate = `${px.toFixed(1)}px ${py.toFixed(1)}px`;
    this.slide.classList.toggle('flip', px > width - 120);
    this.slide.style.setProperty('--turn', `${Math.atan2(ax - x, y - ay).toFixed(3)}rad`);
    this.overlay.hidden = false;
  }

  dispose() {
    this.clear();
    this.overlay.remove();
  }
}
