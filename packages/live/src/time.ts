/** How long moves take: a planner like the one with which OrcaSlicer estimates G-code. */
import { num, type Values } from './plan.ts';

export interface Limits {
  /** mm/s */
  speed: number;
  /** mm/s² */
  extruding: number;
  travelling: number;
  /** Sudden changes of speed that an axis can take, mm/s. */
  jerk: number;
  jerkE: number;
  travelSpeed: number;
  travelAcceleration: number;
  /** Travels longer than this pull the filament back, which costs so many seconds. */
  farTravel: number;
  retraction: number;
}

export function limitsOf(c: Values): Limits {
  const speed = num(c, 'machine_max_speed_x', 500) || 500;
  const travelling = num(c, 'machine_max_acceleration_travel', 9000) || 9000;
  const length = num(c, 'retraction_length', 0.8);
  const back = num(c, 'retraction_speed', 30) || 30;
  const lift = num(c, 'z_hop');
  const zSpeed = num(c, 'machine_max_speed_z', 30) || 30;
  return {
    speed,
    extruding: num(c, 'machine_max_acceleration_extruding', 12000) || 12000,
    travelling,
    jerk: num(c, 'machine_max_jerk_x', 9) || 9,
    jerkE: num(c, 'machine_max_jerk_e', 3) || 3,
    travelSpeed: Math.min(speed, num(c, 'travel_speed', 500) || 500),
    travelAcceleration: Math.min(travelling, num(c, 'travel_acceleration', 10000) || travelling),
    farTravel: num(c, 'retraction_minimum_travel', 1),
    retraction: (2 * length) / back + (2 * lift) / zSpeed,
  };
}

/** Moves of a layer, gathered so that their speeds can be planned together. */
export class Moves {
  count = 0;
  private size = 4096;
  x = new Float64Array(this.size);
  y = new Float64Array(this.size);
  length = new Float64Array(this.size);
  speed = new Float64Array(this.size);
  acceleration = new Float64Array(this.size);
  /** mm of filament per mm of way. */
  feed = new Float64Array(this.size);
  /** Index of the pen, or -1 for travels. */
  pen = new Int32Array(this.size);
  private entry = new Float64Array(this.size + 1);
  private ux = new Float64Array(this.size);
  private uy = new Float64Array(this.size);

  clear() {
    this.count = 0;
  }

  add(
    fromX: number,
    fromY: number,
    x: number,
    y: number,
    speed: number,
    acceleration: number,
    feed: number,
    pen: number,
  ) {
    if (this.count === this.size) this.grow();
    const i = this.count++;
    const dx = x - fromX;
    const dy = y - fromY;
    const length = Math.sqrt(dx * dx + dy * dy);
    this.x[i] = x;
    this.y[i] = y;
    this.length[i] = length;
    this.ux[i] = length ? dx / length : 0;
    this.uy[i] = length ? dy / length : 0;
    this.speed[i] = speed;
    this.acceleration[i] = acceleration;
    this.feed[i] = feed;
    this.pen[i] = pen;
  }

  private grow() {
    this.size *= 2;
    const bigger = <T extends Float64Array | Int32Array>(old: T, size: number): T => {
      const next = new (old.constructor as new (n: number) => T)(size);
      next.set(old as any);
      return next;
    };
    this.x = bigger(this.x, this.size);
    this.y = bigger(this.y, this.size);
    this.length = bigger(this.length, this.size);
    this.speed = bigger(this.speed, this.size);
    this.acceleration = bigger(this.acceleration, this.size);
    this.feed = bigger(this.feed, this.size);
    this.pen = bigger(this.pen, this.size);
    this.entry = new Float64Array(this.size + 1);
    this.ux = bigger(this.ux, this.size);
    this.uy = bigger(this.uy, this.size);
  }

  /** Slows the fastest lines down until the layer takes long enough to cool. */
  cool(seconds: number, least: number) {
    const { count, length, speed, feed } = this;
    let total = 0;
    let top = 0;
    for (let i = 0; i < count; i++) {
      total += length[i] / speed[i];
      if (feed[i] > 0 && speed[i] > top) top = speed[i];
    }
    if (total >= seconds || !top) return;
    const time = (most: number) => {
      let t = 0;
      for (let i = 0; i < count; i++)
        t += length[i] / (feed[i] > 0 && speed[i] > most ? most : speed[i]);
      return t;
    };
    let low = Math.min(least, top);
    let high = top;
    if (time(low) <= seconds) high = low;
    else
      for (let i = 0; i < 24; i++) {
        const mid = (low + high) / 2;
        if (time(mid) > seconds) low = mid;
        else high = mid;
      }
    for (let i = 0; i < count; i++) if (feed[i] > 0 && speed[i] > high) speed[i] = high;
  }

  /** Seconds that the moves take with speeding up and slowing down. */
  time(limits: Limits): number {
    const { count: n, length, speed, acceleration, feed, ux, uy, entry } = this;
    if (!n) return 0;
    const { jerk, jerkE } = limits;
    const safe = (i: number): number => {
      const v = speed[i];
      let s = v;
      if (Math.abs(ux[i]) * v > jerk || Math.abs(uy[i]) * v > jerk) s = Math.min(s, jerk);
      if (feed[i] * v > jerkE) s = Math.min(s, jerkE);
      return s;
    };
    let before = safe(0);
    entry[0] = before;
    for (let i = 1; i < n; i++) {
      const v0 = speed[i - 1];
      const v1 = speed[i];
      const own = safe(i);
      const slower = v0 > v1 ? v1 / v0 : 1;
      let factor = 1;
      let limited = false;
      for (let axis = 0; axis < 3; axis++) {
        let exit = v0 * slower * (axis === 0 ? ux[i - 1] : axis === 1 ? uy[i - 1] : feed[i - 1]);
        let enter = v1 * (axis === 0 ? ux[i] : axis === 1 ? uy[i] : feed[i]);
        if (limited) {
          exit *= factor;
          enter *= factor;
        }
        const change =
          exit * enter > 0 ? Math.abs(exit - enter) : Math.max(Math.abs(exit), Math.abs(enter));
        const most = axis === 2 ? jerkE : jerk;
        if (change > most) {
          factor *= most / change;
          limited = true;
        }
      }
      let v = Math.min(v0, v1) * factor;
      if (before > v * 0.99 && own > v * 0.99) v = own;
      entry[i] = v;
      before = own;
    }
    entry[n] = before;
    for (let i = n - 1; i >= 0; i--) {
      const most = Math.sqrt(entry[i + 1] ** 2 + 2 * acceleration[i] * length[i]);
      if (entry[i] > most) entry[i] = most;
    }
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const a = acceleration[i];
      const s = length[i];
      const v0 = entry[i];
      const reach = Math.sqrt(v0 * v0 + 2 * a * s);
      if (entry[i + 1] > reach) entry[i + 1] = reach;
      const v1 = entry[i + 1];
      const v = speed[i];
      const up = (v * v - v0 * v0) / (2 * a);
      const down = (v * v - v1 * v1) / (2 * a);
      if (up + down <= s) sum += (v - v0) / a + (v - v1) / a + (s - up - down) / v;
      else {
        const peak = Math.sqrt(a * s + (v0 * v0 + v1 * v1) / 2);
        sum += (2 * peak - v0 - v1) / a;
      }
    }
    return sum;
  }
}
