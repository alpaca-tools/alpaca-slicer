/** The walls of a layer and the area they leave for infill, as OrcaSlicer's classic wall generator does it. */
import { type Area, contains, islandsOf, NOTHING } from './area.ts';
import type { Clip, Raw } from './clip.ts';
import type { WallPlan } from './plan.ts';
import { type Spine, spinesOf } from './thin.ts';

export interface Walls {
  /** Closed centre lines from the outside in; the first entry is the outer wall. */
  loops: Area[];
  /** Lines where there is no room for another wall. */
  gaps: Spine[];
  fill: Area;
  /** What hangs in the air on this layer; walls there are printed like bridges. */
  hanging: Area;
}

/** `above` and `below` are the outlines of the neighbouring layers, null at the ends. */
export function makeWalls(
  c: Clip,
  p: WallPlan,
  outline: Area,
  above: Area | null,
  below: Area | null,
): Walls {
  const whole = c.raw(outline);
  const loops: Area[] = [];
  const gaps: Raw[] = [];
  let last = whole;
  let top: Raw | null = null;
  // One round more than there are walls finds the gaps next to the last one.
  for (let i = 0; i < (p.count && p.gap ? p.count + 1 : p.count); i++) {
    let next: Raw;
    if (i === 0) next = c.offset(last, -p.outer.width / 2);
    else {
      const step = i === 1 ? p.first : p.step;
      next = c.offset(c.offset(last, -step - p.squeeze / 2), p.squeeze / 2);
      if (p.gap) {
        const gap = c.minus(c.offset(last, -step / 2), c.offset(next, step / 2 + 1e-4));
        if (!c.empty(gap)) gaps.push(gap);
      }
    }
    if (i === p.count) {
      last = withRoom(c, outline, last, next);
      break;
    }
    last = next;
    if (c.empty(next)) break;
    loops.push(c.area(next));
    if (i === 0 && p.open && above && above !== outline) {
      const open = openSky(c, p, next, above, below);
      if (open) {
        last = c.minus(next, open);
        const bare = c.minus(c.offset(next, -p.outer.spacing), last);
        const within = c.offset(next, (p.outer.spacing - p.sparse) / 2);
        top = c.and(within, c.offset(bare, p.outer.spacing / 2));
      }
    }
  }

  const spines: Spine[] = [];
  if (gaps.length) {
    const all = c.union(...gaps);
    const wide = c.offset(c.offset(all, -p.inner.spacing), p.inner.spacing + 0.01);
    const filled: Float64Array[] = [];
    for (const island of islandsOf(c.area(c.minus(c.open(all, p.gap / 2), wide)))) {
      const found = spinesOf(c, island, p.inner.spacing);
      if (!found.length) continue;
      spines.push(...found);
      filled.push(...island.paths);
    }
    if (filled.length) last = c.minus(last, c.send(filled));
  }

  const inset = !loops.length ? 0 : (loops.length === 1 ? p.outer.spacing : p.inner.spacing) / 2;
  const room = inset + p.solid / 2;
  const narrow = (p.solid * 0.6) / 2;
  let fill = c.offset(c.offset(last, -inset + (inset ? p.overlap * room : 0) - narrow), narrow);
  if (top) fill = c.union(fill, c.offset(top, p.topOverlap * room));

  let hanging = NOTHING;
  if (p.hang && below && below !== outline) {
    const over = c.minus(whole, c.raw(below));
    if (!c.empty(over)) hanging = c.area(c.minus(over, c.offset(c.raw(below), p.hang)));
  }
  return { loops, gaps: spines, fill: c.area(fill), hanging };
}

/** Infill goes only into those islands in which another wall would fit somewhere. */
function withRoom(c: Clip, outline: Area, last: Raw, next: Raw): Raw {
  if (c.empty(next)) return next;
  const islands = islandsOf(outline);
  if (islands.length < 2) return last;
  const homeOf = (p: Float64Array) => {
    let home = -1;
    for (let i = 0; i < islands.length; i++) {
      const b = islands[i].bounds;
      if (p[0] < b[0] || p[1] < b[1] || p[0] > b[2] || p[1] > b[3]) continue;
      if (home >= 0 && islands[home].size < islands[i].size) continue;
      if (contains(islands[i].paths[0], p[0], p[1])) home = i;
    }
    return home;
  };
  const free = new Set(c.area(next).paths.map(homeOf));
  if (free.size === islands.length) return last;
  return c.send(c.area(last).paths.filter((p) => free.has(homeOf(p))));
}

/** Where the inner walls make way for the top surface, or null. */
function openSky(c: Clip, p: WallPlan, wall: Raw, above: Area, below: Area | null): Raw | null {
  if (c.empty(c.minus(wall, c.raw(above)))) return null;
  let solid = wall;
  if (below) {
    const bridge = c.minus(wall, c.raw(below));
    if (!c.empty(bridge)) solid = c.minus(wall, c.offset(bridge, p.bridge));
  }
  const top = c.minus(solid, c.offset(c.raw(above), p.open));
  return c.empty(top) ? null : c.offset(top, 0.9 * p.outer.width + p.open - p.outer.spacing / 2);
}
