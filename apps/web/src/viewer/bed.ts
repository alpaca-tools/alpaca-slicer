/** The build plate, in the look of the one that is chosen, so that a wrong plate is seen at a glance. */
import * as THREE from 'three';
import type { Bed } from '../project/import.ts';

const LOOKS: Array<[RegExp, { base: string; line: string; grain: number }]> = [
  [/textured pei/i, { base: '#b09a68', line: '#5b4c26', grain: 26 }],
  [/smooth pei|high temp/i, { base: '#c4ae74', line: '#5f4f24', grain: 5 }],
  [/cool|supertack/i, { base: '#4f7f78', line: '#dcefe9', grain: 9 }],
  [/engineering/i, { base: '#6d7583', line: '#eef1f7', grain: 9 }],
];

/**
 * How much light falls on the bed, where one looks and far from there: words over it have to be readable, and
 * the print should stand out. `dark` is what a shadow leaves of it.
 */
const DAY = {
  near: new THREE.Vector3(1.62, 1.6, 1.62),
  far: new THREE.Vector3(1.12, 1.12, 1.36),
  dark: new THREE.Vector3(0.3, 0.26, 0.42),
};
const NIGHT = {
  near: new THREE.Vector3(0.72, 0.58, 0.46),
  far: new THREE.Vector3(0.06, 0.052, 0.27),
  dark: new THREE.Vector3(0.12, 0.08, 0.2),
};

/** A pool of light, and the shadows in it. */
function addLight(m: THREE.Material, uniforms: Record<string, THREE.IUniform>) {
  m.customProgramCacheKey = () => 'plate';
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 near;
        uniform vec3 far;
        uniform vec3 dark;
        uniform vec3 pool;
        uniform vec2 plate;
        uniform sampler2D shade;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float away = distance(vMapUv * plate, pool.xy) / pool.z;
        diffuseColor.rgb *= mix(far, near, exp(-away * away));
        vec2 shadow = texture2D(shade, vMapUv).rg;
        float light = (1.0 - 0.75 * shadow.r) * (1.0 - 0.62 * shadow.g);
        diffuseColor.rgb *= mix(dark, vec3(1.0), light);`,
      );
  };
}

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
  private uniforms = {
    near: { value: DAY.near },
    far: { value: DAY.far },
    dark: { value: DAY.dark },
    /** Where the light falls, and how far around that place. */
    pool: { value: new THREE.Vector3(128, 128, 300) },
    plate: { value: new THREE.Vector2(256, 256) },
    shade: { value: null as THREE.Texture | null },
  };

  setNight(night: boolean) {
    const { near, far, dark } = night ? NIGHT : DAY;
    this.uniforms.near.value = near;
    this.uniforms.far.value = far;
    this.uniforms.dark.value = dark;
  }

  setShade(map: THREE.Texture) {
    this.uniforms.shade.value = map;
  }

  /** The light goes where one looks, and reaches further from further away. */
  light(at: THREE.Vector3, distance: number) {
    this.uniforms.pool.value.set(at.x, at.y, distance * 0.46);
  }

  update(bed: Bed, type: string, maxAnisotropy: number) {
    const key = `${bed.width}|${bed.depth}|${bed.height}|${type}`;
    if (key === this.key) return;
    this.key = key;
    this.dispose();
    const texture = new THREE.CanvasTexture(paint(bed, type));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = maxAnisotropy;
    const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true });
    this.uniforms.plate.value.set(bed.width, bed.depth);
    addLight(material, this.uniforms);
    const top = new THREE.Mesh(new THREE.PlaneGeometry(bed.width, bed.depth), material);
    top.position.set(bed.width / 2, bed.depth / 2, -0.06);
    top.renderOrder = -2;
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
    this.object.add(top, outline);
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
