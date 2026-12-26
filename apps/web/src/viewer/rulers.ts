/** Rulers on a picture from the top or a side, so that places on the plate can be read off. */
import type { Vec3 } from '../project/types.ts';

export type Side = 'top' | 'front' | 'back' | 'left' | 'right';

const X = 0;
const Y = 1;
const Z = 2;
const NAMES = ['x', 'y', 'z'];

/** What goes to the right and what goes up, seen from there, and whether it grows that way. */
const RULERS: Record<Side, { across: number; grows: 1 | -1; up: number }> = {
  top: { across: X, grows: 1, up: Y },
  front: { across: X, grows: 1, up: Z },
  back: { across: X, grows: -1, up: Z },
  left: { across: Y, grows: -1, up: Z },
  right: { across: Y, grows: 1, up: Z },
};

const STEPS = [0.5, 1, 2, 5, 10, 20, 50, 100, 200];
/** Pixels between two numbers, at least. */
const APART = 64;
const BAND = { left: 44, bottom: 26 };

export const rulersInWords = (from: Side) => {
  const { across, grows, up } = RULERS[from];
  return `${NAMES[across]} grows to the ${grows > 0 ? 'right' : 'left'}, ${NAMES[up]} upwards, in mm on the plate`;
};

/** @param scale pixels for each mm */
export function drawRulers(
  page: CanvasRenderingContext2D,
  from: Side,
  middle: Vec3,
  scale: number,
  { color, backgroundColor }: { color: string; backgroundColor: string },
) {
  const { width, height } = page.canvas;
  const { across, grows, up } = RULERS[from];
  const step = STEPS.find((s) => s * scale >= APART) ?? 500;
  const right = (mm: number) => width / 2 + (mm - middle[across]) * grows * scale;
  const above = (mm: number) => height / 2 - (mm - middle[up]) * scale;
  /** The round numbers from one pixel to the other. */
  const between = (a: number, b: number) => {
    const [low, high] = [Math.min(a, b), Math.max(a, b)];
    const first = Math.ceil(low / step);
    const count = Math.max(0, Math.floor(high / step) - first + 1);
    return Array.from({ length: count }, (_, i) => Number(((first + i) * step).toFixed(1)));
  };
  const mmAcross = (px: number) => middle[across] + ((px - width / 2) / scale) * grows;
  const mmUp = (px: number) => middle[up] - (px - height / 2) / scale;
  const line = (x1: number, y1: number, x2: number, y2: number) => {
    page.beginPath();
    page.moveTo(x1, y1);
    page.lineTo(x2, y2);
    page.stroke();
  };
  page.save();
  page.lineWidth = 1;
  page.strokeStyle = color;
  const columns = between(mmAcross(BAND.left + 40), mmAcross(width - 20));
  const rows = between(mmUp(height - BAND.bottom - 10), mmUp(14));
  page.globalAlpha = 0.16;
  for (const mm of columns) line(right(mm), 0, right(mm), height - BAND.bottom);
  for (const mm of rows) line(BAND.left, above(mm), width, above(mm));
  page.globalAlpha = 0.6;
  // The plate, which is as thin as a line from the side.
  if (up === Z) line(BAND.left, above(0), width, above(0));
  page.globalAlpha = 0.86;
  page.fillStyle = backgroundColor;
  page.fillRect(0, 0, BAND.left, height);
  page.fillRect(0, height - BAND.bottom, width, BAND.bottom);
  page.globalAlpha = 1;
  page.fillStyle = color;
  page.font = '600 15px system-ui, sans-serif';
  page.textBaseline = 'middle';
  page.textAlign = 'center';
  for (const mm of columns) page.fillText(String(mm), right(mm), height - BAND.bottom / 2);
  page.textAlign = 'right';
  for (const mm of rows) page.fillText(String(mm), BAND.left - 7, above(mm));
  page.textAlign = 'left';
  const way = grows > 0 ? `${NAMES[across]} →` : `← ${NAMES[across]}`;
  page.fillText(`${NAMES[up]} ↑ ${way}`, 6, height - BAND.bottom / 2);
  page.restore();
}
