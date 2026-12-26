/** The pictures inside a sliced file: the printer's screen and Bambu Studio show them. */
import type { PlateImages } from '@alpaca/formats';
import * as THREE from 'three';
import { coatOf } from '../paint/coat.ts';
import { bedOf } from '../project/import.ts';
import { itemBox } from '../project/meshes.ts';
import { app } from '../project/store.ts';
import type { Project } from '../project/types.ts';
import { configOf } from '../settings/edit.ts';
import { addLights, bandsOf, colorOf, inksOf, partMatrix } from './model.ts';
import { PartView } from './part.ts';

const SIZE = 512;

let queue: Promise<unknown> = Promise.resolve();
/** One at a time: they share a renderer that only exists meanwhile. */
export function plateImages(
  project: Project,
  plate: string,
  ids: Map<string, number> = new Map(),
): Promise<PlateImages> {
  const next = queue.then(() => draw(project, plate, ids));
  queue = next.catch(() => {});
  return next;
}

async function png(source: HTMLCanvasElement, size = SIZE): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const c = canvas.getContext('2d')!;
  c.imageSmoothingQuality = 'high';
  c.drawImage(source, 0, 0, size, size);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('The browser could not draw the picture of the plate.');
  return new Uint8Array(await blob.arrayBuffer());
}

async function draw(
  project: Project,
  plate: string,
  ids: Map<string, number>,
): Promise<PlateImages> {
  const bed = bedOf(app().catalog!.values('machine', project.printer.preset));
  const items = project.items.filter((i) => i.plate === plate && i.printable);
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
  });
  renderer.setSize(SIZE, SIZE, false);
  renderer.setClearColor(0, 0);
  const scene = new THREE.Scene();
  const box = new THREE.Box3();
  const views: Array<{ view: PartView; id: number }> = [];
  const inks = inksOf(project, 'color');
  const { schema, catalog } = app();
  const bands = bandsOf(project, plate, configOf(schema!, catalog!, project));
  items.forEach((item, i) => {
    const b = itemBox(item);
    box.expandByPoint(new THREE.Vector3(...b.min)).expandByPoint(new THREE.Vector3(...b.max));
    item.parts.forEach((part, rank) => {
      if (part.type !== 'part') return;
      const view = new PartView(part);
      const color = colorOf(project, item, part) + bands;
      view.show(part, { color, look: '', coat: coatOf(part.paint.color), inks, rank });
      view.object.matrix.copy(partMatrix(item, part));
      scene.add(view.object);
      views.push({ view, id: ids.get(item.id) ?? i + 1 });
    });
  });
  if (box.isEmpty()) box.set(new THREE.Vector3(), new THREE.Vector3(bed.width, bed.depth, 1));
  try {
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(5, box.getSize(new THREE.Vector3()).length() / 2);
    const camera = new THREE.PerspectiveCamera(28, 1, 1, 5000);
    camera.up.set(0, 0, 1);
    addLights(scene, camera);
    const distance = (radius / Math.sin((14 * Math.PI) / 180)) * 0.98;
    camera.position.set(-0.55, -1, 0.72).normalize().multiplyScalar(distance).add(center);
    camera.lookAt(center);
    renderer.render(scene, camera);
    const picture = await png(renderer.domElement);
    const small = await png(renderer.domElement, 128);

    const top = new THREE.OrthographicCamera(
      -bed.width / 2,
      bed.width / 2,
      bed.depth / 2,
      -bed.depth / 2,
      1,
      2000,
    );
    top.position.set(bed.width / 2, bed.depth / 2, 1000);
    top.up.set(0, 1, 0);
    top.lookAt(bed.width / 2, bed.depth / 2, 0);
    renderer.render(scene, top);
    const above = await png(renderer.domElement);

    // The printer looks up a touched object by its colour here, so there must be no blended edges.
    const flat = new THREE.WebGLRenderer({
      antialias: false,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    flat.setSize(SIZE, SIZE, false);
    flat.setClearColor(0, 0);
    for (const { view, id } of views) {
      const color = new THREE.Color().setRGB(
        (id & 255) / 255,
        ((id >> 8) & 255) / 255,
        ((id >> 16) & 255) / 255,
        THREE.SRGBColorSpace,
      );
      view.paint([]);
      view.object.material = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
    }
    flat.render(scene, top);
    const pick = await png(flat.domElement);
    for (const { view } of views) view.object.material.dispose();
    flat.dispose();
    flat.forceContextLoss();
    return { plate: picture, small, top: above, pick };
  } finally {
    for (const { view } of views) view.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
