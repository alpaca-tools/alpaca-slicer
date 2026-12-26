/** Takes the place of the toolbar while someone makes spots stronger: how large the chosen one is, and how strong. */
import { deletePart } from '../commands/parts.ts';
import { act } from '../commands/registry.ts';
import { resizeSpot, restOf, strengthen } from '../commands/strengthen.ts';
import { acrossOf, fillOf, halfway, spanOf, spotsOf } from '../project/spots.ts';
import { app, set, settle, useApp } from '../project/store.ts';
import type { Item, Part } from '../project/types.ts';
import { Options, touch } from './bits.tsx';

/** Millimetres; the largest one holds the whole object. */
const SMALLEST = 3;
const largest = (item: Item) => Math.max(40, Math.ceil(spanOf(item)));

/** Small sizes have more of the slider than large ones. */
const toSlider = (item: Item, across: number) =>
  (Math.log(across / SMALLEST) / Math.log(largest(item) / SMALLEST)) * 100;
const fromSlider = (item: Item, at: number) => {
  const across = SMALLEST * (largest(item) / SMALLEST) ** (at / 100);
  return across < 10 ? Math.round(across * 2) / 2 : Math.round(across);
};

const chosenIn = (item: Item): Part | undefined => spotsOf(item).find((p) => p.id === app().part);

/** The keys that make a spot smaller or larger, as with a brush. True when it was one of them. */
export function spotKey(e: KeyboardEvent): boolean {
  const { tool, mode, selection, project } = app();
  if (tool !== 'strengthen' || mode !== 'prepare' || e.metaKey || e.ctrlKey || e.altKey)
    return false;
  const by = { '[': -1, '-': -1, ']': 1, '+': 1 }[e.key];
  const item = project.items.find((i) => i.id === selection[0]);
  const spot = item && chosenIn(item);
  if (!by || !item || !spot) return false;
  resizeSpot(item, spot, Math.max(1, Math.round(acrossOf(item, spot)) + by));
  return true;
}

export const leaveSpots = () => set({ tool: null, part: null });

export function SpotBar({ item }: { item: Item }) {
  const chosen = useApp((s) => s.part);
  const spot = spotsOf(item).find((p) => p.id === chosen);
  const across = spot ? acrossOf(item, spot) : 0;
  const fill = spot ? fillOf(spot) : 100;
  const at = Math.min(100, Math.max(0, toSlider(item, across || SMALLEST)));
  return (
    <div className="spotting">
      <div className="tools" role="toolbar" aria-label="Strengthen">
        {spot ? (
          <>
            <label className="size">
              <input
                type="range"
                aria-label="Size"
                min={0}
                max={100}
                step={0.5}
                value={at}
                aria-valuetext={`${Number(across.toFixed(1))} mm`}
                style={{ '--at': `${at}%` } as React.CSSProperties}
                onChange={(e) => resizeSpot(item, spot, fromSlider(item, Number(e.target.value)))}
                onPointerUp={settle}
              />
              <output>{Number(across.toFixed(1))} mm</output>
            </label>
            <Options
              row
              label="How much is filled"
              value={String(fill)}
              options={[fill < 100 ? fill : halfway(restOf(item)), 100].map((percent) => ({
                id: String(percent),
                label: `${percent} %`,
              }))}
              onChange={(percent) =>
                act(
                  strengthen({
                    object: item.id,
                    existing_spot: spot.id,
                    infill_percent: Number(percent),
                  }),
                )
              }
            />
            <button
              type="button"
              onClick={() => act(deletePart({ object: item.id, part: spot.id }))}
            >
              Delete
            </button>
            <button type="button" title="More" onClick={() => set({ tool: null })}>
              …
            </button>
          </>
        ) : (
          <span>{touch.matches ? 'Tap' : 'Click'} where it has to be stronger.</span>
        )}
        <button type="button" className="go" onClick={leaveSpots}>
          Done
        </button>
      </div>
      {spot && <p>{touch.matches ? 'Tap' : 'Click'} the next spot. Drag a number to move it.</p>}
    </div>
  );
}
