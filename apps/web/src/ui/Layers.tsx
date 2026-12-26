/** The layer view: a slider along the height, and what the colours mean. */
import { FEATURES } from '@alpaca/formats';
import { useRef } from 'react';
import { showLayers, showModel } from '../commands/print.ts';
import { act } from '../commands/registry.ts';
import { isFresh, kindsIn, type Preview, shownPreview } from '../engine/preview.ts';
import { duration, listed } from '../engine/result.ts';
import { type ColorBy, set, useApp } from '../project/store.ts';
import { FEATURE_COLORS, hex, ramp, scaleOf } from '../viewer/colors.ts';
import { Options, Pop } from './bits.tsx';
import { shortFilament } from './use.ts';

export function ViewSwitch() {
  const mode = useApp((s) => s.mode);
  const has = useApp((s) => !!shownPreview(s));
  if (!has) return null;
  return (
    <Options
      row
      label="View"
      value={mode}
      options={[
        { id: 'prepare', label: 'Model' },
        { id: 'preview', label: 'Layers' },
      ]}
      onChange={(id) => act(id === 'preview' ? showLayers({}) : showModel({}))}
    />
  );
}

const COLORS: Array<[ColorBy, string]> = [
  ['feature', 'Line type'],
  ['speed', 'Speed'],
  ['time', 'Layer time'],
  ['filament', 'Filament'],
  ['height', 'Layer height'],
  ['width', 'Line width'],
];

/** Says that the live preview is not the last word, and what it leaves out. */
function Note() {
  const live = useApp((s) => (isFresh(s.plate, s) ? undefined : s.live[s.plate]));
  if (!live) return null;
  return (
    <p>
      Quick preview.{' '}
      {live.missing.length
        ? `Only the exact one shows ${listed(live.missing)}.`
        : 'The exact one follows.'}
    </p>
  );
}

function Legend({ preview }: { preview: Preview }) {
  const by = useApp((s) => s.colorBy);
  const hidden = useApp((s) => s.hidden);
  const project = useApp((s) => s.project);
  const name = COLORS.find(([id]) => id === by)![1];
  const toggle = (f: string) =>
    set({ hidden: hidden.includes(f) ? hidden.filter((h) => h !== f) : [...hidden, f] });
  let body = null;
  if (by === 'feature') {
    const used = kindsIn(preview).features;
    body = (
      <ul>
        {FEATURES.map((f, i) =>
          used.has(i) ? (
            <li key={f}>
              <button type="button" aria-pressed={!hidden.includes(f)} onClick={() => toggle(f)}>
                <i style={{ background: hex(FEATURE_COLORS[f]) }} />
                {f}
              </button>
            </li>
          ) : null,
        )}
      </ul>
    );
  } else if (by === 'filament') {
    const used = kindsIn(preview).tools;
    body = (
      <ul>
        {project.filaments.map((f, i) =>
          used.has(i) ? (
            <li key={i}>
              <span>
                <i style={{ background: f.color }} />
                {i + 1} {shortFilament(f.preset)}
              </span>
            </li>
          ) : null,
        )}
      </ul>
    );
  } else {
    const s = scaleOf(preview, by);
    const show = (v: number) => (by === 'time' ? duration(v) : `${Number(v.toFixed(2))} ${s.unit}`);
    const stops = Array.from({ length: 9 }, (_, i) => hex(ramp(i / 8)));
    body = (
      <div className="ramp">
        <i style={{ background: `linear-gradient(90deg, ${stops.join()})` }} />
        <span>{show(s.min)}</span>
        <span>{show(s.max)}</span>
      </div>
    );
  }
  return (
    <div className="legend">
      <Pop className="word" label={name} title="What the colours show" side="bottom">
        {(close) => (
          <Options
            label="Colour by"
            value={by}
            options={COLORS.map(([id, label]) => ({ id, label }))}
            onChange={(id) => {
              set({ colorBy: id as ColorBy });
              close();
            }}
          />
        )}
      </Pop>
      {body}
      <Note />
    </div>
  );
}

export function LayerSlider() {
  const mode = useApp((s) => s.mode);
  const layers = useApp((s) => s.layers);
  const progress = useApp((s) => s.progress);
  const preview = useApp(shownPreview);
  const track = useRef<HTMLDivElement>(null);
  if (mode !== 'preview' || !preview?.z.length) return null;
  const { z } = preview;
  const last = z.length - 1;
  const top = Math.min(layers.to ?? last, last);
  const from = Math.min(layers.from, top);
  const at = (n: number) => `${(n / Math.max(1, last)) * 100}%`;
  const put = (which: 'top' | 'from', n: number) => {
    const v = Math.max(0, Math.min(last, Math.round(n)));
    if (which === 'top')
      set({ layers: { from: Math.min(from, v), to: v === last ? null : v }, progress: 1 });
    else set({ layers: { from: Math.min(v, top), to: layers.to }, progress: 1 });
  };
  const drag = (which: 'top' | 'from') => (e: React.PointerEvent) => {
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const box = track.current!.getBoundingClientRect();
    const go = (ev: { clientY: number }) =>
      put(which, (1 - (ev.clientY - box.top) / box.height) * last);
    if (e.currentTarget === track.current) go(e);
    const move = (ev: PointerEvent) => go(ev);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };
  const keys = (which: 'top' | 'from', now: number) => (e: React.KeyboardEvent) => {
    const by = {
      ArrowUp: 1,
      ArrowRight: 1,
      ArrowDown: -1,
      ArrowLeft: -1,
      PageUp: 10,
      PageDown: -10,
    }[e.key];
    if (e.key === 'Home') put(which, 0);
    else if (e.key === 'End') put(which, last);
    else if (by) put(which, now + by * (e.shiftKey ? 10 : 1));
    else return;
    e.preventDefault();
  };
  const handle = (which: 'top' | 'from', n: number, label: string) => (
    <div
      role="slider"
      tabIndex={0}
      className={which === 'top' ? 'handle' : 'handle low'}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={1}
      aria-valuemax={last + 1}
      aria-valuenow={n + 1}
      aria-valuetext={`Layer ${n + 1} of ${last + 1}, ${z[n].toFixed(2)} mm`}
      style={{ bottom: at(n) }}
      onPointerDown={drag(which)}
      onKeyDown={keys(which, n)}
    >
      {which === 'top' && (
        <span>
          <b>{z[n].toFixed(2)}</b> mm
          <small>
            {n + 1} of {last + 1}
          </small>
        </span>
      )}
    </div>
  );
  return (
    <>
      <Legend preview={preview} />
      <div className="layers">
        <div ref={track} className="track" onPointerDown={drag('top')}>
          <div className="range" style={{ bottom: at(from), top: `calc(100% - ${at(top)})` }} />
          {handle('from', from, 'Lowest shown layer')}
          {handle('top', top, 'Highest shown layer')}
        </div>
      </div>
      <label className="moves" title="How far into this layer">
        <input
          type="range"
          aria-label="Progress within the layer"
          min={0}
          max={1}
          step={0.002}
          value={progress}
          style={{ '--at': `${progress * 100}%` } as React.CSSProperties}
          onChange={(e) => set({ progress: Number(e.target.value) })}
        />
      </label>
    </>
  );
}
