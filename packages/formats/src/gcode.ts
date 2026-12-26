/** Reads G-code from Orca, Bambu Studio and PrusaSlicer into a toolpath, arcs included. */
import { numberEnd, parseNumber } from './bytes.ts';
import { FEATURES, feature, type Toolpath, ToolpathBuilder, TRAVEL } from './toolpath.ts';

const NAMES = new Map<string, number>(FEATURES.map((name, i) => [name.toLowerCase(), i]));
for (const [alias, name] of [
  ['external perimeter', 'Outer wall'],
  ['perimeter', 'Inner wall'],
  ['overhang perimeter', 'Overhang wall'],
  ['internal infill', 'Sparse infill'],
  ['solid infill', 'Internal solid infill'],
  ['top solid infill', 'Top surface'],
  ['bridge infill', 'Bridge'],
  ['gap fill', 'Gap infill'],
  ['skirt/brim', 'Skirt'],
  ['support material', 'Support'],
  ['support material interface', 'Support interface'],
  ['support transition', 'Support'],
  ['wipe tower', 'Prime tower'],
  ['floating vertical shell', 'Internal solid infill'],
] as const) {
  NAMES.set(alias, feature(name));
}
const CUSTOM = feature('Custom');

/** The kind of line that a slicer means by a name. */
export const featureNamed = (name: string): number => NAMES.get(name.toLowerCase()) ?? CUSTOM;

/** Longest chord error of a tessellated arc, in mm. */
const ARC_TOLERANCE = 0.01;

const decoder = new TextDecoder();

/**
 * Seconds for the model alone. Orca notes them in the header: "; model printing time: 1h 36m 11s; …".
 * What is missing to the whole time is what the printer does before the first layer.
 */
export function modelSeconds(gcode: Uint8Array): number | null {
  const head = new TextDecoder('latin1').decode(gcode.subarray(0, 4096));
  const text = /model printing time: ([^;\n]+)/.exec(head)?.[1];
  if (!text) return null;
  const unit: Record<string, number> = { d: 86400, h: 3600, m: 60, s: 1 };
  return [...text.matchAll(/(\d+)([dhms])/g)].reduce((t, m) => t + Number(m[1]) * unit[m[2]], 0);
}

export function parseGcode(bytes: Uint8Array): Toolpath {
  const out = new ToolpathBuilder(Math.max(1024, bytes.length >> 5));
  const n = bytes.length;
  let x = 0;
  let y = 0;
  let z = 0;
  let e = 0;
  let speed = 0;
  let tool = 0;
  let kind = CUSTOM;
  let width = 0.42;
  let height = 0.2;
  let relativeE = false;
  let relativeXyz = false;
  // Until the first layer mark everything is the printer's own start sequence.
  let started = false;
  let pendingLayer = false;

  const comment = (from: number, to: number) => {
    let i = from;
    while (i < to && bytes[i] === 32) i++;
    const c = bytes[i];
    // F(EATURE T(YPE L(INE_WIDTH/AYER W(IDTH H(EIGHT C(HANGE_LAYER Z(_HEIGHT
    if (c !== 70 && c !== 84 && c !== 76 && c !== 87 && c !== 72 && c !== 67 && c !== 90) return;
    if (to - i > 80) return;
    const text = decoder.decode(bytes.subarray(i, to)).trimEnd();
    if (text === 'CHANGE_LAYER' || text === 'LAYER_CHANGE') {
      started = true;
      pendingLayer = true;
      return;
    }
    const m = /^(FEATURE|TYPE|LINE_WIDTH|WIDTH|LAYER_HEIGHT|HEIGHT|Z_HEIGHT|Z):\s*(.+)$/.exec(text);
    if (!m) return;
    const [, key, value] = m;
    if (key === 'FEATURE' || key === 'TYPE') kind = NAMES.get(value.toLowerCase()) ?? CUSTOM;
    else if (key === 'LINE_WIDTH' || key === 'WIDTH') width = Number(value) || width;
    else if (key === 'LAYER_HEIGHT' || key === 'HEIGHT') height = Number(value) || height;
    else if (pendingLayer) {
      pendingLayer = false;
      out.beginLayer(Number(value));
    }
  };

  let i = 0;
  while (i < n) {
    let c = bytes[i];
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      i++;
      continue;
    }
    let eol = bytes.indexOf(10, i);
    if (eol < 0) eol = n;
    if (c === 59) {
      comment(i + 1, eol);
      i = eol + 1;
      continue;
    }
    const letter = c;
    const code = parseNumber(bytes, i + 1, eol);
    i = numberEnd;
    if (letter === 71 && code <= 3) {
      let nx = x;
      let ny = y;
      let nz = z;
      let de = 0;
      let ci = 0;
      let cj = 0;
      while (i < eol) {
        c = bytes[i];
        if (c === 59) break;
        if (c < 65) {
          i++;
          continue;
        }
        const v = parseNumber(bytes, i + 1, eol);
        i = Math.max(numberEnd, i + 1);
        if (Number.isNaN(v)) continue;
        if (c === 88) nx = relativeXyz ? x + v : v;
        else if (c === 89) ny = relativeXyz ? y + v : v;
        else if (c === 90) nz = relativeXyz ? z + v : v;
        else if (c === 69) {
          de = relativeE ? v : v - e;
          e += de;
        } else if (c === 70) speed = v / 60;
        else if (c === 73) ci = v;
        else if (c === 74) cj = v;
      }
      const moved = nx !== x || ny !== y || nz !== z;
      const arc = code >= 2 && (ci !== 0 || cj !== 0);
      if (started && (moved || arc)) {
        const extrudes = de > 0 && (nx !== x || ny !== y || arc);
        const k = extrudes ? kind : TRAVEL;
        if (arc) {
          const cx = x + ci;
          const cy = y + cj;
          const r = Math.hypot(ci, cj);
          const a0 = Math.atan2(-cj, -ci);
          let sweep = Math.atan2(ny - cy, nx - cx) - a0;
          if (code === 3) while (sweep <= 1e-9) sweep += Math.PI * 2;
          else while (sweep >= -1e-9) sweep -= Math.PI * 2;
          const step = 2 * Math.acos(Math.max(0.5, 1 - ARC_TOLERANCE / Math.max(r, ARC_TOLERANCE)));
          const parts = Math.max(1, Math.ceil(Math.abs(sweep) / step));
          for (let p = 1; p < parts; p++) {
            const a = a0 + (sweep * p) / parts;
            const pz = z + ((nz - z) * p) / parts;
            out.move(cx + r * Math.cos(a), cy + r * Math.sin(a), pz, k, tool, width, height, speed);
          }
        }
        out.move(nx, ny, nz, k, tool, width, height, speed);
      }
      x = nx;
      y = ny;
      z = nz;
    } else if (letter === 71) {
      if (code === 90) relativeXyz = false;
      else if (code === 91) relativeXyz = true;
      else if (code === 92) {
        const at = bytes.subarray(i, eol).indexOf(69);
        if (at >= 0) e = parseNumber(bytes, i + at + 1, eol) || 0;
      }
    } else if (letter === 77) {
      if (code === 82) relativeE = false;
      else if (code === 83) relativeE = true;
    } else if (letter === 84 && code >= 0 && code < 64) {
      // Bambu uses T255, T1000 and up as commands, not as tools.
      tool = code;
    }
    i = eol + 1;
  }
  return out.done();
}
