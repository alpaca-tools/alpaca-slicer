/** What the print will take, and what to do with it. */

import { describeEvents } from '../commands/layers.ts';
import { arrange } from '../commands/objects.ts';
import { allowMixedTemperatures, exportFile, showLayers } from '../commands/print.ts';
import { act } from '../commands/registry.ts';
import { openStudio, stopSending } from '../commands/send.ts';
import { jobKey } from '../engine/job.ts';
import { isFresh } from '../engine/preview.ts';
import { duration, estimate, listed, summarize } from '../engine/result.ts';
import { inTurn } from '../project/events.ts';
import { itemsOn, useApp } from '../project/store.ts';
import { num } from '../settings/values.ts';
import { Pop } from './bits.tsx';
import { PrinterOptions } from './Printers.tsx';
import { shortFilament, useSetup } from './use.ts';

const MIXED = /nozzle temperatures are incompatible/i;
const CLOSE = /too close to others/i;

const grams = (g: number) => (g < 10 ? g.toFixed(1) : Math.round(g).toString());

const changesIn = (n: number) => (n === 1 ? 'one filament change' : `${n} filament changes`);

export function Result() {
  const { project, config } = useSetup();
  const plate = useApp((s) => s.plate);
  const result = useApp((s) => s.results[s.plate]);
  const job = useApp((s) => (s.job?.plate === s.plate ? s.job : null));
  const engine = useApp((s) => s.engine);
  const live = useApp((s) => s.live[s.plate]);
  const mode = useApp((s) => s.mode);
  const empty = !itemsOn(project, plate).length;
  if (empty) return null;
  const fresh = isFresh(plate);

  if (result?.error && !job && result.key === jobKey(project, plate)) {
    const { message } = result.error;
    const mixed = MIXED.test(message);
    const close = CLOSE.test(message);
    return (
      <div className="result problem" role="alert">
        {mixed
          ? 'These filaments need different nozzle temperatures, so printing them together can clog the nozzle.'
          : close
            ? 'To print one object after the other, the print head needs more room between them.'
            : message}{' '}
        {mixed && (
          <button type="button" className="word" onClick={() => act(allowMixedTemperatures({}))}>
            Print them together anyway
          </button>
        )}
        {close && (
          <button type="button" className="word" onClick={() => act(arrange({}))}>
            Move them apart
          </button>
        )}
      </div>
    );
  }
  const guess = fresh || !live ? null : estimate(live, config, project.printer.preset, plate);
  const s = guess ?? (result?.exact ? summarize(result.exact, config) : null);
  if (!s)
    return (
      <p className="result waiting" aria-live="polite">
        {engine === 'failed'
          ? 'The slicing engine could not be loaded.'
          : engine === 'loading'
            ? 'Loading the slicing engine…'
            : job
              ? `Slicing, ${job.percent} %…`
              : 'Working out how long it takes…'}
      </p>
    );
  const price = num(config.filament_cost);
  const pauses = describeEvents(plate)
    .filter((e) => e.action === 'pause' && !inTurn(config))
    .map((e) => `${e.height_mm} mm`);
  return (
    <div className={`result${fresh || guess ? '' : ' stale'}`} aria-live="polite">
      Takes {guess && 'about '}
      <Pop className="word" wide label={duration(s.seconds)} title="More about this print">
        {(close) => (
          <>
            <dl>
              <dt>Heating and levelling</dt>
              <dd>{duration(s.prepareSeconds)}</dd>
              <dt>Printing</dt>
              <dd>{duration(s.seconds - s.prepareSeconds - s.changes.seconds)}</dd>
              {s.changes.count > 0 && (
                <>
                  <dt>
                    {s.changes.count} filament change{s.changes.count > 1 ? 's' : ''}
                  </dt>
                  <dd>{duration(s.changes.seconds)}</dd>
                </>
              )}
              <dt>Layers</dt>
              <dd>
                {s.layers}, {Number(s.height.toFixed(2))} mm high
              </dd>
              <dt>Filament</dt>
              <dd>
                {s.metres.toFixed(1)} m, {s.grams.toFixed(1)} g
              </dd>
              {s.perFilament.length > 1 &&
                s.perFilament.map((f) => (
                  <div key={f.slot} className="pair">
                    <dt>
                      <i
                        className="spool"
                        style={{ background: project.filaments[f.slot]?.color }}
                      />
                      {f.slot + 1} {shortFilament(project.filaments[f.slot]?.preset ?? 'Filament')}
                    </dt>
                    <dd>{f.grams.toFixed(1)} g</dd>
                  </div>
                ))}
              {s.changes.purgedGrams > 0.05 && (
                <>
                  <dt>Purged at changes</dt>
                  <dd>{s.changes.purgedGrams.toFixed(1)} g</dd>
                </>
              )}
              {s.changes.towerGrams > 0.05 && (
                <>
                  <dt>In the prime tower</dt>
                  <dd>{s.changes.towerGrams.toFixed(1)} g</dd>
                </>
              )}
              {price > 0 && (
                <>
                  <dt>Cost at {price} per kg</dt>
                  <dd>{s.cost.toFixed(2)}</dd>
                </>
              )}
            </dl>
            {mode === 'prepare' && (
              <button
                type="button"
                className="quiet"
                onClick={() => {
                  act(showLayers({}));
                  close();
                }}
              >
                Look at the layers
              </button>
            )}
          </>
        )}
      </Pop>{' '}
      and {grams(s.grams)} g
      {s.changes.count > 0 &&
        `, ${duration(s.changes.seconds)} and ${grams(s.changes.grams)} g of it for ${changesIn(s.changes.count)}`}
      {guess?.without.length ? `, not counting ${listed(guess.without)}` : ''}
      {job && !guess ? <span className="again"> (updating, {job.percent} %)</span> : '.'}
      {pauses.length > 0 && ` Pauses at ${listed(pauses)}.`}
      {guess && engine === 'failed' && (
        <span className="warning">
          {' '}
          The slicing engine could not be loaded, so nothing can be saved for the printer.
        </span>
      )}
      {fresh &&
        s.warnings
          .filter((w) => !(project.mixedTemperatures && MIXED.test(w)))
          .map((w) => (
            <span key={w} className="warning">
              {' '}
              {w}
            </span>
          ))}
    </div>
  );
}

export function Actions() {
  const { project } = useSetup();
  const plate = useApp((s) => s.plate);
  const job = useApp((s) => (s.job?.plate === s.plate ? s.job : null));
  const fresh = useApp((s) => isFresh(s.plate, s));
  const studio = useApp((s) => !!s.local?.studio);
  const sending = useApp((s) => s.sending);
  if (!itemsOn(project, plate).length) return null;
  if (sending)
    return (
      <div className="actions">
        <output
          className="primary"
          style={{ '--done': `${sending.percent}%` } as React.CSSProperties}
        >
          Saving on {sending.to}, {sending.percent} %
        </output>
        <button type="button" className="primary more" title="Stop" onClick={stopSending}>
          ×
        </button>
      </div>
    );
  const files = [
    ...(studio ? [['gcode.3mf', 'Sliced file', 'for printers and Bambu Studio'] as const] : []),
    ['gcode', 'G-code', 'plain, for other tools'],
    ['project', 'Project', '3MF with everything, to go on later'],
    ['stl', 'STL', 'the models of this plate'],
  ] as const;
  return (
    <div className="actions">
      <button
        type="button"
        className="primary"
        style={{ '--done': `${fresh ? 100 : (job?.percent ?? 0)}%` } as React.CSSProperties}
        onClick={() => act(studio ? openStudio({}) : exportFile({}))}
      >
        {studio ? 'Open in Bambu Studio' : 'Save for printer'}
      </button>
      <Pop
        className="primary more"
        label={<span aria-hidden="true">▾</span>}
        title={studio ? 'Other ways to print' : 'Other files'}
        wide={studio}
      >
        {(close) => (
          <div className="options">
            <PrinterOptions close={close} />
            {files.map(([format, label, note]) => (
              <button
                key={format}
                type="button"
                onClick={() => {
                  act(exportFile({ format }));
                  close();
                }}
              >
                <span>{label}</span>
                <small>{note}</small>
              </button>
            ))}
          </div>
        )}
      </Pop>
    </div>
  );
}
