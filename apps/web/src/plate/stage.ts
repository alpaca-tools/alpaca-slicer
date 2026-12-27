/** The plate in 3D, as the app shows it, but from what `view_plate` has packed. */
import { type Toolpath, TRAVEL } from '@alpaca/formats';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Preview } from '../engine/preview.ts';
import { BedView } from '../viewer/bed.ts';
import { colorizer } from '../viewer/colors.ts';
import { addLights, type Look, materialFor } from '../viewer/material.ts';
import { type Body, Shade } from '../viewer/shade.ts';
import { ToolpathView } from '../viewer/toolpath.ts';
import { type PlateView, unpackMesh, unpackPath } from './pack.ts';

/** Where one looks from at first. */
const CORNER = new THREE.Vector3(-0.42, -1, 0.62).normalize();
const NEAREST = 8;
const FARTHEST = 2500;
/** Things that are smaller than this stay small, so that one sees how small they are. In mm. */
const LEAST = 26;
/** Painted pieces lie on the body itself, so they have to win by a little. */
const PAINT_LEVEL = 3;

const calm = matchMedia('(prefers-reduced-motion: reduce)');

/** What the lines are: numbers of kinds and of filaments. */
export interface Kinds {
  features: Set<number>;
  tools: Set<number>;
}

function kindsOf({ feature, tool, layerStart, count }: Toolpath): Kinds {
  const kinds: Kinds = { features: new Set(), tools: new Set() };
  for (let i = layerStart[0]; i < count; i++) {
    if (feature[i] === TRAVEL) continue;
    kinds.features.add(feature[i]);
    kinds.tools.add(tool[i]);
  }
  return kinds;
}

const previewOf = (path: Toolpath): Preview => ({ z: path.layerZ, pieces: [{ first: 0, path }] });

/** Lines of these filaments become travel, which nobody sees. */
const without = (path: Toolpath, hidden: Set<string | number>): Toolpath => ({
  ...path,
  feature: path.feature.map((f, i) => (hidden.has(path.tool[i]) ? TRAVEL : f)),
});

export class Stage {
  /** Null until the plate is sliced. */
  readonly path: Toolpath | null;
  readonly kinds: Kinds;
  private canvas: HTMLCanvasElement;
  private view: PlateView;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 1, 6000);
  private controls: OrbitControls;
  private bed = new BedView();
  private shade = new Shade();
  private paths = new ToolpathView();
  private models = new THREE.Group();
  private bodies: Body[] = [];
  private box = new THREE.Box3();
  private frame = 0;
  private top: number | null = null;
  /** Nobody has turned it yet, so it may be put into the middle again. */
  private framed = true;
  private stop: Array<() => void> = [];

  /** Throws where there is no WebGL. */
  constructor(canvas: HTMLCanvasElement, view: PlateView, lost: () => void) {
    this.canvas = canvas;
    this.view = view;
    this.path = view.path ? unpackPath(view.path) : null;
    this.kinds = this.path ? kindsOf(this.path) : { features: new Set(), tools: new Set() };
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setClearColor(0, 0);
    this.camera.up.set(0, 0, 1);
    addLights(this.scene, this.camera);
    this.bed.setShade(this.shade.map);
    this.bed.update(
      { ...view.bed, keepOut: [] },
      view.bed.type,
      this.renderer.capabilities.getMaxAnisotropy(),
    );
    this.paths.object.visible = false;
    this.scene.add(this.bed.object, this.models, this.paths.object);
    this.build();

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = !calm.matches;
    this.controls.dampingFactor = 0.16;
    this.controls.zoomToCursor = true;
    this.controls.minDistance = NEAREST;
    this.controls.maxDistance = FARTHEST;
    this.controls.addEventListener('change', () => this.invalidate());
    this.controls.addEventListener('start', () => {
      this.framed = false;
    });
    const watch = new ResizeObserver(() => this.resize());
    watch.observe(canvas);
    canvas.addEventListener('webglcontextlost', lost);
    this.stop.push(
      () => watch.disconnect(),
      () => canvas.removeEventListener('webglcontextlost', lost),
    );
    this.resize();
  }

  private build() {
    const geometries = this.view.meshes.map((packed) => {
      const { positions, indices } = unpackMesh(packed);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setIndex(new THREE.BufferAttribute(indices, 1));
      return geometry;
    });
    this.view.bodies.forEach(({ mesh, matrix, color, layers, paint = [], ...body }, rank) => {
      const look: Look = body.look ?? '';
      const show = (geometry: THREE.BufferGeometry, color: string, over: number) => {
        // Where parts share a place, the later one is printed, and seen.
        const level = Math.min(rank, 6) * 2 + over;
        const material = materialFor({ color, type: 'part', look, layers, level });
        const object = new THREE.Mesh(geometry, material);
        object.matrixAutoUpdate = false;
        return object;
      };
      const object = show(geometries[mesh], color, 0);
      object.matrix.fromArray(matrix);
      for (const p of paint) object.add(show(geometries[p.mesh], p.color, PAINT_LEVEL));
      this.models.add(object);
      object.updateMatrixWorld(true);
      this.box.expandByObject(object);
      if (look !== 'skipped')
        this.bodies.push({ geometry: object.geometry, matrix: object.matrixWorld });
    });
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    for (const f of this.stop) f();
    this.controls.dispose();
    this.paths.dispose();
    this.shade.dispose();
    this.bed.dispose();
    this.renderer.dispose();
    // A page may only have so many of them, and a chat has many views.
    this.renderer.forceContextLoss();
  }

  private invalidate() {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      // As long as it still turns, this asks for the next one.
      this.controls.update();
      this.draw();
    });
  }

  private draw() {
    const { camera, controls, paths, renderer } = this;
    const { width, depth } = this.view.bed;
    this.bed.light(controls.target, camera.position.distanceTo(controls.target));
    if (paths.object.visible) paths.setRange(0, this.top, 1, camera.position.z < 0);
    this.shade.update(
      renderer,
      this.bodies,
      width,
      depth,
      paths.object.visible ? paths.top : FARTHEST,
    );
    renderer.render(this.scene, camera);
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.framed) this.aim();
    // The canvas is empty now, and must not be seen like that.
    this.draw();
  }

  // ---- what is shown ----

  setNight(night: boolean) {
    this.bed.setNight(night);
    this.invalidate();
  }

  showLayers(on: boolean) {
    this.paths.object.visible = on;
    this.models.visible = !on;
    this.invalidate();
  }

  /** Everything up to this layer, counted from 0. */
  setTop(layer: number) {
    this.top = layer;
    this.invalidate();
  }

  /** What the colours mean, and which of that is left out: kinds of lines by name, filaments by number. */
  setColors(by: 'feature' | 'filament', hidden: Set<string | number>) {
    if (!this.path) return;
    const filaments = by === 'filament';
    const preview = previewOf(filaments ? without(this.path, hidden) : this.path);
    const kinds = filaments ? ['Seam'] : [...hidden].map(String);
    this.paths.setPreview(preview, ['Travel', ...kinds]);
    const colors = this.view.filaments.map((f) => f.color);
    this.paths.setColors(colorizer(preview, by, colors));
    this.invalidate();
  }

  // ---- the camera ----

  /** Everything on the plate, from the corner. */
  reset() {
    this.framed = true;
    this.aim();
    this.invalidate();
  }

  /** To the side and up, in degrees. */
  turn(side: number, up: number) {
    const { camera, controls } = this;
    this.framed = false;
    const way = camera.position.clone().sub(controls.target);
    // Three.js counts angles from the y axis, and here z is up.
    const at = new THREE.Spherical().setFromCartesianCoords(way.x, way.z, -way.y);
    at.theta += THREE.MathUtils.degToRad(side);
    at.phi = THREE.MathUtils.clamp(at.phi - THREE.MathUtils.degToRad(up), 0.01, Math.PI - 0.01);
    const { x, y, z } = new THREE.Vector3().setFromSpherical(at);
    camera.position.copy(controls.target).add(new THREE.Vector3(x, -z, y));
    this.invalidate();
  }

  /** Below 1 it comes closer. */
  zoom(by: number) {
    const { camera, controls } = this;
    this.framed = false;
    const way = camera.position.clone().sub(controls.target);
    way.setLength(THREE.MathUtils.clamp(way.length() * by, NEAREST, FARTHEST));
    camera.position.copy(controls.target).add(way);
    this.invalidate();
  }

  private aim() {
    const center = this.box.getCenter(new THREE.Vector3());
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(CORNER, this.distance());
    this.controls.update();
  }

  /** How far away the camera has to be to see all corners of the box, with some room for the buttons. */
  private distance(): number {
    const up = Math.tan((this.camera.fov * Math.PI) / 360) * 0.86;
    const across = up * this.camera.aspect;
    let distance = LEAST / Math.sin(Math.atan(Math.min(up, across)));
    const right = new THREE.Vector3().crossVectors(this.camera.up, CORNER).normalize();
    const top = new THREE.Vector3().crossVectors(CORNER, right);
    const half = this.box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    for (let corner = 0; corner < 8; corner++) {
      const c = half.clone();
      if (corner & 1) c.x *= -1;
      if (corner & 2) c.y *= -1;
      if (corner & 4) c.z *= -1;
      const need = Math.max(Math.abs(c.dot(right)) / across, Math.abs(c.dot(top)) / up);
      distance = Math.max(distance, c.dot(CORNER) + need);
    }
    return distance;
  }
}
