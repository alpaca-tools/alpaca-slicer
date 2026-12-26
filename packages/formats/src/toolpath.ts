/**
 * The one toolpath format: the live engine and the G-code parser both fill it, and the viewer draws it.
 * Vertex i is where move i ends, so move i runs from vertex i - 1 to vertex i. Vertex 0 is only a start.
 */
export const FEATURES = [
  'Travel',
  'Outer wall',
  'Inner wall',
  'Overhang wall',
  'Sparse infill',
  'Internal solid infill',
  'Top surface',
  'Bottom surface',
  'Bridge',
  'Internal bridge',
  'Gap infill',
  'Ironing',
  'Skirt',
  'Brim',
  'Support',
  'Support interface',
  'Prime tower',
  'Custom',
] as const;

export type FeatureName = (typeof FEATURES)[number];
export const TRAVEL = 0;

export const feature = (name: FeatureName): number => FEATURES.indexOf(name);

export interface Toolpath {
  count: number;
  /** xyz per vertex, in bed coordinates; z is the top of the line. */
  positions: Float32Array;
  feature: Uint8Array;
  tool: Uint8Array;
  /** mm */
  width: Float32Array;
  height: Float32Array;
  /** mm/s */
  speed: Float32Array;
  /** First move of each layer, plus one entry at the end. */
  layerStart: Uint32Array;
  layerZ: Float32Array;
  /** Seconds per layer, without acceleration, so only good for comparing layers. */
  layerSeconds: Float32Array;
}

const OUTER = feature('Outer wall');
const OVERHANG = feature('Overhang wall');
/** The ends of a loop are this close to each other, in mm; a wall that ends elsewhere has no seam. */
const CLOSED = 1.5;

/** The first move of every closed outer wall: its seam is where that move starts. */
export function seamsOf({ count, positions: p, feature: f }: Toolpath): number[] {
  const found: number[] = [];
  let first = -1;
  let outer = false;
  for (let i = 1; i <= count; i++) {
    if (i < count && (f[i] === OUTER || f[i] === OVERHANG)) {
      if (first < 0) first = i;
      outer ||= f[i] === OUTER;
      continue;
    }
    if (first >= 0) {
      const a = first * 3 - 3;
      const b = i * 3 - 3;
      if (outer && Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1]) < CLOSED) found.push(first);
      first = -1;
      outer = false;
    }
  }
  return found;
}

export class ToolpathBuilder {
  private capacity: number;
  private positions: Float32Array;
  private features: Uint8Array;
  private tools: Uint8Array;
  private widths: Float32Array;
  private heights: Float32Array;
  private speeds: Float32Array;
  private starts: number[] = [];
  private zs: number[] = [];
  private seconds: number[] = [];
  private pending = 0;
  count = 0;

  constructor(capacity = 65536) {
    this.capacity = capacity;
    this.positions = new Float32Array(capacity * 3);
    this.features = new Uint8Array(capacity);
    this.tools = new Uint8Array(capacity);
    this.widths = new Float32Array(capacity);
    this.heights = new Float32Array(capacity);
    this.speeds = new Float32Array(capacity);
    this.move(0, 0, 0, TRAVEL, 0, 0, 0, 0);
  }

  get layers(): number {
    return this.starts.length;
  }

  /** Where the first move sets out from. */
  startAt(x: number, y: number, z: number) {
    this.positions.set([x, y, z]);
  }

  beginLayer(z: number) {
    if (this.starts.length) this.seconds.push(this.pending);
    this.pending = 0;
    this.starts.push(this.count);
    this.zs.push(z);
  }

  move(
    x: number,
    y: number,
    z: number,
    kind: number,
    tool: number,
    width: number,
    height: number,
    speed: number,
  ) {
    if (this.count === this.capacity) this.grow();
    const i = this.count++;
    const p = this.positions;
    p[i * 3] = x;
    p[i * 3 + 1] = y;
    p[i * 3 + 2] = z;
    this.features[i] = kind;
    this.tools[i] = tool;
    this.widths[i] = width;
    this.heights[i] = height;
    this.speeds[i] = speed;
    if (i && speed > 0) {
      const dx = x - p[i * 3 - 3];
      const dy = y - p[i * 3 - 2];
      const dz = z - p[i * 3 - 1];
      this.pending += Math.sqrt(dx * dx + dy * dy + dz * dz) / speed;
    }
  }

  private grow() {
    this.capacity *= 2;
    const bigger = <T extends Float32Array | Uint8Array>(old: T, size: number): T => {
      const next = new (old.constructor as new (n: number) => T)(size);
      next.set(old as any);
      return next;
    };
    this.positions = bigger(this.positions, this.capacity * 3);
    this.features = bigger(this.features, this.capacity);
    this.tools = bigger(this.tools, this.capacity);
    this.widths = bigger(this.widths, this.capacity);
    this.heights = bigger(this.heights, this.capacity);
    this.speeds = bigger(this.speeds, this.capacity);
  }

  done(): Toolpath {
    const n = this.count;
    if (this.starts.length) this.seconds.push(this.pending);
    return {
      count: n,
      positions: this.positions.slice(0, n * 3),
      feature: this.features.slice(0, n),
      tool: this.tools.slice(0, n),
      width: this.widths.slice(0, n),
      height: this.heights.slice(0, n),
      speed: this.speeds.slice(0, n),
      layerStart: Uint32Array.from([...this.starts, n]),
      layerZ: Float32Array.from(this.zs),
      layerSeconds: Float32Array.from(this.seconds),
    };
  }
}

export function toolpathBuffers(t: Toolpath): ArrayBuffer[] {
  return [
    t.positions,
    t.feature,
    t.tool,
    t.width,
    t.height,
    t.speed,
    t.layerStart,
    t.layerZ,
    t.layerSeconds,
  ].map((a) => a.buffer as ArrayBuffer);
}
