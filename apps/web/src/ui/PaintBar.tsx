/** Takes the place of the toolbar while someone paints: with what, with which brush, and done. */
import { clearPaint, setBrush } from '../commands/paint.ts';
import { act } from '../commands/registry.ts';
import { slotOf } from '../project/filaments.ts';
import { app, type Paint, set, useApp } from '../project/store.ts';
import type { Item } from '../project/types.ts';
import { isBrush } from '../viewer/painter.ts';
import { Options, Pop } from './bits.tsx';

const BRUSHES: Array<{ id: Paint['brush']; label: string; note: string; name: string }> = [
  { id: 'circle', label: 'Round brush', note: 'what lies under it', name: 'Brush' },
  { id: 'sphere', label: 'Ball', note: 'around corners too', name: 'Ball' },
  { id: 'fill', label: 'Whole surface', note: 'up to its edges', name: 'Whole surface' },
  { id: 'bucket', label: 'Same colour', note: 'all that is connected', name: 'Same colour' },
  { id: 'height', label: 'Ring', note: 'around whole layers', name: 'Ring' },
];

/** From 0.4 to 60 mm across, with finer steps for small sizes. */
const SMALLEST = 0.4;
const RANGE = Math.log(60 / SMALLEST);
const toSlider = (radius: number) => (Math.log((radius * 2) / SMALLEST) / RANGE) * 100;
const fromSlider = (v: number) => (SMALLEST * Math.exp((v / 100) * RANGE)) / 2;
const sizeText = (radius: number) =>
  `${(radius * 2).toFixed(radius < 5 ? 1 : 0).replace(/\.0$/, '')} mm`;

/** The keys that mean something else while painting. True when it was one of them. */
export function paintKey(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  const { paint, project } = app();
  const colors = paint.layer === 'color' ? project.filaments.length : 2;
  if (e.key === '[' || e.key === '-') setBrush({ radius: paint.radius / 1.15 });
  else if (e.key === ']' || e.key === '+') setBrush({ radius: paint.radius * 1.15 });
  else if (e.key === '0' || e.key === 'e') setBrush({ state: 0 });
  else if (/^[1-9]$/.test(e.key)) {
    if (Number(e.key) <= colors) setBrush({ state: Number(e.key) });
  } else return false;
  return true;
}

function Brush() {
  const { brush, radius, angle } = useApp((s) => s.paint);
  const sized = isBrush(brush) || brush === 'height';
  const { name } = BRUSHES.find((b) => b.id === brush)!;
  return (
    <Pop side="bottom" label={sized ? `${name} ${sizeText(radius)}` : name} title="Brush">
      {() => (
        <>
          <Options
            label="Brush"
            value={brush}
            options={BRUSHES}
            onChange={(id) => setBrush({ brush: id as Paint['brush'] })}
          />
          {sized && (
            <label className="slider">
              <h3>{brush === 'height' ? 'Height' : 'Size'}</h3>
              <output>{sizeText(radius)}</output>
              <input
                type="range"
                aria-label="Size"
                min={0}
                max={100}
                step={1}
                value={toSlider(radius)}
                style={{ '--at': `${toSlider(radius)}%` } as React.CSSProperties}
                onChange={(e) => setBrush({ radius: fromSlider(Number(e.target.value)) })}
              />
            </label>
          )}
          {brush === 'fill' && (
            <label className="slider">
              <h3>Stop at edges sharper than</h3>
              <output>{angle}°</output>
              <input
                type="range"
                aria-label="Sharpest edge"
                min={1}
                max={90}
                step={1}
                value={angle}
                style={{ '--at': `${(angle / 90) * 100}%` } as React.CSSProperties}
                onChange={(e) => setBrush({ angle: Number(e.target.value) })}
              />
            </label>
          )}
          <p className="hint">
            Shift takes paint off. To turn the view, drag beside the object or hold Alt.
          </p>
        </>
      )}
    </Pop>
  );
}

export function PaintBar({ item }: { item: Item }) {
  const { state } = useApp((s) => s.paint);
  const filaments = useApp((s) => s.project.filaments);
  const own = slotOf(item, item.parts[0]);
  const now = state ? state - 1 : own;
  return (
    <div className="tools" role="toolbar" aria-label="Paint">
      <div className="swatches" role="radiogroup" aria-label="Colour">
        {filaments.map((f, i) => (
          <button
            key={i}
            type="button"
            role="radio"
            className="swatch"
            style={{ background: f.color }}
            aria-label={`Filament ${i + 1}`}
            aria-checked={i === now}
            title={i === own ? 'Its own colour: takes paint off' : `Filament ${i + 1}`}
            onClick={() => setBrush({ state: i + 1 })}
          />
        ))}
      </div>
      <Brush />
      {item.parts.some((p) => p.paint.color?.length) && (
        <button type="button" onClick={() => act(clearPaint({ object: item.id }))}>
          Clear
        </button>
      )}
      <button type="button" onClick={() => set({ tool: null })}>
        <b>Done</b>
      </button>
    </div>
  );
}
