/** Filament that doesn't end up in the model: purged at a change of colour, or in the prime tower. */
import { feature, type Toolpath } from './toolpath.ts';

export interface Waste {
  /** mm³ over all filaments */
  purged: number;
  tower: number;
}

const START = '; FLUSH_START';
const END = '; FLUSH_END';

export function wasteOf(gcode: Uint8Array, toolpath: Toolpath): Waste {
  const decoder = new TextDecoder('latin1');
  const find = (text: string, from: number) => {
    const first = text.charCodeAt(0);
    for (let i = gcode.indexOf(first, from); i >= 0; i = gcode.indexOf(first, i + 1)) {
      if (gcode[i + 2] !== text.charCodeAt(2) || (i > 0 && gcode[i - 1] !== 10)) continue;
      let k = 1;
      while (k < text.length && gcode[i + k] === text.charCodeAt(k)) k++;
      if (k === text.length) return i;
    }
    return -1;
  };
  let mm = 0;
  // Between the marks the nozzle stands still and extrudes, always in relative mode.
  for (let at = find(START, 0); at >= 0; ) {
    const end = find(END, at);
    if (end < 0) break;
    const block = decoder.decode(gcode.subarray(at, end));
    for (const m of block.matchAll(/^G1 E([\d.]+)/gm)) mm += Number(m[1]);
    at = find(START, end);
  }
  const towerFeature = feature('Prime tower');
  let tower = 0;
  const p = toolpath.positions;
  for (let i = 1; i < toolpath.count; i++) {
    if (toolpath.feature[i] !== towerFeature) continue;
    const length = Math.hypot(p[i * 3] - p[i * 3 - 3], p[i * 3 + 1] - p[i * 3 - 2]);
    tower += length * toolpath.width[i] * toolpath.height[i];
  }
  return { purged: mm * Math.PI * (1.75 / 2) ** 2, tower };
}
