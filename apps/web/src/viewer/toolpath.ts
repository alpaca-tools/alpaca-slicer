/**
 * Draws a toolpath as solid lines. Each move is one instance of three faces, the ones that can face the
 * camera, which the vertex shader builds from the move's start, end, width and height. Moves inside the
 * print are only drawn for the layers just below the cut: deeper ones are hidden anyway.
 */
import { FEATURES, type FeatureName, type Toolpath, TRAVEL } from '@alpaca/formats';
import * as THREE from 'three';

const INSIDE = new Set<FeatureName>([
  'Inner wall',
  'Sparse infill',
  'Internal solid infill',
  'Internal bridge',
  'Gap infill',
]);
/** How many layers below the cut show what is inside. */
const DEPTH = 40;
const STRIDE = 8;
const TRAVEL_WIDTH = 0.1;

interface Group {
  /** x y z of start and end, width, height */
  data: Float32Array;
  colors: Uint8Array;
  /** The toolpath's move that each line is, ascending. */
  moves: Uint32Array;
  /** First line of each layer, plus the end. */
  starts: Uint32Array;
  inside: boolean;
  buffer: THREE.InstancedInterleavedBuffer;
  colorBuffer: THREE.InstancedInterleavedBuffer;
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
}

/** Four corners per face: along the move, across it, upwards. The face's own axis is 0 here. */
const CORNERS = new Float32Array([
  // top
  0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0,
  // side
  0, 0, -1, 1, 0, -1, 1, 0, 1, 0, 0, 1,
  // end
  0.5, -1, -1, 0.5, 1, -1, 0.5, 1, 1, 0.5, -1, 1,
]);
const FACE = new Float32Array([0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2]);
const INDEX = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11];

const vertexShader = /* glsl */ `
in vec3 corner;
in float face;
in vec3 start;
in vec3 end;
in vec2 size;
in vec4 tint;
uniform float topZ;
uniform float focus;
out vec3 vNormal;
out vec3 vColor;

void main() {
  vec3 d = end - start;
  float len = length(d);
  vec3 dir = len > 1e-6 ? d / len : vec3(1.0, 0.0, 0.0);
  vec3 side = abs(dir.z) > 0.999 ? vec3(0.0, 1.0, 0.0) : normalize(vec3(-dir.y, dir.x, 0.0));
  vec3 up = cross(dir, side);
  // The path is the top of the line; its middle lies half a layer lower.
  vec3 a = start - vec3(0.0, 0.0, size.y * 0.5);
  vec3 b = end - vec3(0.0, 0.0, size.y * 0.5);
  vec3 view = cameraPosition - (a + b) * 0.5;
  float facing = isOrthographic ? 1.0 : 0.0;
  if (facing > 0.5) view = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  float s = dot(view, side) < 0.0 ? -1.0 : 1.0;
  float u = dot(view, up) < 0.0 ? -1.0 : 1.0;
  float e = dot(view, dir) < 0.0 ? 0.0 : 1.0;
  vec3 c = corner;
  vec3 n;
  if (face < 0.5) { c.z = u; n = up * u + side * c.y * 0.75; }
  else if (face < 1.5) { c.y = s; n = side * s + up * c.z * 0.75; }
  else { c.x = e; n = dir * (e * 2.0 - 1.0) + side * c.y * 0.5 + up * c.z * 0.5; }
  // Lines overlap a little at corners so that no gaps show.
  vec3 p = mix(a - dir * size.x * 0.22, b + dir * size.x * 0.22, c.x);
  p += side * c.y * size.x * 0.5 + up * c.z * size.y * 0.5;
  vNormal = mat3(viewMatrix) * normalize(n);
  float below = 1.0 - smoothstep(topZ - 0.01, topZ - 0.005, end.z);
  vColor = tint.rgb * mix(1.0, 0.62, below * focus);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

const fragmentShader = /* glsl */ `
in vec3 vNormal;
in vec3 vColor;
out vec4 color;
void main() {
  vec3 n = normalize(vNormal);
  float key = max(dot(n, normalize(vec3(-0.45, 0.65, 0.62))), 0.0);
  float fill = max(dot(n, normalize(vec3(0.7, 0.1, 0.5))), 0.0);
  float shine = pow(max(dot(n, normalize(vec3(-0.25, 0.4, 0.9))), 0.0), 24.0);
  color = vec4(vColor * (0.42 + 0.5 * key + 0.2 * fill) + 0.08 * shine, 1.0);
}`;

export class ToolpathView {
  readonly object = new THREE.Group();
  private path: Toolpath | null = null;
  private groups: Group[] = [];
  private hiddenKey = '';
  private uniforms = { topZ: { value: 0 }, focus: { value: 0 } };
  private material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader,
    fragmentShader,
    uniforms: this.uniforms,
    side: THREE.DoubleSide,
  });

  /** Lines on the graphics card, for measurements. */
  get lines(): number {
    return this.groups.reduce((n, g) => n + g.moves.length, 0);
  }

  setPath(path: Toolpath | null, hidden: readonly string[]) {
    const key = hidden.join();
    if (path === this.path && key === this.hiddenKey) return false;
    this.clear();
    this.path = path;
    this.hiddenKey = key;
    if (!path) return true;
    const hide = new Set(hidden);
    // 0: hidden or no line, 1: outside, 2: inside, 3: travel
    const kinds: number[] = FEATURES.map((f, i) =>
      hide.has(f) ? 0 : i === TRAVEL ? 3 : INSIDE.has(f) ? 2 : 1,
    );
    for (const kind of [1, 2, 3]) {
      if (kinds.includes(kind)) this.build(path, kinds, kind);
    }
    return true;
  }

  private build(path: Toolpath, kinds: number[], kind: number) {
    const { positions: p, feature, layerStart } = path;
    const layers = layerStart.length - 1;
    let n = 0;
    for (let i = layerStart[0]; i < path.count; i++) if (kinds[feature[i]] === kind) n++;
    if (!n) return;
    const data = new Float32Array(n * STRIDE);
    const moves = new Uint32Array(n);
    const starts = new Uint32Array(layers + 1);
    let k = 0;
    for (let l = 0; l < layers; l++) {
      starts[l] = k;
      for (let i = layerStart[l]; i < layerStart[l + 1]; i++) {
        if (kinds[feature[i]] !== kind) continue;
        const a = i * 3 - 3;
        const o = k * STRIDE;
        data[o] = p[a];
        data[o + 1] = p[a + 1];
        data[o + 2] = p[a + 2];
        data[o + 3] = p[a + 3];
        data[o + 4] = p[a + 4];
        data[o + 5] = p[a + 5];
        data[o + 6] = kind === 3 ? TRAVEL_WIDTH : path.width[i];
        data[o + 7] = kind === 3 ? TRAVEL_WIDTH : path.height[i];
        moves[k++] = i;
      }
    }
    starts[layers] = k;
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex(INDEX);
    geometry.setAttribute('corner', new THREE.BufferAttribute(CORNERS, 3));
    geometry.setAttribute('face', new THREE.BufferAttribute(FACE, 1));
    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.frustumCulled = false;
    this.object.add(mesh);
    const colors = new Uint8Array(n * 4);
    this.groups.push({
      data,
      colors,
      moves,
      starts,
      inside: kind === 2,
      buffer: new THREE.InstancedInterleavedBuffer(data, STRIDE, 1),
      colorBuffer: new THREE.InstancedInterleavedBuffer(colors, 4, 1),
      mesh,
    });
  }

  /** `colorOf` gives 0xRRGGBB for a move. */
  setColors(colorOf: (path: Toolpath, move: number) => number) {
    if (!this.path) return;
    for (const g of this.groups) {
      const { colors, moves } = g;
      for (let k = 0; k < moves.length; k++) {
        const c = colorOf(this.path, moves[k]);
        colors[k * 4] = c >> 16;
        colors[k * 4 + 1] = (c >> 8) & 255;
        colors[k * 4 + 2] = c & 255;
      }
      g.colorBuffer.needsUpdate = true;
    }
  }

  /** Shows layers from..to and, of the last one, the given share of its moves. */
  setRange(from: number, to: number | null, progress: number, fromBelow: boolean) {
    const path = this.path;
    if (!path) return;
    const last = path.layerStart.length - 2;
    const top = Math.min(to ?? last, last);
    const cut =
      path.layerStart[top] +
      Math.ceil((path.layerStart[top + 1] - path.layerStart[top]) * Math.min(1, progress));
    this.uniforms.topZ.value = path.layerZ[top];
    this.uniforms.focus.value = top < last || progress < 1 ? 1 : 0;
    for (const g of this.groups) {
      let first = Math.min(from, top);
      let end = top + 1;
      if (g.inside && end - first > DEPTH) {
        if (fromBelow) end = first + DEPTH;
        else first = end - DEPTH;
      }
      const a = g.starts[first];
      let b = g.starts[end];
      if (end > top) b = lowerBound(g.moves, cut, a, b);
      this.show(g, a, Math.max(0, b - a));
    }
  }

  private show(g: Group, first: number, count: number) {
    const geometry = g.mesh.geometry;
    g.mesh.visible = count > 0;
    geometry.instanceCount = count;
    // New attribute objects, because three.js doesn't notice a changed offset.
    const at = first * STRIDE;
    geometry.setAttribute('start', new THREE.InterleavedBufferAttribute(g.buffer, 3, at));
    geometry.setAttribute('end', new THREE.InterleavedBufferAttribute(g.buffer, 3, at + 3));
    geometry.setAttribute('size', new THREE.InterleavedBufferAttribute(g.buffer, 2, at + 6));
    geometry.setAttribute(
      'tint',
      new THREE.InterleavedBufferAttribute(g.colorBuffer, 4, first * 4, true),
    );
  }

  clear() {
    for (const g of this.groups) {
      this.object.remove(g.mesh);
      g.mesh.geometry.dispose();
    }
    this.groups = [];
    this.path = null;
  }

  dispose() {
    this.clear();
    this.material.dispose();
  }
}

/** First index in sorted a[lo, hi) whose value is at least v. */
function lowerBound(a: Uint32Array, v: number, lo: number, hi: number): number {
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
