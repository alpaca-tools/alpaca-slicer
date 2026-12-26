/**
 * The shadow of what stands on the plate: dark where it touches, and a soft one beside it. It is a picture
 * that lies on the plate, drawn again only when something has moved or grown.
 */
import * as THREE from 'three';

/** What throws a shadow: a surface and where it is. */
export interface Body {
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
}

const SIZE = 512;
/** With more triangles than this, the picture is drawn only so often: milliseconds between two. */
const MANY = 1.5e6;
const PAUSE = 150;
/** How far a shadow falls to the right and to the back, for every millimetre of height. */
const SLANT = new THREE.Vector2(0.42, 0.16);

/** Red is how near the surface is to the plate, green whether it keeps the lamp away. */
function caster(slant: THREE.Vector2, amount: string, shared: Record<string, THREE.IUniform>) {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { ...shared, slant: { value: slant } },
    vertexShader: /* glsl */ `
      uniform vec2 size;
      uniform vec2 slant;
      out float vZ;
      void main() {
        vec3 p = (modelMatrix * vec4(position, 1.0)).xyz;
        vZ = p.z;
        gl_Position = vec4((p.xy + slant * p.z) / size * 2.0 - 1.0, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float top;
      in float vZ;
      out vec4 color;
      void main() {
        if (vZ > top) discard;
        float z = max(vZ, 0.0);
        color = vec4(${amount}, 0.0, 1.0);
      }`,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    // The strongest wins, wherever surfaces lie over each other.
    blending: THREE.CustomBlending,
    blendEquation: THREE.MaxEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
  });
}

export class Shade {
  private targets = [0, 1].map(
    () => new THREE.WebGLRenderTarget(SIZE, SIZE, { depthBuffer: false, generateMipmaps: false }),
  );
  private uniforms = {
    size: { value: new THREE.Vector2(256, 256) },
    top: { value: 0 },
  };
  private casters = [
    caster(new THREE.Vector2(), 'exp(-z / 3.0), 0.0', this.uniforms),
    caster(SLANT, '0.0, exp(-z / 110.0)', this.uniforms),
  ];
  private camera = new THREE.Camera();
  private bodies = new THREE.Scene();
  private blur = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { map: { value: null }, way: { value: new THREE.Vector2() } },
    vertexShader: /* glsl */ `
      out vec2 vUv;
      void main() {
        vUv = position.xy * 0.5 + 0.5;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    // The contact is sharp, about 1.5 mm; the shadow beside it is much softer.
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      uniform vec2 way;
      in vec2 vUv;
      out vec4 color;
      void main() {
        vec2 sum = vec2(0.0);
        float all = 0.0;
        for (int i = -8; i <= 8; i++) {
          float x = float(i) / 4.0;
          float w = exp(-0.5 * x * x);
          sum += w * vec2(texture(map, vUv + way * x * 1.5).r, texture(map, vUv + way * x * 5.5).g);
          all += w;
        }
        color = vec4(sum / all, 0.0, 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
  });
  private sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.blur);
  private last = '';
  private drawn = 0;

  constructor() {
    this.sheet.frustumCulled = false;
  }

  /** Lies on the plate from corner to corner. */
  get map(): THREE.Texture {
    return this.targets[0].texture;
  }

  /** Bodies are taken into account up to the height `top`. Says whether the picture is up to date. */
  update(
    renderer: THREE.WebGLRenderer,
    bodies: Body[],
    width: number,
    depth: number,
    top: number,
  ): boolean {
    const key = `${width}|${depth}|${bodies.length ? top.toFixed(3) : ''}|${bodies
      .map((b) => `${b.geometry.id}:${b.matrix.elements.map((v) => v.toFixed(3))}`)
      .join('|')}`;
    if (key === this.last) return true;
    const triangles = bodies.reduce((n, b) => n + (b.geometry.index?.count ?? 0) / 3, 0);
    if (triangles > MANY && performance.now() - this.drawn < PAUSE) return false;
    this.last = key;
    this.drawn = performance.now();
    this.uniforms.size.value.set(width, depth);
    this.uniforms.top.value = top;
    this.bodies.clear();
    for (const { geometry, matrix } of bodies)
      for (const material of this.casters) {
        const mesh = new THREE.Mesh(geometry, material);
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(matrix);
        mesh.frustumCulled = false;
        this.bodies.add(mesh);
      }
    const [a, b] = this.targets;
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(a);
    renderer.render(this.bodies, this.camera);
    const { map, way } = this.blur.uniforms;
    for (const [from, to, x, y] of [
      [a, b, 1 / width, 0],
      [b, a, 0, 1 / depth],
    ] as const) {
      map.value = from.texture;
      way.value.set(x, y);
      renderer.setRenderTarget(to);
      renderer.render(this.sheet, this.camera);
    }
    renderer.setRenderTarget(before);
    this.bodies.clear();
    return true;
  }

  dispose() {
    for (const t of this.targets) t.dispose();
    for (const m of [...this.casters, this.blur]) m.dispose();
    this.sheet.geometry.dispose();
  }
}
