/** The plates of a project. What is said below them and saved is about the one that is shown. */
import { Fragment } from 'react';
import { addPlate, arrange, moveToPlate, removePlate, showPlate } from '../commands/objects.ts';
import { act } from '../commands/registry.ts';
import { itemsOn, useApp } from '../project/store.ts';
import type { Item, Plate } from '../project/types.ts';

/** With more of them there is only room for their numbers. */
const MANY = 6;

const nameOf = (plate: Plate, i: number) => plate.name || `Plate ${i + 1}`;

export function Plates() {
  const project = useApp((s) => s.project);
  const shown = useApp((s) => s.plate);
  const mode = useApp((s) => s.mode);
  const { plates, items } = project;
  // At the start there is nothing to put anywhere else.
  if (!items.length && plates.length === 1) return null;
  return (
    <div className="plates" role="group" aria-label="Plates">
      {plates.map((p, i) => {
        const number = i + 1;
        const on = itemsOn(project, p.id);
        const what = on.map((o) => o.name).join(', ') || 'empty';
        return (
          <Fragment key={p.id}>
            <button
              type="button"
              aria-pressed={p.id === shown}
              aria-label={nameOf(p, i)}
              title={`${nameOf(p, i)}: ${what}`}
              onClick={() => act(showPlate({ number }))}
              onAuxClick={(e) => e.button === 1 && act(removePlate({ number }))}
            >
              {plates.length > MANY ? number : nameOf(p, i)}
            </button>
            {p.id === shown && plates.length > 1 && (
              <button
                type="button"
                className="away"
                aria-label={`Remove ${nameOf(p, i)}`}
                title={on.length ? 'Remove this plate and what is on it' : 'Remove this plate'}
                onClick={() => act(removePlate({ number }))}
              >
                ×
              </button>
            )}
          </Fragment>
        );
      })}
      <button
        type="button"
        aria-label="Add a plate"
        title="Add a plate"
        onClick={() => act(addPlate({}))}
      >
        +
      </button>
      {mode === 'prepare' && itemsOn(project, shown).length > 1 && (
        <button
          type="button"
          className="plain"
          title="Spread the objects so that they fit without touching"
          onClick={() => act(arrange({}))}
        >
          Arrange
        </button>
      )}
    </div>
  );
}

/** Where else some objects can go. */
export function MoveTo({ items, close }: { items: Item[]; close(): void }) {
  const plates = useApp((s) => s.project.plates);
  const move = (number: number) =>
    act(moveToPlate({ objects: items.map((i) => i.id), number }).then(close));
  return (
    <>
      <h3>Move to</h3>
      <div className="grid3">
        {plates.map(
          (p, i) =>
            items.some((o) => o.plate !== p.id) && (
              <button key={p.id} type="button" className="soft" onClick={() => move(i + 1)}>
                {nameOf(p, i)}
              </button>
            ),
        )}
        <button type="button" className="soft" onClick={() => move(plates.length + 1)}>
          New plate
        </button>
      </div>
    </>
  );
}
