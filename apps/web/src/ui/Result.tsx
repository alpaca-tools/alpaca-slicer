/** What the print will take, and what to do with it. */

import { allowMixedTemperatures, exportFile, showLayers } from '../commands/print.ts';
import { act } from '../commands/registry.ts';
import { jobKey } from '../engine/job.ts';
import { isFresh } from '../engine/preview.ts';
import { duration, estimate, listed, summarize } from '../engine/result.ts';
import { itemsOn, useApp } from '../project/store.ts';
import { num } from '../settings/values.ts';
import { Pop } from './bits.tsx';
import { shortFilament, useSetup } from './use.ts';

const MIXED = /nozzle temperatures are incompatible/i;

const grams = (g: number) => (g < 10 ? g.toFixed(1) : Math.round(g).toString());

export function Result() {
  const { project, config } = useSetup();
  const plate = useApp((s) => s.plate);
  const result = useApp((s) => s.results[s.plate]);
  const job = useApp((s) => (s.job?.plate === s.plate ? s.job : null));
  const engine = useApp((s) => s.engine);
  const live = useApp((s) => s.live[s.plate]);
  const empty = !itemsOn(project, plate).length;
  if (empty) return null;
  const fresh = isFresh(plate);

  if (result?.error && !job && result.key === jobKey(project, plate)) {
    const { message } = result.error;
    const mixed = MIXED.test(message);
    return (
      <div className="result problem" role="alert">
        {mixed
          ? 'These filaments need different nozzle temperatures, so printing them together can clog the nozzle.'
          : message}{' '}
        {mixed && (
          <button type="button" className="word" onClick={() => act(allowMixedTemperatures({}))}>
            Print them together anyway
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
  return (
    <div className={`result${fresh || guess ? '' : ' stale'}`} aria-live="polite">
      Takes {guess && 'about '}
      <Pop className="word" wide label={duration(s.seconds)} title="More about this print">
        {(close) => (
          <>
            <dl>
              <dt>Printing</dt>
              <dd>{duration(s.seconds - s.prepareSeconds)}</dd>
              <dt>Heating and levelling before</dt>
              <dd>{duration(s.prepareSeconds)}</dd>
              <dt>Layers</dt>
              <dd>
                {s.layers}, {s.height.toFixed(2)} mm high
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
              {s.wasteGrams > 0.05 && (
                <>
                  <dt>Of that, waste from {s.changes} changes</dt>
                  <dd>{s.wasteGrams.toFixed(1)} g</dd>
                </>
              )}
              {price > 0 && (
                <>
                  <dt>Filament cost at {price} per kg</dt>
                  <dd>{s.cost.toFixed(2)}</dd>
                </>
              )}
            </dl>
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
          </>
        )}
      </Pop>{' '}
      and {grams(s.grams)} g{s.wasteGrams >= 0.5 ? `, ${grams(s.wasteGrams)} g of it waste` : ''}
      {guess?.without.length ? `, not counting ${listed(guess.without)}` : ''}
      {job && !guess ? <span className="again"> (updating, {job.percent} %)</span> : '.'}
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
  if (!itemsOn(project, plate).length) return null;
  const files = [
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
        onClick={() => act(exportFile({}))}
      >
        Save for printer
      </button>
      <Pop className="primary more" label="▾" title="Other files">
        {(close) => (
          <div className="options">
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
