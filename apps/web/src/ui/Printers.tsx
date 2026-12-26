/** What the app on this computer has besides the website: the printers, and the last look before a print. */
import { useEffect, useRef, useState } from 'react';
import { act } from '../commands/registry.ts';
import { saveToPrinter, slicedFor, startPrint } from '../commands/send.ts';
import { obstacle } from '../local/fit.ts';
import { lookAtAll } from '../local/printers.ts';
import { type Asking, useApp } from '../project/store.ts';
import { Switch } from './bits.tsx';

/** A way to each printer, with what it is doing. */
export function PrinterOptions({ close }: { close(): void }) {
  const local = useApp((s) => s.local);
  useEffect(() => {
    lookAtAll();
  }, []);
  if (!local?.printers.length) return null;
  const plate = slicedFor();
  return local.printers.map((p) => {
    const state = local.states[p.name];
    const why = obstacle(p, typeof state === 'object' ? state : null, plate);
    const note = (ready: string) =>
      why ?? (state === undefined ? 'asking…' : typeof state === 'string' ? 'no answer' : ready);
    const go = (work: typeof saveToPrinter | typeof startPrint) => () => {
      act(work({ printer: p.name }));
      close();
    };
    return (
      <div key={p.name} title={typeof state === 'string' ? state : undefined}>
        {p.takes_jobs && (
          <button type="button" disabled={!!why} onClick={go(startPrint)}>
            <span>Print on {p.name}</span>
            <small>{note('after a last look')}</small>
          </button>
        )}
        <button type="button" disabled={!!why} onClick={go(saveToPrinter)}>
          <span>Save on {p.name}’s SD card</span>
          <small>{note('start it there')}</small>
        </button>
      </div>
    );
  });
}

export function PrintDialog() {
  const asking = useApp((s) => s.asking);
  return asking && <LastLook {...asking} />;
}

function LastLook({ printer, title, plate, needs, spools, slots: found, answer }: Asking) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [slots, setSlots] = useState(found);
  const [levelling, setLevelling] = useState(true);
  const [timelapse, setTimelapse] = useState(false);
  useEffect(() => dialog.current?.showModal(), []);
  const complete = slots.every((s) => s !== null);
  return (
    <dialog
      ref={dialog}
      className="palette ask"
      aria-labelledby="ask-title"
      onClose={() => answer(null)}
    >
      <h2 id="ask-title">Print on {printer}?</h2>
      <p>
        {title}. Make sure that the {plate} is on it and empty.
      </p>
      {needs.map((need, i) => {
        const fitting = spools.filter((s) => s.type === need.type);
        const spool = fitting.find((s) => s.slot === slots[i]);
        return (
          <label key={need.slot} className="field">
            <span className="name">
              <i className="spool" style={{ background: need.color }} />
              Filament {need.slot + 1}, {need.type}
            </span>
            {fitting.length ? (
              <span className="pick">
                <i className="spool" style={{ background: spool?.color }} />
                <select
                  value={slots[i] ?? ''}
                  onChange={(e) => setSlots(slots.with(i, Number(e.target.value)))}
                >
                  {slots[i] === null && <option value="">Choose a spool</option>}
                  {fitting.map((s) => (
                    <option key={s.slot} value={s.slot}>
                      {s.name ?? s.type}, {s.place}
                    </option>
                  ))}
                </select>
              </span>
            ) : (
              <b>not loaded</b>
            )}
          </label>
        );
      })}
      <Switch label="Level the plate first" on={levelling} onChange={setLevelling} />
      <Switch label="Record a timelapse" on={timelapse} onChange={setTimelapse} />
      <footer>
        <button type="button" className="quiet" onClick={() => dialog.current?.close()}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          disabled={!complete}
          onClick={(e) => {
            // Only a person starts a print, no script.
            if (e.isTrusted && complete) answer({ slots: slots as number[], levelling, timelapse });
          }}
        >
          Start printing
        </button>
      </footer>
    </dialog>
  );
}
