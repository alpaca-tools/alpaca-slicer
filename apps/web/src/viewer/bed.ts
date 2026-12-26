/** The build plate, in the look of the one that is chosen, so that a wrong plate is seen at a glance. */
import * as THREE from 'three';
import type { Bed } from '../project/import.ts';

const LOOKS: Array<[RegExp, { base: string; line: string; grain: number }]> = [
  [/textured pei/i, { base: '#b09a68', line: '#5b4c26', grain: 26 }],
  [/smooth pei|high temp/i, { base: '#c4ae74', line: '#5f4f24', grain: 5 }],
  [/cool|supertack/i, { base: '#4f7f78', line: '#dcefe9', grain: 9 }],
  [/engineering/i, { base: '#6d7583', line: '#eef1f7', grain: 9 }],
];

/** How much light falls on the bed: words over it have to be readable, and the print should stand out. */
const DAY = new THREE.Color(1.42, 1.42, 1.5);
const NIGHT = new THREE.Color('#8a82a6');

function paint(bed: Bed, type: string): HTMLCanvasElement {
  const look = LOOKS.find(([p]) => p.test(type))?.[1] ?? LOOKS[0][1];
  const scale = 2048 / Math.max(bed.width, bed.depth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bed.width * scale);
  canvas.height = Math.round(bed.depth * scale);
  const c = canvas.getContext('2d')!;
  c.beginPath();
  c.roundRect(0, 0, canvas.width, canvas.height, 7 * scale);
  c.clip();
  c.fillStyle = look.base;
  c.fillRect(0, 0, canvas.width, canvas.height);
  const image = c.getImageData(0, 0, canvas.width, canvas.height);
  let seed = 7;
  for (let i = 0; i < image.data.length; i += 4) {
    seed = (seed * 16807) % 2147483647;
    const n = (seed / 2147483647 - 0.5) * look.grain;
    for (let k = 0; k < 3; k++) image.data[i + k] += n;
  }
  c.putImageData(image, 0, 0);
  c.strokeStyle = look.line;
  const lines = (every: number, alpha: number, width: number) => {
    c.globalAlpha = alpha;
    c.lineWidth = width * scale;
    c.beginPath();
    for (let x = (bed.width / 2) % every; x < bed.width; x += every) {
      c.moveTo(x * scale, 0);
      c.lineTo(x * scale, canvas.height);
    }
    for (let y = (bed.depth / 2) % every; y < bed.depth; y += every) {
      c.moveTo(0, y * scale);
      c.lineTo(canvas.width, y * scale);
    }
    c.stroke();
  };
  lines(10, 0.16, 0.18);
  lines(50, 0.3, 0.32);
  c.globalAlpha = 0.75;
  c.fillStyle = look.line;
  c.font = `640 ${5.4 * scale}px "Recursive Variable", sans-serif`;
  c.textBaseline = 'alphabetic';
  c.fillText(type, 8 * scale, canvas.height - 7 * scale);
  c.textAlign = 'right';
  c.fillText(`${bed.width} × ${bed.depth} mm`, canvas.width - 8 * scale, canvas.height - 7 * scale);
  return canvas;
}

export class BedView {
  readonly object = new THREE.Group();
  private key = '';
  private night = false;
  private top: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;

  setNight(night: boolean) {
    this.night = night;
    this.top?.material.color.copy(night ? NIGHT : DAY);
  }

  update(bed: Bed, type: string, maxAnisotropy: number) {
    const key = `${bed.width}|${bed.depth}|${bed.height}|${type}`;
    if (key === this.key) return;
    this.key = key;
    this.dispose();
    const texture = new THREE.CanvasTexture(paint(bed, type));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = maxAnisotropy;
    this.top = new THREE.Mesh(
      new THREE.PlaneGeometry(bed.width, bed.depth),
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, side: THREE.FrontSide }),
    );
    this.top.position.set(bed.width / 2, bed.depth / 2, -0.06);
    this.top.renderOrder = -2;
    this.setNight(this.night);
    // From below, only the outline shows, so that the underside of the print can be looked at.
    const outline = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(
        [
          [0, 0],
          [bed.width, 0],
          [bed.width, bed.depth],
          [0, bed.depth],
        ].map(([x, y]) => new THREE.Vector3(x, y, -0.08)),
      ),
      new THREE.LineBasicMaterial({ color: '#8b87a3', transparent: true, opacity: 0.5 }),
    );
    this.object.add(this.top, outline);
  }

  dispose() {
    for (const child of [...this.object.children] as THREE.Mesh[]) {
      child.geometry.dispose();
      const m = child.material as THREE.MeshBasicMaterial;
      m.map?.dispose();
      m.dispose();
    }
    this.object.clear();
  }
}
