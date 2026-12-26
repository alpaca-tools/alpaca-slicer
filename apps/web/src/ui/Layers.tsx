/** The layer view: a slider along the height, and what the colours mean. */
import { FEATURES } from '@alpaca/formats';
import { useRef } from 'react';
import { layerOfEvent, setLayerEvent } from '../commands/layers.ts';
import { showLayers, showModel } from '../commands/print.ts';
import { act } from '../commands/registry.ts';
import { setFilament } from '../commands/settings.ts';
import { colorByOf, isFresh, kindsIn, type Preview, shownPreview } from '../engine/preview.ts';
import { duration, listed, summarize } from '../engine/result.ts';
import { eventsOn, filamentAt, heeded, inTurn, obstacle } from '../project/events.ts';
import { filamentsIn } from '../project/filaments.ts';
import { type ColorBy, itemsOn, set, useApp } from '../project/store.ts';
import { FEATURE_COLORS, hex, ramp, SEAM_COLOR, scaleOf } from '../viewer/colors.ts';
import { Options, Pop } from './bits.tsx';
import { shortFilament, useSetup } from './use.ts';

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
  const by = useApp((s) => colorByOf(s, preview));
  const hidden = useApp((s) => s.hidden);
  const { project, config } = useSetup();
  const exact = useApp((s) => (isFresh(s.plate, s) ? s.results[s.plate]?.exact : undefined));
  const name = COLORS.find(([id]) => id === by)![1];
  const toggle = (f: string) =>
    set({ hidden: hidden.includes(f) ? hidden.filter((h) => h !== f) : [...hidden, f] });
  let body = null;
  if (by === 'feature') {
    const used = kindsIn(preview).features;
    const kinds = exact && summarize(exact, config).kinds;
    body = (
      <ul>
        {FEATURES.map((f, i) =>
          used.has(i) ? (
            <li key={f}>
              <button type="button" aria-pressed={!hidden.includes(f)} onClick={() => toggle(f)}>
                <i style={{ background: hex(FEATURE_COLORS[f]) }} />
                {f}
                {!!kinds?.get(f) && <small>{duration(kinds.get(f)!)}</small>}
              </button>
            </li>
          ) : null,
        )}
        <li>
          <button
            type="button"
            aria-pressed={!hidden.includes('Seam')}
            title="Where outer walls start and end"
            onClick={() => toggle('Seam')}
          >
            <i className="dot" style={{ background: hex(SEAM_COLOR) }} />
            Seam
          </button>
        </li>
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

/** Which layer is on top; a click offers what can happen there. */
function Here({ z, layer }: { z: ArrayLike<number>; layer: number }) {
  const { project, config } = useSetup();
  const plate = useApp((s) => s.plate);
  const items = itemsOn(project, plate).filter((i) => i.printable);
  const height = (
    <>
      <b>{z[layer].toFixed(2)}</b> mm
    </>
  );
  const count = (
    <small>
      {layer + 1} of {z.length}
    </small>
  );
  if (!layer || inTurn(config))
    return (
      <>
        {height}
        {count}
      </>
    );
  const { filaments } = project;
  const events = eventsOn(project, plate);
  const several = !!obstacle(items, 'tool_change', config);
  const now = several ? 0 : filamentAt(events, z[layer]) || filamentsIn(items)[0];
  const paused = events.some((e) => e.type === 'pause' && layerOfEvent(z, e) === layer);
  const goOn = async (filament: number) => {
    if (filament > filaments.length) await setFilament({ number: filament });
    await setLayerEvent({ layer: layer + 1, action: 'filament', filament });
  };
  return (
    <>
      <Pop className="word" side="left" label={height} title="Change something at this layer">
        {(close) => (
          <>
            <h3>From this layer up</h3>
            <div className="swatches">
              {filaments.map((f, i) => (
                <button
                  key={i}
                  type="button"
                  className="swatch"
                  style={{ background: f.color }}
                  aria-label={`Filament ${i + 1}`}
                  aria-pressed={i + 1 === now}
                  title={`Filament ${i + 1}, ${shortFilament(f.preset)}`}
                  onClick={() => act(goOn(i + 1))}
                />
              ))}
              {filaments.length < 16 && (
                <button
                  type="button"
                  className="quiet"
                  onClick={() => act(goOn(filaments.length + 1))}
                >
                  {filaments.length > 1 ? 'Another' : 'Another colour'}
                </button>
              )}
            </div>
            <div className="options">
              <button
                type="button"
                aria-checked={paused}
                role="switch"
                onClick={() => {
                  act(setLayerEvent({ layer: layer + 1, action: 'pause', on: !paused }));
                  close();
                }}
              >
                <span>{paused ? 'Pauses here' : 'Pause here'}</span>
                <small>for magnets or nuts</small>
              </button>
            </div>
          </>
        )}
      </Pop>
      {count}
    </>
  );
}

/** A layer before which something happens. */
interface Mark {
  layer: number;
  /** Of the filament that it goes on with. */
  color?: string;
  paused: boolean;
  title: string;
}

/** What happens along the track, and the colour that the print starts with. */
function useMarks(z: ArrayLike<number> | undefined): { marks: Mark[]; first: string } {
  const { project, config } = useSetup();
  const plate = useApp((s) => s.plate);
  const items = itemsOn(project, plate).filter((i) => i.printable);
  const colorOf = (n = 1) => project.filaments[n - 1]?.color;
  const found = new Map<number, Mark>();
  for (const e of z ? heeded(eventsOn(project, plate), items, config) : []) {
    const layer = layerOfEvent(z!, e);
    if (layer < 0) continue;
    const mark = found.get(layer) ?? { layer, paused: false, title: '' };
    const words = mark.title ? [mark.title] : [];
    if (e.type === 'tool_change') {
      mark.color = colorOf(e.extruder);
      words.push(`filament ${e.extruder}`);
    } else {
      mark.paused ||= e.type === 'pause';
      words.push(e.type === 'pause' ? 'pause' : 'own G-code');
    }
    mark.title = words.join(' and ');
    found.set(layer, mark);
  }
  const marks = [...found.values()].map((m) => ({
    ...m,
    title: `From ${(m.layer ? z![m.layer - 1] : 0).toFixed(2)} mm: ${m.title}`,
  }));
  const first = marks.some((m) => m.color) ? colorOf(filamentsIn(items)[0]) : undefined;
  return { marks, first: first ?? 'var(--thread)' };
}

export function LayerSlider() {
  const mode = useApp((s) => s.mode);
  const layers = useApp((s) => s.layers);
  const progress = useApp((s) => s.progress);
  const preview = useApp(shownPreview);
  const track = useRef<HTMLDivElement>(null);
  const { marks, first } = useMarks(preview?.z);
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
    />
  );
  // The stretches between changes of filament, as far as they are shown.
  const changes = marks.filter((m) => m.color);
  const stretches = [{ layer: 0, color: first }, ...changes].map((c, i) => ({
    color: c.color,
    from: Math.max(from, c.layer),
    to: Math.min(top, changes[i]?.layer ?? last),
  }));
  return (
    <>
      <Legend preview={preview} />
      <div className="layers">
        <div ref={track} className="track" onPointerDown={drag('top')}>
          {stretches.map(
            (s, i) =>
              s.from <= s.to && (
                <div
                  key={i}
                  className="range"
                  style={{
                    background: s.color,
                    bottom: at(s.from),
                    top: `calc(100% - ${at(s.to)})`,
                  }}
                />
              ),
          )}
          {marks.map((m) => (
            <button
              key={m.layer}
              type="button"
              className={m.paused ? 'mark pause' : 'mark'}
              style={{ bottom: at(m.layer), background: m.color }}
              title={m.title}
              aria-label={m.title}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => put('top', m.layer)}
            />
          ))}
          {handle('from', from, 'Lowest shown layer')}
          {handle('top', top, 'Highest shown layer')}
        </div>
        <div className="here" style={{ bottom: at(top) }}>
          <Here z={z} layer={top} />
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
