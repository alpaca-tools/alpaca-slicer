/**
 * Finds what will go wrong because nothing is below it. The engine only knows some of these places, and
 * says nothing at all once supports are on. So this follows the lines as they get printed, layer by layer,
 * and looks for what each of them lies on: the model, or a support that is really there.
 */
import { boxOf, feature, type Toolpath } from '@alpaca/formats';
import type { SliceInfo, SliceJob } from './types.ts';

/** A long way from one side to the other, a surface that rises too little, or an end in the air. */
export type Weakness = 'bridge' | 'slope' | 'ledge' | 'foot';

type Range = [number, number];

export interface Weak {
  what: Weakness;
  /** Of the object. */
  name: string;
  x: Range;
  y: Range;
  z: Range;
  /** How many mm a bridge is long, how far the others go into the air, or on how many mm² it stands. */
  size: number;
}

/** Bridges up to here only get a little rough. */
const LONGEST_BRIDGE = 30;
/** So far may something stick out at once before it sags. */
const LEDGE = 3;
/** And so far little by little. The chins of both example alpacas go 7 mm, and they print without supports. */
const REACH = 8;
/** The middle of a line this far from what is below has nothing under it. On usual layers that is 24°. */
const LOOSE = 0.24;
/** So many mm of lines there have to be in a place. A small patch that is too flat only gets rough. */
const FEW: Record<Exclude<Weakness, 'foot'>, number> = { bridge: 0, ledge: 8, slope: 50 };

/** Between supports and what they hold there is a gap, and between their lines as well. */
const SUPPORT_GAP = 0.65;
const SUPPORT_NEAR = 1.3;

const CELL = 0.2;
const STEP = 0.2;

/** What shows from below. Lines inside of the model lie on infill, which has holes on purpose. */
const OUTSIDE = new Set(
  (['Outer wall', 'Overhang wall', 'Bridge', 'Bottom surface'] as const).map(feature),
);
const SUPPORTS = new Set([feature('Support'), feature('Support interface')]);
/** Neither the model nor what holds it. */
const BESIDE = new Set(
  (['Travel', 'Custom', 'Skirt', 'Brim', 'Prime tower'] as const).map(feature),
);

/** Cells within a distance, the nearest first. */
function around(radius: number): Array<{ dx: number; dy: number; far: number }> {
  const n = Math.ceil(radius / CELL);
  const found: Array<{ dx: number; dy: number; far: number }> = [];
  for (let dy = -n; dy <= n; dy++)
    for (let dx = -n; dx <= n; dx++) {
      const far = Math.hypot(dx, dy) * CELL;
      if (far <= radius) found.push({ dx, dy, far });
    }
  return found.sort((a, b) => a.far - b.far);
}
const NEAR = around(LEDGE + CELL);

/** How high the plate is built up at each place. */
class Ground {
  private x0 = Number.POSITIVE_INFINITY;
  private y0 = Number.POSITIVE_INFINITY;
  readonly w: number;
  private h: number;
  readonly model: Float32Array;
  readonly support: Float32Array;
  /** How far what is there has come from firm ground, over layers that each lay beside the one below. */
  readonly reach: Float32Array;
  /** At which height that was. Above it, it counts no more. */
  readonly reachedAt: Float32Array;

  constructor({ count, positions: p, feature: f }: Toolpath) {
    let [x1, y1] = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (let i = 1; i < count; i++) {
      if (BESIDE.has(f[i])) continue;
      for (const k of [i * 3 - 3, i * 3]) {
        this.x0 = Math.min(this.x0, p[k]);
        this.y0 = Math.min(this.y0, p[k + 1]);
        x1 = Math.max(x1, p[k]);
        y1 = Math.max(y1, p[k + 1]);
      }
    }
    // So that nobody has to look whether a cell nearby is still inside.
    const edge = LEDGE + 1;
    this.x0 -= edge;
    this.y0 -= edge;
    this.w = Math.max(0, Math.ceil((x1 + edge - this.x0) / CELL)) + 1;
    this.h = Math.max(0, Math.ceil((y1 + edge - this.y0) / CELL)) + 1;
    const cells = this.w * this.h;
    this.model = new Float32Array(cells).fill(-1);
    this.support = new Float32Array(cells).fill(-1);
    this.reach = new Float32Array(cells);
    this.reachedAt = new Float32Array(cells).fill(-1);
  }

  at = (x: number, y: number) =>
    Math.floor((y - this.y0) / CELL) * this.w + Math.floor((x - this.x0) / CELL);

  /** From a place to the near side of a cell. */
  distance(x: number, y: number, cell: number): number {
    const cx = this.x0 + ((cell % this.w) + 0.5) * CELL;
    const cy = this.y0 + (Math.floor(cell / this.w) + 0.5) * CELL;
    return Math.max(0, Math.hypot(cx - x, cy - y) - CELL / 2);
  }

  /**
   * Gives all cells that a move covers a value, or leaves them when they have a higher one. This is where
   * the time goes, so it finds where each row begins and ends, and doesn't look at the cells one by one.
   */
  cover(
    grid: Float32Array,
    p: Float32Array,
    move: number,
    radius: number,
    value: number,
    up = false,
  ) {
    const i = move * 3;
    const x = p[i - 3] - this.x0;
    const y = p[i - 2] - this.y0;
    const dx = p[i] - this.x0 - x;
    const dy = p[i + 1] - this.y0 - y;
    const long = dx * dx + dy * dy;
    const slanted = Math.abs(dy) > 1e-6;
    const half = slanted ? (radius * Math.sqrt(long)) / Math.abs(dy) : 0;
    const top = Math.min(this.h - 1, Math.floor((Math.max(y, y + dy) + radius) / CELL));
    for (
      let row = Math.max(0, Math.floor((Math.min(y, y + dy) - radius) / CELL));
      row <= top;
      row++
    ) {
      const cy = (row + 0.5) * CELL - y;
      let left: number;
      let right: number;
      const atStart = radius * radius - cy * cy;
      const atEnd = radius * radius - (cy - dy) * (cy - dy);
      if (slanted) {
        const middle = (cy * dx) / dy;
        // Beside the move it is a straight edge, around its ends a circle.
        const t1 = ((middle - half) * dx + cy * dy) / long;
        const t2 = ((middle + half) * dx + cy * dy) / long;
        if (t1 < 0 ? atStart < 0 : t1 > 1 && atEnd < 0) continue;
        if (t2 < 0 ? atStart < 0 : t2 > 1 && atEnd < 0) continue;
        left = t1 < 0 ? -Math.sqrt(atStart) : t1 > 1 ? dx - Math.sqrt(atEnd) : middle - half;
        right = t2 < 0 ? Math.sqrt(atStart) : t2 > 1 ? dx + Math.sqrt(atEnd) : middle + half;
      } else {
        if (atStart < 0) continue;
        left = Math.min(0, dx) - Math.sqrt(atStart);
        right = Math.max(0, dx) + Math.sqrt(atStart);
      }
      const from = row * this.w + Math.ceil((x + left) / CELL - 0.5);
      const to = row * this.w + Math.floor((x + right) / CELL - 0.5);
      for (let cell = from; cell <= to; cell++) if (!up || grid[cell] < value) grid[cell] = value;
    }
  }
}

type Spot = [number, number];

/** A stretch of a line that has nothing below it. */
interface Stretch {
  z: number;
  /** Where it lies on something before it, and after it. */
  from: Spot | null;
  to: Spot | null;
  box: { x: Range; y: Range };
  mm: number;
  /** From what is below, at the farthest place, and all in all from firm ground. */
  far: number;
  reach: number;
}

const wider = ([a, b]: Range, [c, d]: Range): Range => [Math.min(a, c), Math.max(b, d)];
const touch = ([a, b]: Range, [c, d]: Range, slack: number) => a <= d + slack && c <= b + slack;

interface Place extends Omit<Weak, 'name' | 'what'> {
  what: keyof typeof FEW;
  mm: number;
}

/** What belongs together is one place, over as many layers as it goes on. */
function gather(places: Place[], one: Place) {
  let all = one;
  for (let i = places.length - 1; i >= 0; i--) {
    const p = places[i];
    if (p.what !== all.what || !touch(p.z, all.z, 0.7)) continue;
    if (!touch(p.x, all.x, 2) || !touch(p.y, all.y, 2)) continue;
    places.splice(i, 1);
    all = {
      what: p.what,
      x: wider(p.x, all.x),
      y: wider(p.y, all.y),
      z: wider(p.z, all.z),
      size: Math.max(p.size, all.size),
      mm: p.mm + all.mm,
    };
  }
  places.push(all);
}

function judge({ from, to, box, z, mm, far, reach }: Stretch): Place | null {
  const place = { ...box, z: [z, z] as Range, mm };
  // From one side to the other. Around a corner it holds as little as with one end.
  if (from && to && Math.hypot(to[0] - from[0], to[1] - from[1]) > mm * 0.9)
    return mm > LONGEST_BRIDGE && far > LEDGE ? { what: 'bridge', ...place, size: mm } : null;
  if (far > LEDGE) return { what: 'ledge', ...place, size: far };
  return reach > REACH ? { what: 'slope', ...place, size: reach } : null;
}

/** What hangs of one line, from where the nozzle sets it down to where it lifts off. */
class Line {
  private found: Stretch[] = [];
  private open: Stretch | null = null;
  private start: Spot | null = null;
  private last: Spot = [0, 0];
  /** Where it lay on something, if that was just now. */
  private held: Spot | null = null;

  lies(at: Spot) {
    this.start ??= at;
    if (this.open) this.open.to = at;
    this.open = null;
    this.held = this.last = at;
  }

  hangs(at: Spot, z: number, mm: number, far: number, reach: number) {
    this.start ??= at;
    if (!this.open) {
      const box = { x: [at[0], at[0]] as Range, y: [at[1], at[1]] as Range };
      this.open = { z, from: this.held, to: null, box, mm: 0, far: 0, reach: 0 };
      this.found.push(this.open);
    }
    const one = this.open;
    one.box = { x: wider(one.box.x, [at[0], at[0]]), y: wider(one.box.y, [at[1], at[1]]) };
    one.mm += mm;
    one.far = Math.max(one.far, far);
    one.reach = Math.max(one.reach, reach);
    this.held = null;
    this.last = at;
  }

  /** Lifts off. A loop that starts over the air goes on there where it ends. */
  end(): Stretch[] {
    const { found, open, start, last } = this;
    const [first] = found;
    const closed = start && Math.hypot(start[0] - last[0], start[1] - last[1]) < 1;
    if (closed && open && first !== open && !first.from) {
      found.pop();
      first.from = open.from;
      first.mm += open.mm;
      first.far = Math.max(first.far, open.far);
      first.reach = Math.max(first.reach, open.reach);
      first.box = { x: wider(first.box.x, open.box.x), y: wider(first.box.y, open.box.y) };
    }
    this.found = [];
    this.open = this.start = this.held = null;
    return found;
  }
}

/** As far as anything counts. */
const FAR = 99;

function placesIn(path: Toolpath): Place[] {
  const { positions: p, feature: f, width, height, layerStart, layerZ } = path;
  const ground = new Ground(path);
  const { model, support, reach, reachedAt, w } = ground;
  const places: Place[] = [];
  const line = new Line();
  const lift = () => {
    for (const stretch of line.end()) {
      const place = judge(stretch);
      if (place) gather(places, place);
    }
  };
  const isHeld = (cell: number, bottom: number) =>
    model[cell] > bottom - 0.05 || support[cell] > bottom - SUPPORT_GAP;

  for (let layer = 0; layer < layerZ.length; layer++) {
    const [first, last] = [Math.max(1, layerStart[layer]), layerStart[layer + 1]];
    /** How far the moves of this layer have come from firm ground. */
    const come = new Map<number, number>();
    for (let i = first; i < last; i++) {
      const top = p[i * 3 + 2];
      const bottom = top - height[i];
      if (BESIDE.has(f[i]) || SUPPORTS.has(f[i]) || bottom < 0.05) {
        lift();
        continue;
      }
      const x = p[i * 3 - 3];
      const y = p[i * 3 - 2];
      const u = p[i * 3];
      const v = p[i * 3 + 1];
      if (!OUTSIDE.has(f[i])) {
        // It only matters as what a hanging part before or after it lies on.
        if (isHeld(ground.at(x, y), bottom)) line.lies([x, y]);
        if (isHeld(ground.at(u, v), bottom)) line.lies([u, v]);
        continue;
      }
      const long = Math.hypot(u - x, v - y);
      const steps = Math.max(1, Math.round(long / STEP));
      for (let k = 0; k < steps; k++) {
        const t = (k + 0.5) / steps;
        const at: Spot = [x + (u - x) * t, y + (v - y) * t];
        const cell = ground.at(...at);
        if (isHeld(cell, bottom)) {
          line.lies(at);
          continue;
        }
        let far = FAR;
        let whole = FAR;
        let held = false;
        for (const { dx, dy, far: away } of NEAR) {
          const next = cell + dy * w + dx;
          held = away <= SUPPORT_NEAR && support[next] > bottom - SUPPORT_GAP;
          if (held) break;
          if (model[next] <= bottom - 0.05) continue;
          far = ground.distance(...at, next);
          const before = reachedAt[next] === model[next] ? reach[next] : 0;
          whole = far > LOOSE ? Math.min(FAR, far + before) : 0;
          break;
        }
        if (held) {
          line.lies(at);
          continue;
        }
        if (whole) come.set(i, Math.max(come.get(i) ?? 0, whole));
        line.hangs(at, top, long / steps, far, whole);
      }
    }
    lift();

    for (let i = first; i < last; i++)
      if (!BESIDE.has(f[i]))
        ground.cover(SUPPORTS.has(f[i]) ? support : model, p, i, width[i] / 2, p[i * 3 + 2]);
    // What was there from an older layer has to go before the farthest one can count.
    for (const i of come.keys()) ground.cover(reach, p, i, width[i] / 2, 0);
    for (const [i, whole] of come) {
      ground.cover(reach, p, i, width[i] / 2, whole, true);
      ground.cover(reachedAt, p, i, width[i] / 2, p[i * 3 + 2]);
    }
  }
  return places.filter((place) => place.mm >= FEW[place.what]);
}

type Body = { name: string; x: Range; y: Range; z: Range };

const bodiesOf = (job: Pick<SliceJob, 'objects'>): Body[] =>
  job.objects.map(({ name, parts }) => {
    const none: Range = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    return parts
      .filter((part) => part.type === 'part')
      .map((part) => boxOf(part.mesh, part.transform))
      .reduce<Body>(
        (body, { min, max }) => ({
          name,
          x: wider(body.x, [min[0], max[0]]),
          y: wider(body.y, [min[1], max[1]]),
          z: wider(body.z, [min[2], max[2]]),
        }),
        { name, x: none, y: none, z: none },
      );
  });

const inside = (body: Body, x: number, y: number) =>
  x >= body.x[0] - 1 && x <= body.x[1] + 1 && y >= body.y[0] - 1 && y <= body.y[1] + 1;
const middle = ([a, b]: Range) => (a + b) / 2;
const areaOf = (b: Body) => (b.x[1] - b.x[0]) * (b.y[1] - b.y[0]);

/** So little on the bed is a point or an edge. Whether that holds depends on how high the object is. */
const FOOT = 50;
const HIGH = 5;
const STEEP = { alone: 5, brim: 10 };

/** Objects that stand on next to nothing, and get knocked off the bed. */
function feetIn(path: Toolpath, bodies: Body[], info?: SliceInfo): Weak[] {
  const { positions: p, feature: f, layerStart } = path;
  const near = (body: Body, kinds: Set<number>) => {
    for (let i = 1; i < (layerStart[1] ?? 0); i++)
      if (kinds.has(f[i]) && inside(body, p[i * 3], p[i * 3 + 1])) return true;
    return false;
  };
  const brim = new Set([feature('Brim')]);
  return (info?.firstLayerBBox?.objects ?? []).flatMap(({ name, area, bbox, wipeTower }) => {
    if (wipeTower || !(area > 0 && area < FOOT)) return [];
    const [x, y] = [middle([bbox[0], bbox[2]]), middle([bbox[1], bbox[3]])];
    const body = bodies.find((b) => b.name === name && inside(b, x, y));
    const high = body ? body.z[1] - body.z[0] : 0;
    // Supports hold it from all sides.
    if (!body || high < HIGH || near(body, SUPPORTS)) return [];
    const most = near(body, brim) ? STEEP.brim : STEEP.alone;
    if (high < most * Math.sqrt(area)) return [];
    const { x: bx, y: by } = body;
    return [{ what: 'foot' as const, name, x: bx, y: by, z: [0, 0] as Range, size: area }];
  });
}

/** Where a sliced plate is likely to fail, the worst places first. */
export function weakPlaces(
  path: Toolpath,
  job: Pick<SliceJob, 'objects'>,
  info?: SliceInfo,
): Weak[] {
  const bodies = bodiesOf(job);
  const places = placesIn(path)
    .sort((a, b) => b.mm - a.mm)
    .map(({ mm: _, ...place }): Weak => {
      const around = bodies.filter((b) => inside(b, middle(place.x), middle(place.y)));
      const body = around.sort((a, b) => areaOf(a) - areaOf(b))[0];
      return { ...place, name: body?.name ?? 'An object' };
    });
  return [...feetIn(path, bodies, info), ...places];
}
