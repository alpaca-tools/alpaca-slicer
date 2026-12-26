/** Appears when something is selected: what it is, and what can be done with it. */

import { cutting, startCutting } from '../commands/cut.ts';
import {
  deleteObjects,
  duplicateObjects,
  layFlat,
  mirrorObjects,
  moveToPlate,
  orientObjects,
  placeObject,
  rotateObjects,
  scaleObjects,
  setPrintable,
  splitObject,
} from '../commands/objects.ts';
import { clearPaint, startPainting } from '../commands/paint.ts';
import { mergeObjects, startPart } from '../commands/parts.ts';
import { act } from '../commands/registry.ts';
import { startStrengthening } from '../commands/strengthen.ts';
import { filamentsIn } from '../project/filaments.ts';
import { itemBox, sizeOf } from '../project/meshes.ts';
import { spotsOf } from '../project/spots.ts';
import { set, useApp } from '../project/store.ts';
import type { Item, Vec3 } from '../project/types.ts';
import { HELPERS } from '../viewer/model.ts';
import { NumberField, Pop } from './bits.tsx';
import { CutBar } from './CutBar.tsx';
import { OwnSettings, ownCount } from './OwnSettings.tsx';
import { PaintBar } from './PaintBar.tsx';
import { Filaments, PartBar, PartList } from './PartBar.tsx';
import { SpotBar } from './SpotBar.tsx';

const AXES = ['x', 'y', 'z'] as const;

function Size({ item }: { item: Item }) {
  const size = sizeOf(itemBox(item));
  const scale = Math.abs(item.scale[0]) * 100;
  return (
    <>
      <div className="grid3">
        {AXES.map((axis, i) => (
          <label key={axis}>
            <span>{['Width', 'Depth', 'Height'][i]}</span>
            <NumberField
              label={['Width', 'Depth', 'Height'][i]}
              value={String(Number(size[i].toFixed(2)))}
              unit="mm"
              onCommit={(v) =>
                act(scaleObjects({ objects: [item.id], to_mm: { axis, size: Number(v) } }))
              }
            />
          </label>
        ))}
      </div>
      <div className="line">
        <span>Scale</span>
        <NumberField
          label="Scale"
          value={`${Number(scale.toFixed(2))}%`}
          onCommit={(v) => {
            const f = Number.parseFloat(v) / scale;
            if (f > 0)
              act(placeObject({ id: item.id, scale: item.scale.map((s) => s * f) as Vec3 }));
          }}
        />
        <button
          type="button"
          className="quiet"
          disabled={item.scale.every((s) => Math.abs(s) === 1)}
          onClick={() =>
            act(placeObject({ id: item.id, scale: item.scale.map(Math.sign) as Vec3 }))
          }
        >
          Original size
        </button>
      </div>
    </>
  );
}

function Turn({ item, close }: { item: Item; close(): void }) {
  const objects = [item.id];
  return (
    <>
      <div className="grid3">
        {AXES.map((axis) => (
          <button
            key={axis}
            type="button"
            className="soft"
            onClick={() => act(rotateObjects({ objects, axis, degrees: 90 }))}
          >
            90° {axis.toUpperCase()}
          </button>
        ))}
      </div>
      <div className="options">
        <button type="button" onClick={() => act(orientObjects({ objects }).then(close))}>
          <span>Find the best side</span>
          <small>least support</small>
        </button>
        <button
          type="button"
          onClick={() => {
            set({ tool: 'face' });
            close();
          }}
        >
          <span>Lay a side flat</span>
          <small>then click it</small>
        </button>
        <button
          type="button"
          onClick={() => {
            set({ tool: 'rotate' });
            close();
          }}
        >
          <span>Turn freely</span>
          <small>with the rings</small>
        </button>
        <button type="button" onClick={() => act(layFlat({ objects, side_down: 'top' }))}>
          <span>Upside down</span>
        </button>
      </div>
    </>
  );
}

/** The filaments an object is printed with. */
function Colors({ item }: { item: Item }) {
  const { filaments } = useApp((s) => s.project);
  return (
    <span className="colors" role="img" aria-label="Colour">
      {filamentsIn([item]).map((n) => (
        <i key={n} className="spool" style={{ background: filaments[n - 1]?.color }} />
      ))}
    </span>
  );
}

const PAINTS = [
  ['support', 'Supports'],
  ['seam', 'Seam'],
  ['fuzzy', 'Roughness'],
] as const;

const AREAS = [
  ['modifier', 'Other settings'],
  ['negative', 'Hole'],
  ['support_enforcer', 'Supports'],
  ['support_blocker', 'No supports'],
] as const;

export function ObjectTools() {
  const selection = useApp((s) => s.selection);
  const project = useApp((s) => s.project);
  const mode = useApp((s) => s.mode);
  const tool = useApp((s) => s.tool);
  const chosen = useApp((s) => s.part);
  const items = project.items.filter((i) => selection.includes(i.id));
  if (mode !== 'prepare' || !items.length) return null;
  if (tool === 'face')
    return (
      <div className="tools" role="toolbar" aria-label="Lay flat">
        <span>Click the side that should lie on the plate.</span>
        <button type="button" onClick={() => set({ tool: null })}>
          Cancel
        </button>
      </div>
    );
  const one = items.length === 1 ? items[0] : null;
  if (one && tool === 'paint') return <PaintBar item={one} />;
  if (one && cutting()) return <CutBar item={one} />;
  if (one && tool === 'strengthen') return <SpotBar item={one} />;
  const part = one?.parts.find((p) => p.id === chosen);
  if (one && part) return <PartBar item={one} part={part} />;
  const { filaments, plates } = project;
  const size = one && sizeOf(itemBox(one)).map((v) => v.toFixed(v < 10 ? 1 : 0));
  const spots = one ? spotsOf(one).length : 0;
  return (
    <div className="tools" role="toolbar" aria-label="Selected object">
      {one ? (
        <Pop
          side="bottom"
          label={<span className="title">{size!.join(' × ')} mm</span>}
          title={one.name}
        >
          {() => (
            <>
              <h2>{one.name}</h2>
              <Size item={one} />
            </>
          )}
        </Pop>
      ) : (
        <span className="title">{items.length} objects</span>
      )}
      {one && (
        <Pop side="bottom" label="Turn">
          {(close) => <Turn item={one} close={close} />}
        </Pop>
      )}
      {one && (
        <Pop side="bottom" title="Colour" label={<Colors item={one} />}>
          {(close) => (
            <>
              {filaments.length > 1 && <Filaments item={one} />}
              <div className="options">
                <button type="button" onClick={() => act(startPainting.color({}).then(close))}>
                  <span>
                    {filaments.length > 1 ? 'Paint with a brush' : 'Paint a second colour'}
                  </span>
                </button>
                {one.parts.some((p) => p.paint.color?.length) && (
                  <button
                    type="button"
                    onClick={() => act(clearPaint({ object: one.id }).then(close))}
                  >
                    <span>Remove all paint</span>
                  </button>
                )}
              </div>
            </>
          )}
        </Pop>
      )}
      {one && (
        <button type="button" onClick={() => act(startStrengthening({}))}>
          {spots ? `${spots} strong ${spots > 1 ? 'spots' : 'spot'}` : 'Strengthen'}
        </button>
      )}
      <button type="button" onClick={() => act(duplicateObjects({}))}>
        Copy
      </button>
      <button type="button" onClick={() => act(deleteObjects({}))}>
        Delete
      </button>
      <Pop side="bottom" className="go" label="…" title="More" wide>
        {(close) => (
          <>
            {one && (
              <>
                <h3>Paint</h3>
                <div className="grid3">
                  {PAINTS.map(([layer, label]) => (
                    <button
                      key={layer}
                      type="button"
                      className="soft"
                      onClick={() => act(startPainting[layer]({}).then(close))}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <h3>Only in one area</h3>
                <div className="grid2">
                  {AREAS.map(([type, label]) => (
                    <button
                      key={type}
                      type="button"
                      className="soft"
                      onClick={() => act(startPart[type]({}).then(close))}
                    >
                      <i className="dab" style={{ background: HELPERS[type] }} />
                      {label}
                    </button>
                  ))}
                </div>
                {one.parts.length > 1 && (
                  <>
                    <h3>Parts</h3>
                    <PartList item={one} close={close} />
                  </>
                )}
              </>
            )}
            <div className="options">
              {!one && (
                <button type="button" onClick={() => act(mergeObjects({}).then(close))}>
                  <span>Merge into one object</span>
                </button>
              )}
              {one && (
                <>
                  <button type="button" onClick={() => act(startCutting({}).then(close))}>
                    <span>Cut in two</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => act(splitObject({ objects: [one.id] }).then(close))}
                  >
                    <span>Split into separate objects</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => act(mirrorObjects({ objects: [one.id], axis: 'x' }))}
                  >
                    <span>Mirror</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => act(setPrintable({ printable: !items[0].printable }).then(close))}
              >
                <span>{items[0].printable ? 'Leave out of the print' : 'Print it again'}</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  act(
                    moveToPlate({
                      number:
                        plates.length === 1
                          ? 2
                          : ((plates.findIndex((p) => p.id === items[0].plate) + 1) %
                              plates.length) +
                            1,
                    }).then(close),
                  )
                }
              >
                <span>
                  {plates.length === 1 ? 'Move to a new plate' : 'Move to the next plate'}
                </span>
              </button>
            </div>
            {one && (
              <details open={ownCount(one.settings) > 0}>
                <summary>Own settings for this object</summary>
                <OwnSettings item={one} />
              </details>
            )}
          </>
        )}
      </Pop>
    </div>
  );
}
