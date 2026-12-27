/** A small printer with a moving bed that is about to finish a tiny alpaca. */
import {
  abs,
  atan2,
  box,
  common,
  egg,
  hypot,
  join,
  max,
  min,
  near,
  PI,
  rect,
  rod,
  sin,
  slab,
  type V,
} from './shapes.ts';

/** Heights over the mat: base, bed, nozzle, the bar that carries the head, the bar on top. */
const BASE = 8,
  BED = 13,
  NOZZLE = BED + 21,
  RAIL = NOZZLE + 6.4,
  TOP = RAIL + 9;
/** Half the way between the uprights, and half as thick as they are. */
const GATE = 18.4,
  POST = 2.3;
const TINY = 0.37;

/** The tiny alpaca, finished up to the nozzle. */
function tiny(q: V): number {
  const p: V = [q[0] / TINY, abs(q[1]) / TINY, q[2] / TINY];
  const body = join(
    5,
    egg(p, [-10, 0, 10], [17, 13.5, 15.5]),
    egg(p, [2, 0, 10], [10.5, 11.5, 17]),
    rod(p, [2, 0, 18], [5, 0, 38], 10.5, 9),
    egg(p, [-26, 0, 14], [5, 5, 6]),
  );
  const skull = join(
    3,
    egg(p, [6, 0, 44], [10.5, 10.5, 9]),
    egg(p, [5, 0, 52.5], [8.4, 6.6, 7.2]),
    rod(p, [6, 0, 36], [16, 0, 40], 9, 6),
    egg(p, [18, 0, 40.4], [6.6, 6.2, 5.4]),
  );
  const ears = rod(p, [1.5, 8.6, 46], [1.5, 11.4, 64], 2.9, 2.8);
  const paw = rod(p, [6, 6, 4], [17, 6.4, 3], 4.4, 4.2);
  const rim = slab(abs(rect(p[1] - 6.8, p[2] - 45.6, 5, 4, 1.6)) - 1.7, p[0], 12, 17.8);
  const wavy =
    abs(body) < 6 ? body - 1.1 * sin(p[0] * 0.75) * sin(p[1] * 0.75) * sin(p[2] * 0.75) : body;
  return max(min(join(1.4, wavy, skull, paw, rim), ears) * TINY, q[2] - (NOZZLE - BED));
}

export function printer(p: V): number {
  const [x, y, z] = p,
    ay = abs(y);
  // The base, a block with a groove around it like a profile, and a control panel that leans back.
  let base = box(p, [0, 0, BASE / 2 - 1], [20.5, 20.5, BASE / 2 + 1], 1.6);
  base = max(base, -max(abs(rect(x, y, 20.5, 20.5, 1.6)) - 0.7, abs(z - 4.4) - 0.5));
  const lean = (x - 24.4 + (z - 1) * 0.62) / 1.18;
  let panel = max(box(p, [18, 0, 4.4], [8, 14.5, 5.4], 1), lean);
  if (panel < 2) {
    // How far up along the panel.
    const v = z - 5.2;
    panel = max(panel, -max(rect(y + 4, v, 7.4, 2.9, 0.6), -lean - 0.9));
    // On the screen: how far the print is.
    const bar = min(
      abs(rect(y + 4, v - 0.2, 5.4, 1.4, 0.4)) - 0.42,
      rect(y + 6, v - 0.2, 3.4, 1.4),
    );
    panel = min(panel, max(bar, lean + 0.1, -lean - 2));
    panel = min(panel, max(hypot(y - 8.6, v * 1.18) - 2.5, lean - 1.6, -lean - 2));
  }
  // The bed on its carriage, with a line around it.
  const square = max(abs(x), ay);
  const carriage = max(square - 12.7 - max(z - BASE, 0), z - BED + 1, BASE - 2 - z) * 0.7;
  let bed = box(p, [0, 0, BED - 1.1], [15.5, 15.5, 1.1], 0.4);
  bed = max(bed, -max(abs(square - 13.6) - 0.45, BED - 0.6 - z));
  bed = min(
    bed,
    max(box(p, [16, 0, BED - 1.1], [2.2, 4, 1.1], 0.4), (x - 15.6 - (z - BED + 2.2)) * 0.7),
  );
  // The gate: uprights, a bar on top, and the bar with the head; gussets instead of long bridges.
  const posts = box([x, ay, z], [0, GATE, TOP / 2], [2.6, POST, TOP / 2], 0.5);
  const slot = max(
    abs(y) > GATE - 3 ? abs(ay - GATE) - 0.5 : 9,
    2 - abs(x),
    BASE + 9 - z,
    z - RAIL + 9,
  );
  const feet = max(
    box([x, ay, z], [0, GATE, BASE + 1], [6, POST, 6], 0.4),
    (abs(x) + z - BASE - 8) * 0.7,
  );
  const inside = GATE - POST - ay;
  const over = box(p, [0, 0, TOP - 2], [2.6, GATE + POST, 2.2], 0.5);
  const gusset = common(
    0.8,
    abs(x) - 2,
    max(inside + (TOP - 4 - z) - 9, z - TOP + 1, ay - GATE) * 0.7,
  );
  const rail = min(
    box(p, [0, 0, RAIL], [1.7, GATE, 1.9], 0.3),
    common(
      0.8,
      common(
        0.8,
        box([x, ay, z], [0.4, GATE - 5, RAIL - 3.4], [3.4, 8, 6.8], 0.6),
        (inside - (z - RAIL + 10)) * 0.7,
      ),
      (abs(x) - 2.6 - (z - RAIL + 10)) * 0.7,
    ),
  );
  // The head: nozzle, heater, a box with its fan.
  const r = hypot(x, y);
  const nozzle = max(r - 1.9 - max(z - NOZZLE, 0) * 0.9, NOZZLE - 0.5 - z, z - RAIL) * 0.72;
  const front = 5.4;
  let tool = max(
    box(p, [0.6, 0, RAIL + 1.2], [5, 5.6, 5.4], 0.8),
    (r - 3 - (z - NOZZLE - 1.2)) * 0.7,
  );
  const v = z - RAIL - 1.4,
    fan = hypot(y, v),
    third = (2 * PI) / 3,
    w = atan2(v, y) - 0.5,
    way = w - third * Math.round(w / third);
  const blades = min(fan - 1.2, abs(fan * sin(way)) - 0.5);
  tool = max(tool, -max(fan - 3.9, front - 0.7 - x, -blades));
  // The spool on top, that stands in a saddle.
  const c = TOP + 6.4,
    s = hypot(y, z - c);
  const flange = max(s - 8.8, abs(abs(x) - 3.6) - 0.85);
  const wound = max(s - 6.9 + 0.35 * abs(sin(x * 2.4)), abs(x) - 3.6);
  // Holes in its flanges: one in the middle, four around it.
  const hub = min(s - 2, hypot(max(ay, abs(z - c)) - 5.4, min(ay, abs(z - c))) - 1.4);
  const saddle = max(
    ay - 5.6,
    abs(x) - 4.45,
    z - TOP - 1.4,
    (abs(x) - 2.4 - (z - TOP + 4.2)) * 0.7,
  );
  const spool = max(min(flange, wound, saddle), -max(hub, 3.7 - abs(x)));
  return min(
    join(1, base, panel),
    carriage,
    bed,
    max(join(1.2, posts, over, feet), -slot),
    gusset,
    rail,
    nozzle,
    tool,
    spool,
    near(p, [0, 0, BED + 8], 15, () => tiny([p[0] + 1.2, p[1], p[2] - BED + 0.2])),
  );
}
